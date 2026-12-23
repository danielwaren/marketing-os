-- El cron de cada minuto deja una fila por ejecución (unos 4 MB al día) y
-- nadie la borra: en cinco meses superó el límite de 500 MB del plan gratis.
truncate table cron.job_run_details;

select cron.schedule(
  'clean-cron-history',
  '17 8 * * *',
  $$delete from cron.job_run_details where start_time < now() - interval '3 days'$$
);
