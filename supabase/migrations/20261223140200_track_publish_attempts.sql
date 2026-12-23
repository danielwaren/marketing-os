-- posts.status admite además 'failed' (la columna no tiene restricción).
alter table public.posts
  add column if not exists publish_attempts integer not null default 0,
  add column if not exists publish_started_at timestamptz,
  add column if not exists publish_error text;

comment on column public.posts.publish_started_at is
  'Reserva del intento en curso. Si queda sin publish_error, el intento se cortó y no se sabe si Instagram publicó.';
