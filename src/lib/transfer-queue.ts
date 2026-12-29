import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

export type TransferQueueTicket = {
  id: string;
  preferential?: boolean | null;
  created_at?: string | null;
  cashier_queued_at?: string | null;
  counter_queued_at?: string | null;
};

/** Cada destino guarda en su columna la hora de derivación; solo una puede tener valor. */
const QUEUED_AT_COLUMN = {
  cashier: "cashier_queued_at",
  counter: "counter_queued_at",
} as const;

/** Microsegundos desde epoch. Postgres recorta los ceros finales, así que no se compara como texto. */
function toMicros(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return 0;
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? "";
  return ms * 1000 + Number(fraction.padEnd(6, "0").slice(3, 6));
}

function arrivalMicros(t: TransferQueueTicket): number {
  return toMicros(t.cashier_queued_at ?? t.counter_queued_at ?? t.created_at);
}

/** Preferentes primero; luego por hora de llegada a la cola (derivación o emisión directa). */
export function compareQueueArrival(a: TransferQueueTicket, b: TransferQueueTicket): number {
  const ap = a.preferential ? 1 : 0;
  const bp = b.preferential ? 1 : 0;
  if (bp !== ap) return bp - ap;
  return arrivalMicros(a) - arrivalMicros(b);
}

export function isMissingQueuedAt(
  error: { message?: string } | null | undefined,
  column: (typeof QUEUED_AT_COLUMN)[keyof typeof QUEUED_AT_COLUMN],
): boolean {
  return !!error?.message?.includes(column);
}

/** Caja y ventanilla: derivados + directos en una sola cola, según la hora en que entraron. */
export async function pickNextTransferQueueTicket(
  supabase: SupabaseClient<Database>,
  destination: keyof typeof QUEUED_AT_COLUMN,
  today: string,
  procIds: string[],
): Promise<{ id: string } | null> {
  const column = QUEUED_AT_COLUMN[destination];
  const transferredQuery = (columns: string) =>
    supabase
      .from("tickets")
      .select(columns)
      .eq("status", "waiting")
      .eq("day", today)
      .eq("transfer_to", destination)
      .returns<TransferQueueTicket[]>();

  let transferred = await transferredQuery(`id, preferential, created_at, ${column}`);
  if (isMissingQueuedAt(transferred.error, column)) {
    transferred = await transferredQuery("id, preferential, created_at");
  }

  let direct: TransferQueueTicket[] = [];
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

  const [next] = [...(transferred.data ?? []), ...direct].sort(compareQueueArrival);
  return next ? { id: next.id } : null;
}
