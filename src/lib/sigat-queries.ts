import { supabase } from "@/integrations/supabase/client";
import { todayLaPaz } from "@/lib/date";
import { isMissingQueuedAt } from "@/lib/transfer-queue";

export type Area = { id: string; code: string; name: string; active: boolean; sort_order: number };
export type Procedure = { id: string; area_id: string; name: string; active: boolean; sort_order: number };
export type ServicePoint = {
  id: string;
  name: string;
  active: boolean;
  operator_id: string | null;
  kind?: "standard" | "ruat" | "counter" | "cashier";
};
export type Ticket = {
  id: string; day: string; number: number; code: string; ci: string;
  area_id: string; procedure_id: string; status: string;
  service_point_id: string | null; operator_id: string | null;
  origin_service_point_id?: string | null;
  origin_operator_id?: string | null;
  transfer_to?: "counter" | "origin" | "ruat" | "cashier" | null;
  preferential?: boolean;
  created_at: string; called_at: string | null; started_at: string | null; finished_at: string | null;
};

export async function fetchAreas() {
  const { data } = await supabase.from("areas").select("*").eq("active", true).order("sort_order");
  return (data ?? []) as Area[];
}
export async function fetchAllAreas() {
  const { data } = await supabase.from("areas").select("*").order("sort_order");
  return (data ?? []) as Area[];
}
export async function fetchProcedures(areaId?: string) {
  let q = supabase.from("procedures").select("*").eq("active", true).order("sort_order");
  if (areaId) q = q.eq("area_id", areaId);
  const { data } = await q;
  return (data ?? []) as Procedure[];
}
export async function fetchAllProcedures() {
  const { data } = await supabase.from("procedures").select("*").order("sort_order");
  return (data ?? []) as Procedure[];
}
export async function fetchServicePoints() {
  const { data } = await supabase.from("service_points").select("*").order("name");
  return (data ?? []) as ServicePoint[];
}
export async function fetchServicePointProcedures() {
  const { data } = await supabase.from("service_point_procedures").select("*");
  return data ?? [];
}
export async function fetchTodayTickets() {
  const today = todayLaPaz();
  const { data } = await supabase
    .from("tickets")
    .select("*, area:areas(*), procedure:procedures(*), service_point:service_points!service_point_id(*)")
    .eq("day", today)
    .order("created_at", { ascending: false });
  return data ?? [];
}

/** Cola pública del día: sin CI ni datos internos. */
export type PublicDayTicket = {
  id: string;
  code: string;
  status: string;
  preferential?: boolean | null;
  transfer_to?: string | null;
  procedure?: { name: string } | null;
  service_point?: { name: string } | null;
};

export async function fetchPublicDayTickets() {
  const today = todayLaPaz();
  const { data } = await supabase
    .from("tickets")
    .select(
      "id, code, status, preferential, transfer_to, procedure:procedures(name), service_point:service_points!service_point_id(name)",
    )
    .eq("day", today)
    .order("created_at", { ascending: false })
    .limit(2000);
  return (data ?? []) as PublicDayTicket[];
}

/** Pantalla TV: solo estados visibles y columnas mínimas (menos egress). */
export async function fetchDisplayTickets() {
  const today = todayLaPaz();
  const full = await supabase
    .from("tickets")
    .select(
      "id, code, status, called_at, created_at, cashier_queued_at, counter_queued_at, preferential, service_point:service_points!service_point_id(name)",
    )
    .eq("day", today)
    .in("status", ["waiting", "calling", "in_service"])
    .order("created_at", { ascending: false });
  if (
    !isMissingQueuedAt(full.error, "counter_queued_at") &&
    !isMissingQueuedAt(full.error, "cashier_queued_at")
  ) {
    return full.data ?? [];
  }
  const first = await supabase
    .from("tickets")
    .select(
      "id, code, status, called_at, created_at, cashier_queued_at, preferential, service_point:service_points!service_point_id(name)",
    )
    .eq("day", today)
    .in("status", ["waiting", "calling", "in_service"])
    .order("created_at", { ascending: false });
  if (!isMissingQueuedAt(first.error, "cashier_queued_at")) return first.data ?? [];
  const { data } = await supabase
    .from("tickets")
    .select(
      "id, code, status, called_at, created_at, preferential, service_point:service_points!service_point_id(name)",
    )
    .eq("day", today)
    .in("status", ["waiting", "calling", "in_service"])
    .order("created_at", { ascending: false });
  return data ?? [];
}

/** Operador sin la cola del día: solo turnos que el puesto necesita para atender. */
export async function fetchOperatorDeskTickets() {
  const today = todayLaPaz();
  const { data } = await supabase
    .from("tickets")
    .select(
      "id, code, ci, status, created_at, called_at, preferential, procedure_id, service_point_id, operator_id, origin_service_point_id, origin_operator_id, transfer_to, area:areas(name), procedure:procedures(name), service_point:service_points!service_point_id(name, kind)",
    )
    .eq("day", today)
    .in("status", ["waiting", "calling", "in_service"])
    .order("created_at", { ascending: false })
    .limit(2000);
  return data ?? [];
}

/** Operador: columnas necesarias sin traer todo el registro. */
export async function fetchOperatorTickets() {
  const today = todayLaPaz();
  const { data } = await supabase
    .from("tickets")
    .select(
      "id, code, ci, status, created_at, called_at, preferential, procedure_id, service_point_id, operator_id, origin_service_point_id, origin_operator_id, transfer_to, area:areas(name), procedure:procedures(name), service_point:service_points!service_point_id(name, kind)",
    )
    .eq("day", today)
    .order("created_at", { ascending: false })
    .limit(2000);
  return data ?? [];
}

/** Dashboard admin: métricas del día sin payload completo. */
export async function fetchAdminDashboardTickets() {
  const today = todayLaPaz();
  const { data } = await supabase
    .from("tickets")
    .select(
      "id, status, procedure_id, service_point_id, started_at, finished_at, procedure:procedures(name), service_point:service_points!service_point_id(name)",
    )
    .eq("day", today)
    .order("created_at", { ascending: false });
  return data ?? [];
}

export type TicketRatingRow = {
  id: string;
  ticket_id: string;
  score: number;
  comment: string | null;
  created_at: string;
  ticket?: { code: string; service_point?: { name: string } | null } | null;
};

export async function fetchTodayRatings() {
  const today = todayLaPaz();
  const { data: tickets } = await supabase.from("tickets").select("id").eq("day", today);
  const ids = (tickets ?? []).map((t) => t.id);
  if (!ids.length) return [] as TicketRatingRow[];
  const { data } = await supabase
    .from("ticket_ratings")
    .select("*, ticket:tickets(code, service_point:service_points!service_point_id(name))")
    .in("ticket_id", ids)
    .order("created_at", { ascending: false });
  return (data ?? []) as TicketRatingRow[];
}
