-- Ventanilla: guarda la hora en que el turno fue derivado a ventanilla para ordenar la cola.
-- Los turnos directos (y los derivados antes de esta migración) usan created_at.
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS counter_queued_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.set_counter_queued_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.transfer_to = 'counter' THEN
    IF OLD.transfer_to IS DISTINCT FROM 'counter' THEN
      NEW.counter_queued_at := now();
    END IF;
  ELSE
    NEW.counter_queued_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_counter_queued_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tickets_set_counter_queued_at ON public.tickets;
CREATE TRIGGER tickets_set_counter_queued_at
  BEFORE UPDATE OF transfer_to ON public.tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.set_counter_queued_at();
