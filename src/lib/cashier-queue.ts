import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

export type CashierQueueTicket = {
  id: string;
  preferential?: boolean | null;
  created_at?: string | null;
  cashier_queued_at?: string | null;
};

/** Microsegundos desde epoch. Postgres recorta los ceros finales, así que no se compara como texto. */
function toMicros(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return 0;
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? "";
  return ms * 1000 + Number(fraction.padEnd(6, "0").slice(3, 6));
}

/** Preferentes primero; luego por hora de llegada a caja (derivación o emisión directa). */
export function compareQueueArrival(a: CashierQueueTicket, b: CashierQueueTicket): number {
  const ap = a.preferential ? 1 : 0;
  const bp = b.preferential ? 1 : 0;
  if (bp !== ap) return bp - ap;
  return (
    toMicros(a.cashier_queued_at ?? a.created_at) - toMicros(b.cashier_queued_at ?? b.created_at)
  );
}

export function isMissingCashierQueuedAt(error: { message?: string } | null | undefined): boolean {
  return !!error?.message?.includes("cashier_queued_at");
}

/** Caja: derivados + directos en una sola cola, según la hora en que entraron a caja. */
export async function pickNextCashierTicket(
  supabase: SupabaseClient<Database>,
  today: string,
  procIds: string[],
): Promise<{ id: string } | null> {
  const transferredQuery = (columns: string) =>
    supabase
      .from("tickets")
      .select(columns)
      .eq("status", "waiting")
      .eq("day", today)
      .eq("transfer_to", "cashier")
      .returns<CashierQueueTicket[]>();

  let transferred = await transferredQuery("id, preferential, created_at, cashier_queued_at");
  if (isMissingCashierQueuedAt(transferred.error)) {
    transferred = await transferredQuery("id, preferential, created_at");
  }

  let direct: CashierQueueTicket[] = [];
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
