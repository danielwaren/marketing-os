-- Se corre una vez, al activar el chat de WhatsApp (ver docs/WHATSAPP.md).
-- Cada cinco minutos mira si hay algo que hacer, y solo entonces llama a la
-- función. El secreto sale del Vault, igual que en publish-scheduled.
select cron.schedule(
  'whatsapp-tick',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://zncvpjmhaiaaoxdsrhxa.supabase.co/functions/v1/whatsapp',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'ig_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  where public.whatsapp_has_work();
  $$
);
