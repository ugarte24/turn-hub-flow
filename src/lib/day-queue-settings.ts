import { useEffect, useId } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type DayQueueSettings = {
  operator: boolean;
  host: boolean;
  citizen: boolean;
};

/** Operador y mostrador quedan visibles hasta que el admin las apague. El celular arranca apagado. */
export const DEFAULT_DAY_QUEUE_SETTINGS: DayQueueSettings = {
  operator: true,
  host: true,
  citizen: false,
};

export function parseDayQueueSettings(value: unknown): DayQueueSettings {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    operator: row.operator !== false,
    host: row.host !== false,
    citizen: row.citizen === true,
  };
}

export async function fetchDayQueueSettings(): Promise<DayQueueSettings> {
  const { data } = await supabase
    .from("settings")
    .select("value")
    .eq("key", "day_queues")
    .maybeSingle();
  return parseDayQueueSettings(data?.value);
}

export function useDayQueueSettingsQuery() {
  const qc = useQueryClient();
  const channelId = useId();
  const query = useQuery({
    queryKey: ["day_queue_settings"],
    queryFn: fetchDayQueueSettings,
    staleTime: 30_000,
  });

  useEffect(() => {
    const channel = supabase
      .channel(`day-queue-settings-${channelId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "settings" }, () => {
        void qc.invalidateQueries({ queryKey: ["day_queue_settings"] });
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [qc, channelId]);

  return {
    settings: query.data ?? DEFAULT_DAY_QUEUE_SETTINGS,
    ready: query.isFetched,
  };
}

export function useDayQueueSettings(): DayQueueSettings {
  return useDayQueueSettingsQuery().settings;
}
