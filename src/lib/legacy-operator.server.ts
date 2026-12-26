import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { requireSupabaseUrlAndAnon } from "@/integrations/supabase/env";
import { todayLaPaz } from "@/lib/date";
import { APP_VERSION_LABEL } from "@/lib/version";

type Db = SupabaseClient<Database>;

function createSupabaseFetch(supabaseKey: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    if (
      (supabaseKey.startsWith("sb_publishable_") || supabaseKey.startsWith("sb_secret_")) &&
      headers.get("Authorization") === `Bearer ${supabaseKey}`
    ) {
      headers.delete("Authorization");
    }
    headers.set("apikey", supabaseKey);
    return fetch(input, { ...init, headers });
  };
}

export function jsonError(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

export function publicSupabase() {
  const { url, key } = requireSupabaseUrlAndAnon();
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: createSupabaseFetch(key) },
  });
}

export function userSupabaseFromRequest(
  request: Request,
): { supabase: Db; token: string } | { error: Response } {
  const { url, key } = requireSupabaseUrlAndAnon();
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return { error: jsonError("No autorizado", 401) };
  }
  const token = authHeader.slice(7).trim();
  if (!token || token.split(".").length !== 3) {
    return { error: jsonError("Token inválido", 401) };
  }
  const supabase = createClient<Database>(url, key, {
    global: {
      fetch: createSupabaseFetch(key),
      headers: { Authorization: `Bearer ${token}` },
    },
    auth: { persistSession: false, autoRefreshToken: false, storage: undefined },
  });
  return { supabase, token };
}

export async function requireUserId(supabase: Db): Promise<string | null> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return data.user.id;
}

export async function canIssueTickets(supabase: Db, userId: string): Promise<boolean> {
  const [{ data: isHost }, { data: isAdmin }, { data: isOperator }] = await Promise.all([
    supabase.rpc("has_role", { _user_id: userId, _role: "host" }),
    supabase.rpc("has_role", { _user_id: userId, _role: "admin" }),
    supabase.rpc("has_role", { _user_id: userId, _role: "operator" }),
  ]);
  if (isHost || isAdmin || isOperator) return true;
  const assigned = await findAssignedServicePoint(supabase, userId);
  return !!assigned;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listTicketCatalog(supabase: Db) {
  const [{ data: areas, error: aErr }, { data: procedures, error: pErr }] = await Promise.all([
    supabase
      .from("areas")
      .select("id, name, code, sort_order")
      .eq("active", true)
      .order("sort_order"),
    supabase
      .from("procedures")
      .select("id, area_id, name, sort_order")
      .eq("active", true)
      .order("sort_order"),
  ]);
  if (aErr) throw new Error(aErr.message);
  if (pErr) throw new Error(pErr.message);
  return {
    areas: areas ?? [],
    procedures: procedures ?? [],
  };
}

export async function generateTicketLegacy(
  supabase: Db,
  userId: string,
  input: { areaId: string; procedureId: string; preferential?: boolean; idempotencyKey: string },
) {
  if (!(await canIssueTickets(supabase, userId))) {
    throw new Error("Solo un operador o el personal de apoyo puede sacar turnos");
  }
  if (
    !UUID_RE.test(input.areaId) ||
    !UUID_RE.test(input.procedureId) ||
    !UUID_RE.test(input.idempotencyKey)
  ) {
    throw new Error("Datos del turno inválidos");
  }

  const first = await supabase.rpc("generate_ticket", {
    _ci: "",
    _area_id: input.areaId,
    _procedure_id: input.procedureId,
    _created_by: userId,
    _idempotency_key: input.idempotencyKey,
  } as never);
  let row = first.data;
  let error = first.error;
  if (
    error &&
    /Could not find the function|PGRST202|schema cache|idempotency/i.test(error.message)
  ) {
    const retry = await supabase.rpc("generate_ticket", {
      _ci: "",
      _area_id: input.areaId,
      _procedure_id: input.procedureId,
      _created_by: userId,
    } as never);
    row = retry.data;
    error = retry.error;
  }
  if (error) throw new Error(error.message);
  const ticket = (Array.isArray(row) ? row[0] : row) as { id?: string; code?: string } | null;
  if (!ticket?.id) throw new Error("No se pudo generar el turno");

  if (input.preferential) {
    const { error: prefErr } = await supabase
      .from("tickets")
      .update({ preferential: true } as never)
      .eq("id", ticket.id);
    if (prefErr) throw new Error(prefErr.message);
  }

  const { data: full, error: fetchError } = await supabase
    .from("tickets")
    .select(
      "id, code, status, preferential, created_at, area:areas(name), procedure:procedures(name)",
    )
    .eq("id", ticket.id)
    .single();
  if (fetchError) throw new Error(fetchError.message);
  const t = full as {
    id: string;
    code: string;
    status: string;
    preferential?: boolean | null;
    created_at: string;
    area?: { name?: string } | null;
    procedure?: { name?: string } | null;
  };
  return {
    id: t.id,
    code: t.code,
    displayCode: formatTicketCodeLegacy(t.code),
    status: t.status,
    preferential: !!t.preferential,
    created_at: t.created_at,
    area: t.area?.name ?? null,
    procedure: t.procedure?.name ?? null,
  };
}

export async function cancelTicketLegacyStaff(supabase: Db, userId: string, ticketId: string) {
  if (!(await canIssueTickets(supabase, userId))) {
    throw new Error("Solo un operador o el personal de apoyo puede anular turnos");
  }
  if (!UUID_RE.test(ticketId)) throw new Error("Ticket inválido");
  const { data: ticket, error: tErr } = await supabase
    .from("tickets")
    .select("id, status, created_by, code")
    .eq("id", ticketId)
    .maybeSingle();
  if (tErr || !ticket) throw new Error("Ticket no encontrado");
  if ((ticket as { created_by?: string | null }).created_by !== userId) {
    throw new Error("Solo podés anular turnos que generaste vos");
  }
  if (ticket.status !== "waiting") {
    throw new Error("Solo se puede anular un turno que aún está en espera");
  }
  const { error } = await supabase.rpc("cancel_ticket", {
    _ticket_id: ticketId,
    _device_id: null,
  } as never);
  if (error) throw new Error(error.message);
  return { ok: true, code: formatTicketCodeLegacy(ticket.code as string) };
}

function resolveSpKind(sp: {
  kind?: string | null;
  name: string;
}): "standard" | "ruat" | "counter" | "cashier" {
  if (
    sp.kind === "ruat" ||
    sp.kind === "counter" ||
    sp.kind === "cashier" ||
    sp.kind === "standard"
  )
    return sp.kind;
  const n = sp.name.toLowerCase();
  if (n.includes("ventanilla")) return "counter";
  if (n.includes("caja")) return "cashier";
  if (n.includes("ruat") || n.includes("jefe")) return "ruat";
  return "standard";
}

export function formatTicketCodeLegacy(code: string | null | undefined): string {
  if (!code) return "—";
  const m = /^([A-Za-z0-9]+)-(\d+)$/.exec(code.trim());
  if (!m) return code;
  return `${m[1].toUpperCase()}${parseInt(m[2], 10)}`;
}

export async function findAssignedServicePoint(supabase: Db, userId: string) {
  const { data: points } = await supabase.from("service_points").select("*").order("name");
  const list = points ?? [];
  const assigned =
    list.find((p) => p.operator_id === userId && p.active) ??
    list.find((p) => p.operator_id === userId) ??
    null;
  return assigned;
}

export async function callNextForOperator(supabase: Db, userId: string, servicePointId: string) {
  const { data: spRow, error: spErr } = await supabase
    .from("service_points")
    .select("*")
    .eq("id", servicePointId)
    .single();
  if (spErr || !spRow) throw new Error("Puesto no encontrado");
  if (spRow.operator_id && spRow.operator_id !== userId) {
    throw new Error("Este puesto no está asignado a tu usuario");
  }

  const kind = resolveSpKind(spRow as { kind?: string | null; name: string });
  const today = todayLaPaz();

  const { data: busy } = await supabase
    .from("tickets")
    .select("id, code")
    .eq("day", today)
    .eq("service_point_id", servicePointId)
    .in("status", ["calling", "in_service"])
    .order("called_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (busy) {
    const code = typeof busy.code === "string" ? formatTicketCodeLegacy(busy.code) : "";
    throw new Error(
      code
        ? `Ya tenés el turno ${code} en atención. Finalizalo o marcalo ausente antes de llamar al siguiente.`
        : "Ya tenés un turno en atención. Finalizalo o marcalo ausente antes de llamar al siguiente.",
    );
  }

  const { data: sp } = await supabase
    .from("service_point_procedures")
    .select("procedure_id")
    .eq("service_point_id", servicePointId);
  const procIds = (sp ?? []).map((r) => r.procedure_id);

  type TicketPick = { id: string };
  let next: TicketPick | null = null;

  if (kind === "ruat") {
    const { data: returning } = await supabase
      .from("tickets")
      .select("id")
      .eq("status", "waiting")
      .eq("day", today)
      .eq("transfer_to", "origin")
      .eq("origin_service_point_id", servicePointId)
      .order("preferential", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    next = returning;
  }

  if (!next && kind === "ruat") {
    const { data: forRuat } = await supabase
      .from("tickets")
      .select("id")
      .eq("status", "waiting")
      .eq("day", today)
      .eq("transfer_to", "ruat")
      .order("preferential", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    next = forRuat;
  }

  if (!next && kind === "counter") {
    const { data: transferred } = await supabase
      .from("tickets")
      .select("id, preferential, created_at")
      .eq("status", "waiting")
      .eq("day", today)
      .eq("transfer_to", "counter");
    let direct: { id: string; preferential?: boolean | null; created_at: string }[] = [];
    if (procIds.length > 0) {
      const { data } = await supabase
        .from("tickets")
        .select("id, preferential, created_at")
        .eq("status", "waiting")
        .eq("day", today)
        .in("procedure_id", procIds)
        .is("transfer_to", null);
      direct = data ?? [];
    }
    const merged = [...(transferred ?? []), ...direct].sort((a, b) => {
      const ap = a.preferential ? 1 : 0;
      const bp = b.preferential ? 1 : 0;
      if (bp !== ap) return bp - ap;
      return String(a.created_at).localeCompare(String(b.created_at));
    });
    next = merged[0] ? { id: merged[0].id } : null;
    if (!next) return null;
  }

  if (!next && kind === "cashier") {
    const { data: transferred } = await supabase
      .from("tickets")
      .select("id, preferential, created_at")
      .eq("status", "waiting")
      .eq("day", today)
      .eq("transfer_to", "cashier");
    let direct: { id: string; preferential?: boolean | null; created_at: string }[] = [];
    if (procIds.length > 0) {
      const { data } = await supabase
        .from("tickets")
        .select("id, preferential, created_at")
        .eq("status", "waiting")
        .eq("day", today)
        .in("procedure_id", procIds)
        .is("transfer_to", null);
      direct = data ?? [];
    }
    const merged = [...(transferred ?? []), ...direct].sort((a, b) => {
      const ap = a.preferential ? 1 : 0;
      const bp = b.preferential ? 1 : 0;
      if (bp !== ap) return bp - ap;
      return String(a.created_at).localeCompare(String(b.created_at));
    });
    next = merged[0] ? { id: merged[0].id } : null;
    if (!next) return null;
  }

  if (!next) {
    if (procIds.length === 0) {
      if (kind === "counter" || kind === "ruat" || kind === "cashier") return null;
      throw new Error("Este puesto no tiene trámites asignados");
    }
    const { data: normal } = await supabase
      .from("tickets")
      .select("id")
      .eq("status", "waiting")
      .eq("day", today)
      .in("procedure_id", procIds)
      .is("transfer_to", null)
      .order("preferential", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    next = normal;
  }

  if (!next) return null;

  const { data: updated, error } = await supabase
    .from("tickets")
    .update({
      status: "calling",
      service_point_id: servicePointId,
      operator_id: userId,
      called_at: new Date().toISOString(),
      transfer_to: null,
    } as never)
    .eq("id", next.id)
    .eq("status", "waiting")
    .select(
      "*, area:areas(*), procedure:procedures(*), service_point:service_points!service_point_id(*)",
    )
    .maybeSingle();
  if (error) {
    if (error.code === "23505") {
      throw new Error(
        "Ya tenés un turno en atención. Finalizalo o marcalo ausente antes de llamar al siguiente.",
      );
    }
    throw new Error(error.message);
  }
  if (!updated) {
    throw new Error("Ese turno ya fue tomado. Volvé a pulsar «Llamar siguiente».");
  }
  return updated;
}

export async function updateTicketStatusLegacy(
  supabase: Db,
  ticketId: string,
  status: "calling" | "finished" | "absent" | "cancelled",
) {
  const patch: Record<string, unknown> = { status };
  if (status === "calling") patch.called_at = new Date().toISOString();
  if (status === "finished" || status === "absent" || status === "cancelled") {
    patch.finished_at = new Date().toISOString();
    patch.transfer_to = null;
    patch.origin_service_point_id = null;
    patch.origin_operator_id = null;
  }
  const { data: t, error } = await supabase
    .from("tickets")
    .update(patch as never)
    .eq("id", ticketId)
    .select("*, area:areas(*), procedure:procedures(*)")
    .single();
  if (error) throw new Error(error.message);
  return t;
}

type TicketOriginFields = {
  origin_service_point_id?: string | null;
  origin_operator_id?: string | null;
  service_point_id: string | null;
  operator_id: string | null;
};

async function resolveRuatOrigin(supabase: Db, ticket: TicketOriginFields, userId: string) {
  if (ticket.origin_service_point_id) {
    return {
      originSp: ticket.origin_service_point_id,
      originOp: ticket.origin_operator_id ?? ticket.operator_id ?? userId,
    };
  }
  if (!ticket.service_point_id)
    return { originSp: null as string | null, originOp: null as string | null };
  const { data: sp } = await supabase
    .from("service_points")
    .select("kind, name")
    .eq("id", ticket.service_point_id)
    .maybeSingle();
  if (!sp) return { originSp: null, originOp: null };
  if (resolveSpKind(sp as { kind?: string | null; name: string }) !== "ruat") {
    return { originSp: null, originOp: null };
  }
  return {
    originSp: ticket.service_point_id,
    originOp: ticket.operator_id ?? userId,
  };
}

function assertTicketOwned(ticket: { status: string; operator_id: string | null }, userId: string) {
  if (ticket.status !== "calling" && ticket.status !== "in_service") {
    throw new Error("Solo se puede derivar un turno en atención");
  }
  if (ticket.operator_id && ticket.operator_id !== userId) {
    throw new Error("Este turno no está asignado a tu usuario");
  }
}

export async function transferToCounterLegacy(supabase: Db, userId: string, ticketId: string) {
  const { data: ticket, error: tErr } = await supabase
    .from("tickets")
    .select("*")
    .eq("id", ticketId)
    .single();
  if (tErr || !ticket) throw new Error("Ticket no encontrado");
  assertTicketOwned(ticket, userId);
  const t = ticket as TicketOriginFields;
  const { originSp, originOp } = await resolveRuatOrigin(supabase, t, userId);
  if (!originSp) throw new Error("Solo un operador RUAT puede derivar a ventanilla como origen");

  const { data: updated, error } = await supabase
    .from("tickets")
    .update({
      status: "waiting",
      transfer_to: "counter",
      origin_service_point_id: originSp,
      origin_operator_id: originOp,
      service_point_id: null,
      operator_id: null,
      called_at: null,
      started_at: null,
      finished_at: null,
    } as never)
    .eq("id", ticketId)
    .select("id, code, status")
    .single();
  if (error) throw new Error(error.message);
  return updated;
}

export async function transferToCashierLegacy(supabase: Db, userId: string, ticketId: string) {
  const { data: ticket, error: tErr } = await supabase
    .from("tickets")
    .select("*")
    .eq("id", ticketId)
    .single();
  if (tErr || !ticket) throw new Error("Ticket no encontrado");
  assertTicketOwned(ticket, userId);
  const t = ticket as TicketOriginFields;
  const { originSp, originOp } = await resolveRuatOrigin(supabase, t, userId);

  const { data: updated, error } = await supabase
    .from("tickets")
    .update({
      status: "waiting",
      transfer_to: "cashier",
      origin_service_point_id: originSp,
      origin_operator_id: originOp,
      service_point_id: null,
      operator_id: null,
      called_at: null,
      started_at: null,
      finished_at: null,
    } as never)
    .eq("id", ticketId)
    .select("id, code, status")
    .single();
  if (error) throw new Error(error.message);
  return updated;
}

export type IdlePeerOperatorLegacy = {
  servicePointId: string;
  servicePointName: string;
  operatorId: string;
  operatorName: string;
};

export function handoffLabelForKind(kind: "standard" | "ruat" | "counter" | "cashier") {
  if (kind === "counter") return "Pasar a ventanilla";
  if (kind === "cashier") return "Pasar a caja";
  return "Pasar a operador";
}

export async function listIdlePeerOperatorsLegacy(
  supabase: Db,
  userId: string,
): Promise<IdlePeerOperatorLegacy[]> {
  const { data: myPoints } = await supabase
    .from("service_points")
    .select("id, name, kind, operator_id, active")
    .eq("operator_id", userId);
  const mySp = (myPoints ?? []).find((p) => p.active) ?? (myPoints ?? [])[0];
  if (!mySp) return [];
  const myKind = resolveSpKind(mySp as { kind?: string | null; name: string });

  const { data: points } = await supabase
    .from("service_points")
    .select("id, name, kind, operator_id, active")
    .eq("active", true)
    .not("operator_id", "is", null);
  const peers = (points ?? []).filter((p) => {
    if (!p.operator_id || p.operator_id === userId || p.id === mySp.id) return false;
    return resolveSpKind(p as { kind?: string | null; name: string }) === myKind;
  });
  if (peers.length === 0) return [];

  const today = todayLaPaz();
  const peerIds = peers.map((p) => p.id);
  const { data: busyRows } = await supabase
    .from("tickets")
    .select("service_point_id")
    .eq("day", today)
    .in("service_point_id", peerIds)
    .in("status", ["calling", "in_service"]);
  const busy = new Set((busyRows ?? []).map((t) => t.service_point_id).filter(Boolean));
  const idle = peers.filter((p) => !busy.has(p.id));
  if (idle.length === 0) return [];

  const opIds = [...new Set(idle.map((p) => p.operator_id as string))];
  const { data: profiles } = await supabase
    .from("profiles")
    .select("id, full_name")
    .in("id", opIds);
  const nameById = new Map((profiles ?? []).map((p) => [p.id, p.full_name?.trim() || ""]));

  return idle.map((p) => ({
    servicePointId: p.id,
    servicePointName: p.name,
    operatorId: p.operator_id as string,
    operatorName: nameById.get(p.operator_id as string) || p.name,
  }));
}

export async function handoffTicketLegacy(
  supabase: Db,
  userId: string,
  ticketId: string,
  targetServicePointId: string,
) {
  const { data: ticket, error: tErr } = await supabase
    .from("tickets")
    .select("*")
    .eq("id", ticketId)
    .single();
  if (tErr || !ticket) throw new Error("Ticket no encontrado");
  if (ticket.status !== "calling" && ticket.status !== "in_service") {
    throw new Error("Solo se puede pasar un turno en atención");
  }
  if (ticket.operator_id !== userId) {
    throw new Error("Este turno no está asignado a tu usuario");
  }

  const { data: myPoints } = await supabase
    .from("service_points")
    .select("id, name, kind, active")
    .eq("operator_id", userId);
  const mySp = (myPoints ?? []).find((p) => p.active) ?? (myPoints ?? [])[0];
  if (!mySp) throw new Error("No tenés un puesto asignado");
  const myKind = resolveSpKind(mySp as { kind?: string | null; name: string });

  const { data: target, error: spErr } = await supabase
    .from("service_points")
    .select("id, name, kind, operator_id, active")
    .eq("id", targetServicePointId)
    .single();
  if (spErr || !target) throw new Error("Puesto destino no encontrado");
  if (!target.active) throw new Error("Ese puesto no está activo");
  if (!target.operator_id) throw new Error("Ese puesto no tiene operador asignado");
  if (target.operator_id === userId || target.id === mySp.id) {
    throw new Error("No podés pasarte el turno a vos mismo");
  }
  if (resolveSpKind(target as { kind?: string | null; name: string }) !== myKind) {
    throw new Error("Solo se puede pasar a un operador del mismo tipo de puesto");
  }

  const today = todayLaPaz();
  const { data: busy } = await supabase
    .from("tickets")
    .select("id")
    .eq("day", today)
    .eq("service_point_id", target.id)
    .in("status", ["calling", "in_service"])
    .limit(1)
    .maybeSingle();
  if (busy) throw new Error("Ese operador ya está atendiendo");

  const { data: updated, error } = await supabase
    .from("tickets")
    .update({
      status: "calling",
      service_point_id: target.id,
      operator_id: target.operator_id,
      called_at: new Date().toISOString(),
      started_at: null,
    } as never)
    .eq("id", ticketId)
    .eq("operator_id", userId)
    .in("status", ["calling", "in_service"])
    .select("id, code, status")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!updated) throw new Error("El turno ya no está en tu atención");
  return updated;
}

export async function returnToOriginLegacy(supabase: Db, userId: string, ticketId: string) {
  const { data: ticket, error: tErr } = await supabase
    .from("tickets")
    .select("*")
    .eq("id", ticketId)
    .single();
  if (tErr || !ticket) throw new Error("Ticket no encontrado");
  assertTicketOwned(ticket, userId);
  const originSp = (ticket as { origin_service_point_id?: string | null }).origin_service_point_id;
  const transferTo = originSp ? "origin" : "ruat";

  const { data: updated, error } = await supabase
    .from("tickets")
    .update({
      status: "waiting",
      transfer_to: transferTo,
      service_point_id: null,
      operator_id: null,
      called_at: null,
      started_at: null,
      finished_at: null,
    } as never)
    .eq("id", ticketId)
    .select("id, code, status")
    .single();
  if (error) throw new Error(error.message);
  return updated;
}

export async function getOperatorState(
  supabase: Db,
  userId: string,
  opts?: { includeDayTickets?: boolean },
) {
  const { data: dayQueueRow } = await supabase
    .from("settings")
    .select("value")
    .eq("key", "day_queues")
    .maybeSingle();
  const dayQueueValue =
    dayQueueRow?.value && typeof dayQueueRow.value === "object"
      ? (dayQueueRow.value as Record<string, unknown>)
      : {};
  const dayQueueEnabled = dayQueueValue.operator !== false;
  const includeDayTickets = opts?.includeDayTickets === true && dayQueueEnabled;
  const assigned = await findAssignedServicePoint(supabase, userId);
  const today = todayLaPaz();
  const spId = assigned?.id ?? null;
  const kind = assigned
    ? resolveSpKind(assigned as { kind?: string | null; name: string })
    : "standard";

  const activeSelect =
    "id, code, ci, status, preferential, origin_service_point_id, area:areas(name), procedure:procedures(name)";
  const recentSelect =
    "id, code, status, preferential, transfer_to, procedure:procedures(name), service_point:service_points!service_point_id(name)";

  const [
    { data: waitingRows },
    { data: myCallingRows },
    { data: recentRows },
    { data: roleRows },
    { data: userData },
    { data: spProcRows },
  ] = await Promise.all([
    spId
      ? supabase
          .from("tickets")
          .select("id, status, transfer_to, origin_service_point_id, code, procedure_id")
          .eq("day", today)
          .eq("status", "waiting")
      : Promise.resolve({
          data: [] as {
            id: string;
            status: string;
            transfer_to: string | null;
            origin_service_point_id: string | null;
            code: string;
            procedure_id: string | null;
          }[],
        }),
    spId
      ? supabase
          .from("tickets")
          .select(activeSelect)
          .eq("day", today)
          .eq("service_point_id", spId)
          .eq("operator_id", userId)
          .in("status", ["calling", "in_service"])
          .limit(1)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    includeDayTickets
      ? supabase
          .from("tickets")
          .select(recentSelect)
          .eq("day", today)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: null }),
    supabase.from("user_roles").select("role").eq("user_id", userId),
    supabase.auth.getUser(),
    spId
      ? supabase
          .from("service_point_procedures")
          .select("procedure_id")
          .eq("service_point_id", spId)
      : Promise.resolve({ data: [] as { procedure_id: string }[] }),
  ]);

  const waiting = waitingRows ?? [];
  const myCalling = (myCallingRows?.[0] ?? null) as {
    id: string;
    code: string;
    ci: string | null;
    status: string;
    origin_service_point_id: string | null;
    preferential?: boolean | null;
    area?: { name?: string } | null;
    procedure?: { name?: string } | null;
  } | null;
  const recent = recentRows ?? [];
  const roles = (roleRows ?? []).map((r) => r.role);
  const email = userData.user?.email ?? null;

  let queueCount = 0;
  if (assigned) {
    if (kind === "counter") {
      const mine = new Set((spProcRows ?? []).map((r) => r.procedure_id));
      queueCount = waiting.filter(
        (t) =>
          t.transfer_to === "counter" ||
          (t.transfer_to == null && !!t.procedure_id && mine.has(t.procedure_id)),
      ).length;
    } else if (kind === "cashier") {
      queueCount = waiting.filter(
        (t) => t.transfer_to === "cashier" || (t.transfer_to == null && /^C-/i.test(t.code)),
      ).length;
    } else if (kind === "ruat") {
      queueCount = waiting.filter(
        (t) =>
          (t.transfer_to === "origin" && t.origin_service_point_id === assigned.id) ||
          t.transfer_to === "ruat" ||
          t.transfer_to == null,
      ).length;
    } else {
      queueCount = waiting.filter((t) => t.transfer_to == null).length;
    }
  }

  let returnLabel = "Derivar a RUAT / Jefe";
  if (myCalling?.origin_service_point_id) {
    const { data: originSp } = await supabase
      .from("service_points")
      .select("name")
      .eq("id", myCalling.origin_service_point_id)
      .maybeSingle();
    const originName = (originSp?.name ?? "").toLowerCase();
    returnLabel = originName.includes("jefe") ? "Devolver a Jefe" : "Devolver a RUAT";
  }

  const canTransferToCounter = kind === "ruat" && !!myCalling;
  const canTransferToCashier = (kind === "ruat" || kind === "counter") && !!myCalling;
  const canReturnToOrigin = (kind === "counter" || kind === "cashier") && !!myCalling;
  const idlePeers = myCalling ? await listIdlePeerOperatorsLegacy(supabase, userId) : [];

  return {
    version: APP_VERSION_LABEL,
    user: {
      email,
      roles,
    },
    servicePoint: assigned
      ? {
          id: assigned.id,
          name: assigned.name,
          active: assigned.active,
          kind,
        }
      : null,
    queueCount,
    actions: {
      canTransferToCounter,
      canTransferToCashier,
      canReturnToOrigin,
      returnLabel,
      canHandoff: !!myCalling,
      handoffLabel: handoffLabelForKind(kind),
    },
    idlePeers,
    dayQueueEnabled,
    myCalling: myCalling
      ? {
          id: myCalling.id,
          code: myCalling.code,
          displayCode: formatTicketCodeLegacy(myCalling.code),
          status: myCalling.status,
          ci: myCalling.ci ?? null,
          area: myCalling.area?.name ?? null,
          procedure: myCalling.procedure?.name ?? null,
          origin_service_point_id: myCalling.origin_service_point_id ?? null,
          preferential: !!myCalling.preferential,
        }
      : null,
    ...(includeDayTickets
      ? {
          dayTickets: recent.map((t) => ({
            id: t.id,
            code: formatTicketCodeLegacy(t.code),
            status: t.status,
            preferential: !!(t as { preferential?: boolean | null }).preferential,
            transfer_to: (t as { transfer_to?: string | null }).transfer_to ?? null,
            procedure: (t as { procedure?: { name?: string } | null }).procedure?.name ?? "—",
            service_point:
              (t as { service_point?: { name?: string } | null }).service_point?.name ?? null,
          })),
        }
      : {}),
  };
}
