import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import {
  fetchOperatorDeskTickets,
  fetchOperatorTickets,
  fetchServicePointProcedures,
  fetchServicePoints,
} from "@/lib/sigat-queries";
import { useDayQueueSettingsQuery } from "@/lib/day-queue-settings";
import { isPageVisible } from "@/lib/page-visible";
import {
  callNextTicket,
  handoffTicketToOperator,
  listIdlePeerOperators,
  returnTicketToOrigin,
  transferTicketToCashier,
  transferTicketToCounter,
  updateTicketStatus,
} from "@/lib/sigat.functions";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatTicketCode, TicketCodeView, ticketCodeMatches } from "@/lib/ticket-code";
import {
  ensureDesktopNotifyPermission,
  getDesktopNotifyPermission,
  registerNotifyServiceWorker,
  showDesktopNotify,
  type DesktopNotifyPermission,
} from "@/lib/desktop-notify";
import { toast } from "sonner";
import {
  PhoneCall,
  RefreshCcw,
  UserX,
  CheckCircle2,
  Building2,
  ArrowRightLeft,
  Undo2,
  Bell,
  Banknote,
  Users,
  Search,
  TicketPlus,
} from "lucide-react";

export const Route = createFileRoute("/_authenticated/operator")({
  head: () => ({ meta: [{ title: "Puesto de atención — SIGAT" }] }),
  component: OperatorPage,
});

type TicketRow = {
  id: string;
  code: string;
  ci: string;
  status: string;
  procedure_id?: string;
  created_at: string;
  called_at: string | null;
  area?: { name: string } | null;
  procedure?: { name: string } | null;
  service_point_id: string | null;
  operator_id: string | null;
  origin_service_point_id?: string | null;
  origin_operator_id?: string | null;
  transfer_to?: "counter" | "origin" | "ruat" | "cashier" | null;
  preferential?: boolean;
  service_point?: { name: string; kind?: string } | null;
};

function resolveSpKind(sp: { kind?: string | null; name: string } | null | undefined) {
  if (!sp) return "standard" as const;
  if (
    sp.kind === "ruat" ||
    sp.kind === "counter" ||
    sp.kind === "cashier" ||
    sp.kind === "standard"
  )
    return sp.kind;
  const n = sp.name.toLowerCase();
  if (n.includes("ventanilla")) return "counter" as const;
  if (n.includes("caja")) return "cashier" as const;
  if (n.includes("ruat") || n.includes("jefe")) return "ruat" as const;
  return "standard" as const;
}

function isJefeDesk(name: string | null | undefined) {
  return (name ?? "").toLowerCase().includes("jefe");
}

function originReturnLabel(originName: string | null | undefined) {
  return isJefeDesk(originName) ? "Devolver a Jefe" : "Devolver a RUAT";
}

function OperatorPage() {
  const { user } = Route.useRouteContext();
  const qc = useQueryClient();
  const [notifyPerm, setNotifyPerm] = useState<DesktopNotifyPermission>(() =>
    getDesktopNotifyPermission(),
  );
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [ticketQuery, setTicketQuery] = useState("");
  const justCalledNextRef = useRef(false);
  const skipIncomingHandoffToastRef = useRef(true);
  const lastCallingIdRef = useRef<string | null>(null);

  const sps = useQuery({
    queryKey: ["service_points"],
    queryFn: fetchServicePoints,
    staleTime: 60_000,
  });
  const spp = useQuery({
    queryKey: ["spp"],
    queryFn: fetchServicePointProcedures,
    staleTime: 60_000,
  });
  const dayQueues = useDayQueueSettingsQuery();
  const showDayQueue = dayQueues.ready && dayQueues.settings.operator;
  const tickets = useQuery({
    queryKey: ["today_tickets", showDayQueue ? "day" : "desk"],
    queryFn: showDayQueue ? fetchOperatorTickets : fetchOperatorDeskTickets,
    staleTime: 30_000,
    enabled: dayQueues.ready,
  });

  const callFn = useServerFn(callNextTicket);
  const upFn = useServerFn(updateTicketStatus);
  const transferFn = useServerFn(transferTicketToCounter);
  const transferCashierFn = useServerFn(transferTicketToCashier);
  const returnFn = useServerFn(returnTicketToOrigin);
  const listIdleFn = useServerFn(listIdlePeerOperators);
  const handoffFn = useServerFn(handoffTicketToOperator);

  useEffect(() => {
    localStorage.removeItem("sigat_sp");
  }, []);

  const assignedSp = useMemo(() => {
    const points = sps.data ?? [];
    return (
      points.find((p) => p.operator_id === user.id && p.active) ??
      points.find((p) => p.operator_id === user.id) ??
      null
    );
  }, [sps.data, user.id]);

  const spId = assignedSp?.id ?? null;
  const spKind = resolveSpKind(assignedSp);
  const needsTransferNotify = spKind === "ruat" || spKind === "counter" || spKind === "cashier";

  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const notifySeededRef = useRef(false);

  // Al cambiar de puesto, reiniciar memoria de avisos
  useEffect(() => {
    notifiedKeysRef.current = new Set();
    notifySeededRef.current = false;
  }, [spId, spKind]);

  // SW + estado de permiso (el permiso real se pide con el botón)
  useEffect(() => {
    if (!needsTransferNotify) return;
    setNotifyPerm(getDesktopNotifyPermission());
    void registerNotifyServiceWorker();
  }, [needsTransferNotify]);

  useEffect(() => {
    const refreshIfVisible = () => {
      if (!isPageVisible()) return;
      void qc.invalidateQueries({ queryKey: ["today_tickets"] });
    };
    const ch = supabase
      .channel("op-tickets")
      .on("postgres_changes", { event: "*", schema: "public", table: "tickets" }, refreshIfVisible)
      .subscribe();
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      supabase.removeChannel(ch);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [qc]);

  // Detectar derivaciones por la cola (más fiable que el payload realtime old/new)
  useEffect(() => {
    if (!needsTransferNotify || !tickets.data) return;
    const list = tickets.data as TicketRow[];

    const relevant: { key: string; title: string; body: string }[] = [];
    for (const t of list) {
      if (t.status !== "waiting" || !t.transfer_to) continue;
      if (spKind === "counter" && t.transfer_to === "counter") {
        relevant.push({
          key: `counter:${t.id}`,
          title: "Turno derivado a ventanilla",
          body: `${formatTicketCode(t.code)} espera en cola de ventanilla. Pulsa «Llamar siguiente».`,
        });
      } else if (spKind === "cashier" && t.transfer_to === "cashier") {
        relevant.push({
          key: `cashier:${t.id}`,
          title: "Turno derivado a caja",
          body: `${formatTicketCode(t.code)} espera en cola de caja. Pulsa «Llamar siguiente».`,
        });
      } else if (
        spKind === "ruat" &&
        t.transfer_to === "origin" &&
        spId &&
        t.origin_service_point_id === spId
      ) {
        relevant.push({
          key: `origin:${t.id}`,
          title: "Turno devuelto al origen",
          body: `${formatTicketCode(t.code)} vuelve a tu puesto. Pulsa «Llamar siguiente».`,
        });
      } else if (spKind === "ruat" && t.transfer_to === "ruat") {
        relevant.push({
          key: `ruat:${t.id}`,
          title: "Turno derivado a RUAT / Jefe",
          body: `${formatTicketCode(t.code)} espera en cola. Pulsa «Llamar siguiente».`,
        });
      }
    }

    if (!notifySeededRef.current) {
      for (const item of relevant) notifiedKeysRef.current.add(item.key);
      notifySeededRef.current = true;
      return;
    }

    for (const item of relevant) {
      if (notifiedKeysRef.current.has(item.key)) continue;
      notifiedKeysRef.current.add(item.key);
      toast.info(`${item.title}: ${item.body.split(" ")[0]}`, { duration: 12_000 });
      void showDesktopNotify({
        title: item.title,
        body: item.body,
        tag: item.key,
        withSound: true,
      }).then((ok) => {
        if (!ok && getDesktopNotifyPermission() !== "granted") {
          toast.warning("Activa las notificaciones de Windows con el botón de la campana");
        }
      });
    }
  }, [tickets.data, needsTransferNotify, spKind, spId]);

  const idlePeers = useQuery({
    queryKey: ["idle_peer_operators", spId],
    queryFn: () => listIdleFn(),
    enabled: handoffOpen && !!spId,
    staleTime: 5_000,
  });

  const callNext = useMutation({
    mutationFn: async () => callFn({ data: { servicePointId: spId! } }),
    retry: 0,
    onSuccess: (t) => {
      if (!t) toast.info("No hay turnos en espera para este puesto");
      else {
        justCalledNextRef.current = true;
        toast.success(`Llamando ${formatTicketCode((t as { code: string }).code)}`);
      }
      qc.invalidateQueries({ queryKey: ["today_tickets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const doUpdate = useMutation({
    mutationFn: async (p: {
      id: string;
      status: "calling" | "in_service" | "finished" | "absent" | "cancelled";
    }) => upFn({ data: { ticketId: p.id, status: p.status } }),
    onSuccess: (_t, p) => {
      qc.invalidateQueries({ queryKey: ["today_tickets"] });
      if (p.status === "calling") toast.success("Llamado repetido en pantalla TV");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const doTransfer = useMutation({
    mutationFn: async (ticketId: string) => transferFn({ data: { ticketId } }),
    onSuccess: () => {
      toast.success("Derivado a ventanilla");
      qc.invalidateQueries({ queryKey: ["today_tickets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const doTransferCashier = useMutation({
    mutationFn: async (ticketId: string) => transferCashierFn({ data: { ticketId } }),
    onSuccess: () => {
      toast.success("Derivado a caja");
      qc.invalidateQueries({ queryKey: ["today_tickets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const doReturn = useMutation({
    mutationFn: async (ticketId: string) => returnFn({ data: { ticketId } }),
    onSuccess: (_t, ticketId) => {
      const row = (tickets.data as TicketRow[] | undefined)?.find((x) => x.id === ticketId);
      if (!row?.origin_service_point_id) {
        toast.success("Derivado a RUAT / Jefe");
      } else {
        const originName = (sps.data ?? []).find((p) => p.id === row.origin_service_point_id)?.name;
        toast.success(isJefeDesk(originName) ? "Devuelto al Jefe" : "Devuelto al RUAT de origen");
      }
      qc.invalidateQueries({ queryKey: ["today_tickets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const doHandoff = useMutation({
    mutationFn: async (p: {
      ticketId: string;
      targetServicePointId: string;
      targetLabel: string;
    }) => {
      const row = await handoffFn({
        data: { ticketId: p.ticketId, targetServicePointId: p.targetServicePointId },
      });
      return { row, targetLabel: p.targetLabel };
    },
    onSuccess: ({ row, targetLabel }) => {
      const code = formatTicketCode((row as { code?: string } | null)?.code);
      toast.success(`${code && code !== "—" ? code : "Turno"} pasado a ${targetLabel}`);
      setHandoffOpen(false);
      qc.invalidateQueries({ queryKey: ["today_tickets"] });
      qc.invalidateQueries({ queryKey: ["idle_peer_operators"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const myCalling = useMemo(
    () =>
      (tickets.data as TicketRow[] | undefined)?.find(
        (t) =>
          t.service_point_id === spId &&
          t.operator_id === user.id &&
          (t.status === "calling" || t.status === "in_service"),
      ) ?? null,
    [tickets.data, spId, user.id],
  );

  const queueCount = useMemo(() => {
    const list = (tickets.data as TicketRow[] | undefined) ?? [];
    if (spKind === "counter") {
      const mine = new Set(
        (spp.data ?? []).filter((r) => r.service_point_id === spId).map((r) => r.procedure_id),
      );
      return list.filter(
        (t) =>
          t.status === "waiting" &&
          (t.transfer_to === "counter" ||
            (t.transfer_to == null && !!t.procedure_id && mine.has(t.procedure_id))),
      ).length;
    }
    if (spKind === "cashier") {
      return list.filter(
        (t) =>
          t.status === "waiting" &&
          (t.transfer_to === "cashier" || (t.transfer_to == null && /^C-/i.test(t.code))),
      ).length;
    }
    if (spKind === "ruat" && spId) {
      return list.filter(
        (t) =>
          t.status === "waiting" &&
          ((t.transfer_to === "origin" && t.origin_service_point_id === spId) ||
            t.transfer_to === "ruat" ||
            t.transfer_to == null),
      ).length;
    }
    return list.filter((t) => t.status === "waiting" && t.transfer_to == null).length;
  }, [tickets.data, spKind, spId, spp.data]);

  const allDayTickets = (tickets.data as TicketRow[] | undefined) ?? [];
  const dayTickets = useMemo(
    () => allDayTickets.filter((t) => ticketCodeMatches(t.code, ticketQuery)),
    [tickets.data, ticketQuery],
  );

  useEffect(() => {
    const id = myCalling?.id ?? null;
    if (skipIncomingHandoffToastRef.current) {
      skipIncomingHandoffToastRef.current = false;
      lastCallingIdRef.current = id;
      return;
    }
    const prev = lastCallingIdRef.current;
    lastCallingIdRef.current = id;
    if (!id || id === prev) return;
    if (justCalledNextRef.current) {
      justCalledNextRef.current = false;
      return;
    }
    const code = formatTicketCode(myCalling?.code);
    toast.info(`Te pasaron el turno ${code}`, { duration: 12_000 });
    void showDesktopNotify({
      title: "Turno pasado a tu puesto",
      body: `${code} está llamando en tu puesto.`,
      tag: `handoff:${id}`,
      withSound: true,
    });
  }, [myCalling]);
  const canTransferToRuat = (spKind === "counter" || spKind === "cashier") && !!myCalling;
  const canTransferToCashier = (spKind === "ruat" || spKind === "counter") && !!myCalling;

  const originDeskName = useMemo(() => {
    if (!myCalling?.origin_service_point_id) return null;
    return (sps.data ?? []).find((p) => p.id === myCalling.origin_service_point_id)?.name ?? null;
  }, [myCalling?.origin_service_point_id, sps.data]);

  const returnOriginLabel = myCalling?.origin_service_point_id
    ? originReturnLabel(originDeskName)
    : "Derivar a RUAT / Jefe";
  const returnOriginPendingLabel = myCalling?.origin_service_point_id
    ? "Devolviendo..."
    : "Derivando...";
  const handoffLabel =
    spKind === "counter"
      ? "Pasar a ventanilla"
      : spKind === "cashier"
        ? "Pasar a caja"
        : "Pasar a operador";
  const handoffEmpty =
    spKind === "counter"
      ? "No hay ventanillas libres."
      : spKind === "cashier"
        ? "No hay cajas libres."
        : "No hay operadores libres del mismo tipo.";

  if (sps.isLoading) {
    return (
      <div className="mx-auto max-w-lg p-4 md:p-10">
        <p className="text-sm text-muted-foreground">Cargando puesto de atención…</p>
      </div>
    );
  }

  if (!assignedSp) {
    return (
      <div className="mx-auto max-w-lg p-4 md:p-10">
        <div className="rounded-2xl border border-dashed border-border bg-card p-6 text-center md:p-8">
          <Building2 className="mx-auto h-10 w-10 text-muted-foreground" />
          <h1 className="mt-4 text-xl font-bold md:text-2xl">Sin puesto asignado</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Tu usuario no tiene un puesto de atención vinculado. Un administrador debe asignarte uno
            en la sección Puestos.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:space-y-6 md:p-10">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground md:text-xs">
            Puesto de atención
          </p>
          <h1 className="text-2xl font-extrabold leading-tight md:text-3xl">{assignedSp.name}</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            {spKind === "ruat"
              ? isJefeDesk(assignedSp.name)
                ? "Jefe de Recaudaciones — puede derivar a ventanilla o caja"
                : "Operador RUAT — puede derivar a ventanilla o caja"
              : spKind === "counter"
                ? "Ventanilla — puede derivar a caja o devolver al origen"
                : spKind === "cashier"
                  ? "Caja — puede devolver al origen (RUAT o Jefe)"
                  : "Puesto general"}
          </p>
          {!assignedSp.active && (
            <p className="mt-1 text-sm text-destructive">Este puesto está inactivo.</p>
          )}
        </div>
        <Link
          to="/host"
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-semibold hover:bg-accent"
        >
          <TicketPlus className="h-4 w-4" /> Sacar turno
        </Link>
      </div>

      {needsTransferNotify && notifyPerm !== "unsupported" && notifyPerm !== "granted" && (
        <div className="flex flex-col gap-2 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2 text-sm">
            <Bell className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              {notifyPerm === "denied"
                ? "El navegador bloqueó las notificaciones. Actívalas en el candado de la barra de direcciones → Notificaciones → Permitir."
                : "Activa las notificaciones de Windows para enterarte de derivaciones aunque estés en otro programa."}
            </p>
          </div>
          {notifyPerm !== "denied" && (
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  await registerNotifyServiceWorker();
                  const p = await ensureDesktopNotifyPermission();
                  setNotifyPerm(p);
                  if (p === "granted") {
                    toast.success("Notificaciones activadas");
                    await showDesktopNotify({
                      title: "SIGAT listo",
                      body: "Así verás los avisos de derivación en Windows.",
                      tag: "sigat-test",
                      withSound: true,
                    });
                  } else if (p === "denied") {
                    toast.error("Permiso denegado en el navegador");
                  }
                })();
              }}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-gradient-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-elegant"
            >
              <Bell className="h-4 w-4" /> Activar notificaciones
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 md:gap-4">
        <Stat label="En espera" value={queueCount} />
        <Stat
          label="Mi turno"
          value={myCalling ? <TicketCodeView code={myCalling.code} /> : "—"}
          highlight
          priority={!!myCalling?.preferential}
        />
        <Stat
          label="Estado"
          value={myCalling ? (myCalling.status === "calling" ? "Llamando" : "Atención") : "Libre"}
        />
      </div>

      {myCalling ? (
        <div
          className={`rounded-2xl border-2 p-4 md:rounded-3xl md:p-8 ${
            myCalling.preferential
              ? "border-sky-400 bg-gradient-to-b from-sky-50 to-transparent"
              : "border-primary/40 bg-gradient-to-b from-primary/5 to-transparent"
          }`}
        >
          <div className="text-center">
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground md:text-xs">
              {myCalling.preferential ? "Ticket preferente" : "Ticket actual"}
            </p>
            <p
              className={`mt-1 font-ticket text-6xl font-black leading-none md:mt-2 md:text-7xl ${
                myCalling.preferential ? "text-sky-600" : "text-primary"
              }`}
            >
              <TicketCodeView code={myCalling.code} />
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-1.5 text-xs md:mt-3 md:gap-2 md:text-sm">
              {myCalling.preferential ? (
                <span className="rounded-full bg-sky-100 px-2.5 py-1 font-medium text-sky-800 md:px-3">
                  Prioridad
                </span>
              ) : null}
              <span className="rounded-full bg-accent px-2.5 py-1 font-medium md:px-3">
                {myCalling.area?.name}
              </span>
              <span className="rounded-full bg-accent px-2.5 py-1 font-medium md:px-3">
                {myCalling.procedure?.name}
              </span>
              {myCalling.ci ? (
                <span className="rounded-full border border-border px-2.5 py-1 md:px-3">
                  CI: {myCalling.ci}
                </span>
              ) : null}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2 md:mt-6 md:grid-cols-3">
            <ActionBtn
              onClick={() => doUpdate.mutate({ id: myCalling.id, status: "calling" })}
              icon={RefreshCcw}
              label="Repetir llamado"
            />
            {spKind === "ruat" && (
              <ActionBtn
                onClick={() => doTransfer.mutate(myCalling.id)}
                icon={ArrowRightLeft}
                label={doTransfer.isPending ? "Derivando..." : "Derivar a ventanilla"}
              />
            )}
            {canTransferToCashier && (
              <ActionBtn
                onClick={() => doTransferCashier.mutate(myCalling.id)}
                icon={Banknote}
                label={doTransferCashier.isPending ? "Derivando..." : "Derivar a caja"}
              />
            )}
            {canTransferToRuat && (
              <ActionBtn
                onClick={() => doReturn.mutate(myCalling.id)}
                icon={myCalling.origin_service_point_id ? Undo2 : ArrowRightLeft}
                label={doReturn.isPending ? returnOriginPendingLabel : returnOriginLabel}
              />
            )}
            {spKind === "cashier" ? <div className="hidden md:block" aria-hidden /> : null}
            <ActionBtn
              variant="handoff"
              onClick={() => setHandoffOpen(true)}
              icon={Users}
              label={handoffLabel}
            />
            <ActionBtn
              variant="success"
              onClick={() => doUpdate.mutate({ id: myCalling.id, status: "finished" })}
              icon={CheckCircle2}
              label="Finalizar"
            />
            <ActionBtn
              variant="warning"
              onClick={() => doUpdate.mutate({ id: myCalling.id, status: "absent" })}
              icon={UserX}
              label="Ausente"
            />
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-border p-6 text-center md:rounded-3xl md:p-10">
          <p className="text-base text-muted-foreground md:text-lg">No estás atendiendo a nadie</p>
          <button
            type="button"
            onClick={() => callNext.mutate()}
            disabled={callNext.isPending || !assignedSp.active}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-primary px-6 py-4 text-base font-semibold text-primary-foreground shadow-elegant hover:brightness-105 disabled:opacity-50 md:w-auto md:rounded-full md:px-8 md:py-3.5 md:text-lg"
          >
            <PhoneCall className="h-5 w-5" />{" "}
            {callNext.isPending ? "Llamando..." : "Llamar siguiente"}
          </button>
        </div>
      )}

      {showDayQueue ? (
      <div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground md:text-sm">
              Cola del día
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {ticketQuery.trim()
                ? `${dayTickets.length} de ${allDayTickets.length} turno${allDayTickets.length === 1 ? "" : "s"}`
                : `${allDayTickets.length} turno${allDayTickets.length === 1 ? "" : "s"} de hoy`}
            </p>
          </div>
          <label className="relative block w-full sm:max-w-xs">
            <span className="sr-only">Buscar por número de ticket</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={ticketQuery}
              onChange={(e) => setTicketQuery(e.target.value)}
              placeholder="Buscar por número (ej. V39)"
              className="h-11 w-full rounded-xl border border-border bg-background py-2 pl-9 pr-3 text-sm outline-none ring-primary/30 placeholder:text-muted-foreground focus:border-primary focus:ring-2"
            />
          </label>
        </div>

        <div className="mt-3 max-h-[min(70vh,40rem)] space-y-2 overflow-y-auto md:hidden">
          {dayTickets.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              {allDayTickets.length === 0
                ? "Sin turnos hoy"
                : `No hay un turno que coincida con “${ticketQuery.trim()}”`}
            </p>
          ) : (
            dayTickets.map((t) => (
              <div
                key={t.id}
                className={`rounded-2xl border px-3.5 py-3 ${
                  t.preferential ? "border-sky-300 bg-sky-50" : "border-border bg-card"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <span
                    className={`font-ticket text-xl font-bold ${t.preferential ? "text-sky-600" : "text-primary"}`}
                  >
                    <TicketCodeView code={t.code} />
                    {t.preferential ? (
                      <span className="ml-2 align-middle text-[10px] font-semibold uppercase tracking-wide text-sky-700">
                        Prioridad
                      </span>
                    ) : null}
                  </span>
                  <StatusPill s={t.status} transferTo={t.transfer_to} />
                </div>
                <p className="mt-1 text-sm font-medium leading-snug">{t.procedure?.name ?? "—"}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t.service_point?.name ?? "Sin puesto"}
                </p>
              </div>
            ))
          )}
        </div>

        <div className="mt-3 hidden max-h-[min(70vh,40rem)] overflow-auto rounded-2xl border border-border bg-card md:block">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted/50 text-left text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-4 py-2">Turno</th>
                <th className="px-4 py-2">Trámite</th>
                <th className="px-4 py-2">Estado</th>
                <th className="px-4 py-2">Puesto</th>
              </tr>
            </thead>
            <tbody>
              {dayTickets.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-sm text-muted-foreground">
                    {allDayTickets.length === 0
                      ? "Sin turnos hoy"
                      : `No hay un turno que coincida con “${ticketQuery.trim()}”`}
                  </td>
                </tr>
              ) : (
                dayTickets.map((t) => (
                  <tr
                    key={t.id}
                    className={`border-t ${t.preferential ? "border-sky-200 bg-sky-50" : "border-border"}`}
                  >
                    <td
                      className={`px-4 py-2 font-ticket font-bold ${t.preferential ? "text-sky-600" : ""}`}
                    >
                      <TicketCodeView code={t.code} />
                      {t.preferential ? (
                        <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide text-sky-700">
                          Prioridad
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2">{t.procedure?.name}</td>
                    <td className="px-4 py-2">
                      <StatusPill s={t.status} transferTo={t.transfer_to} />
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">
                      {t.service_point?.name ?? "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      ) : null}

      <Dialog open={handoffOpen} onOpenChange={setHandoffOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{handoffLabel}</DialogTitle>
            <DialogDescription>
              El turno pasa enseguida al puesto elegido y se anuncia en la TV.
            </DialogDescription>
          </DialogHeader>
          {idlePeers.isLoading ? (
            <p className="text-sm text-muted-foreground">Buscando operadores libres…</p>
          ) : idlePeers.isError ? (
            <p className="text-sm text-destructive">{(idlePeers.error as Error).message}</p>
          ) : (idlePeers.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">{handoffEmpty}</p>
          ) : (
            <ul className="space-y-2">
              {(idlePeers.data ?? []).map((peer) => (
                <li key={peer.servicePointId}>
                  <button
                    type="button"
                    disabled={doHandoff.isPending || !myCalling}
                    onClick={() =>
                      doHandoff.mutate({
                        ticketId: myCalling!.id,
                        targetServicePointId: peer.servicePointId,
                        targetLabel: peer.servicePointName,
                      })
                    }
                    className="flex min-h-12 w-full items-center justify-between rounded-xl border border-border bg-background px-3 py-3 text-left text-sm font-medium transition hover:bg-accent disabled:opacity-50"
                  >
                    <span>
                      {peer.servicePointName}
                      {peer.operatorName && peer.operatorName !== peer.servicePointName ? (
                        <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                          {peer.operatorName}
                        </span>
                      ) : null}
                    </span>
                    <span className="text-xs text-muted-foreground">Libre</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({
  label,
  value,
  highlight,
  priority,
}: {
  label: string;
  value: React.ReactNode;
  highlight?: boolean;
  priority?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border bg-card p-3 md:rounded-2xl md:p-5 ${
        priority
          ? "border-sky-400 bg-sky-50"
          : highlight
            ? "border-primary/30 bg-primary/5"
            : "border-border"
      }`}
    >
      <p className="text-[9px] uppercase tracking-widest text-muted-foreground md:text-xs">
        {label}
      </p>
      <p
        className={`mt-0.5 font-extrabold leading-none md:mt-1 ${
          highlight
            ? `font-ticket text-2xl md:text-3xl ${priority ? "text-sky-600" : "text-primary"}`
            : "text-xl md:text-3xl"
        }`}
      >
        {value}
      </p>
    </div>
  );
}

function ActionBtn({
  onClick,
  icon: Icon,
  label,
  primary,
  variant,
}: {
  onClick: () => void;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  primary?: boolean;
  variant?: "success" | "warning" | "destructive" | "handoff";
}) {
  const cls = primary
    ? "bg-gradient-primary text-primary-foreground shadow-elegant hover:brightness-105"
    : variant === "success"
      ? "bg-success text-success-foreground hover:brightness-105"
      : variant === "warning"
        ? "bg-warning text-warning-foreground hover:brightness-105"
        : variant === "destructive"
          ? "bg-destructive text-destructive-foreground hover:brightness-105"
          : variant === "handoff"
            ? "bg-indigo-200 text-indigo-900 hover:bg-indigo-300"
            : "border border-border bg-background hover:bg-accent";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-3 py-3 text-sm font-semibold transition md:min-h-0 ${cls}`}
    >
      <Icon className="h-4 w-4 shrink-0" /> {label}
    </button>
  );
}

function StatusPill({ s, transferTo }: { s: string; transferTo?: string | null }) {
  if (s === "waiting" && transferTo === "counter") {
    return (
      <span className="inline-flex shrink-0 rounded-full bg-warning/20 px-2 py-0.5 text-[10px] font-medium text-warning-foreground md:text-xs">
        A ventanilla
      </span>
    );
  }
  if (s === "waiting" && transferTo === "origin") {
    return (
      <span className="inline-flex shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary md:text-xs">
        Vuelve al origen
      </span>
    );
  }
  if (s === "waiting" && transferTo === "ruat") {
    return (
      <span className="inline-flex shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary md:text-xs">
        A RUAT / Jefe
      </span>
    );
  }
  if (s === "waiting" && transferTo === "cashier") {
    return (
      <span className="inline-flex shrink-0 rounded-full bg-warning/20 px-2 py-0.5 text-[10px] font-medium text-warning-foreground md:text-xs">
        A caja
      </span>
    );
  }
  const map: Record<string, { label: string; cls: string }> = {
    waiting: { label: "En espera", cls: "bg-muted text-foreground" },
    calling: { label: "Llamando", cls: "bg-warning/20 text-warning-foreground" },
    in_service: { label: "En atención", cls: "bg-primary/15 text-primary" },
    finished: { label: "Finalizado", cls: "bg-success/15 text-success" },
    absent: { label: "Ausente", cls: "bg-destructive/10 text-destructive" },
    cancelled: { label: "Cancelado", cls: "bg-destructive/10 text-destructive" },
  };
  const m = map[s] ?? { label: s, cls: "bg-muted" };
  return (
    <span
      className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium md:text-xs ${m.cls}`}
    >
      {m.label}
    </span>
  );
}
