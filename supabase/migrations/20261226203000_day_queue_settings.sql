INSERT INTO public.settings (key, value)
VALUES (
  'day_queues',
  '{"operator": true, "host": true, "citizen": false}'::jsonb
)
ON CONFLICT (key) DO NOTHING;
