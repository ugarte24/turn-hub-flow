import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fetchPublicDayTickets, type PublicDayTicket } from "@/lib/sigat-queries";
import { TicketCodeView, ticketCodeMatches } from "@/lib/ticket-code";
import { isPageVisible } from "@/lib/page-visible";

export function DayQueue({
  highlightCode,
  heading = "Cola del día",
}: {
  highlightCode?: string | null;
  heading?: string;
}) {
  const qc = useQueryClient();
  const [ticketQuery, setTicketQuery] = useState("");
  const tickets = useQuery({
    queryKey: ["public_day_tickets"],
    queryFn: fetchPublicDayTickets,
    staleTime: 15_000,
  });

  useEffect(() => {
    const refreshIfVisible = () => {
      if (!isPageVisible()) return;
      void qc.invalidateQueries({ queryKey: ["public_day_tickets"] });
    };
    const ch = supabase
      .channel("public-day-tickets")
      .on("postgres_changes", { event: "*", schema: "public", table: "tickets" }, refreshIfVisible)
      .subscribe();
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      supabase.removeChannel(ch);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [qc]);

  const all = (tickets.data ?? []) as PublicDayTicket[];
  const filtered = useMemo(
    () => all.filter((t) => ticketCodeMatches(t.code, ticketQuery)),
    [all, ticketQuery],
  );

  return (
    <div id="cola">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground md:text-sm">
            {heading}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {ticketQuery.trim()
              ? `${filtered.length} de ${all.length} turno${all.length === 1 ? "" : "s"}`
              : `${all.length} turno${all.length === 1 ? "" : "s"} de hoy`}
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

      <div className="mt-3 max-h-[min(70vh,40rem)] space-y-2 overflow-y-auto">
        {tickets.isLoading ? (
          <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            Cargando cola…
          </p>
        ) : filtered.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            {all.length === 0
              ? "Sin turnos hoy"
              : `No hay un turno que coincida con “${ticketQuery.trim()}”`}
          </p>
        ) : (
          filtered.map((t) => {
            const mine = !!highlightCode && ticketCodeMatches(t.code, highlightCode);
            return (
              <div
                key={t.id}
                className={`rounded-2xl border px-3.5 py-3 ${
                  mine
                    ? "border-primary bg-primary/10 ring-2 ring-primary/30"
                    : t.preferential
                      ? "border-sky-300 bg-sky-50"
                      : "border-border bg-card"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <span
                    className={`font-ticket text-xl font-bold ${
                      mine ? "text-primary" : t.preferential ? "text-sky-600" : "text-primary"
                    }`}
                  >
                    <TicketCodeView code={t.code} />
                    {mine ? (
                      <span className="ml-2 align-middle text-[10px] font-semibold uppercase tracking-wide text-primary">
                        Tu turno
                      </span>
                    ) : t.preferential ? (
                      <span className="ml-2 align-middle text-[10px] font-semibold uppercase tracking-wide text-sky-700">
                        Prioridad
                      </span>
                    ) : null}
                  </span>
                  <QueueStatusPill s={t.status} transferTo={t.transfer_to} />
                </div>
                <p className="mt-1 text-sm font-medium leading-snug">{t.procedure?.name ?? "—"}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t.service_point?.name ?? "Sin puesto"}
                </p>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function QueueStatusPill({ s, transferTo }: { s: string; transferTo?: string | null }) {
  if (s === "waiting" && transferTo === "counter") {
    return (
      <span className="inline-flex shrink-0 rounded-full bg-warning/20 px-2 py-0.5 text-[10px] font-medium text-warning-foreground">
        A ventanilla
      </span>
    );
  }
  if (s === "waiting" && transferTo === "origin") {
    return (
      <span className="inline-flex shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary">
        Vuelve al origen
      </span>
    );
  }
  if (s === "waiting" && transferTo === "ruat") {
    return (
      <span className="inline-flex shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary">
        A RUAT / Jefe
      </span>
    );
  }
  if (s === "waiting" && transferTo === "cashier") {
    return (
      <span className="inline-flex shrink-0 rounded-full bg-warning/20 px-2 py-0.5 text-[10px] font-medium text-warning-foreground">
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
      className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${m.cls}`}
    >
      {m.label}
    </span>
  );
}
