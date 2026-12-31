-- Chat de WhatsApp: a quién le escribe, qué historia se está armando y qué
-- mensajes ya se leyeron. Solo lo usa la función `whatsapp` (service role):
-- con RLS y sin políticas, la app no puede leer ni escribir nada aquí.
create table public.whatsapp_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  phone text not null unique check (phone ~ '^[0-9]{8,15}$'),
  owner_name text not null,
  enabled boolean not null default false,
  ask_at time not null default '12:00',
  story_at time not null default '12:30',
  paused_until date,
  price integer not null default 11000 check (price >= 0),
  service_hours text not null default '13:00 a 16:00',
  extras text default 'Incluye jugo y pan amasado recién horneado',
  timezone text not null default 'America/Punta_Arenas',
  last_asked_on date,
  last_inbound_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.whatsapp_messages (
  id text primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  body text not null,
  created_at timestamptz not null default now()
);

create index whatsapp_messages_recent
  on public.whatsapp_messages (workspace_id, created_at desc);

create table public.whatsapp_stories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('menu', 'photo')),
  starter text,
  main_course text,
  dessert text,
  price integer,
  photo_path text,
  publish_at timestamptz,
  status text not null default 'collecting' check (status in
    ('collecting', 'rendering', 'ready', 'scheduled', 'published', 'failed', 'cancelled')),
  render_token uuid,
  post_id uuid references public.posts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Una sola historia en preparación a la vez: así dos mensajes seguidos
-- completan la misma en vez de abrir dos.
create unique index whatsapp_stories_one_open
  on public.whatsapp_stories (workspace_id)
  where status in ('collecting', 'rendering', 'ready');

alter table public.whatsapp_settings enable row level security;
alter table public.whatsapp_messages enable row level security;
alter table public.whatsapp_stories enable row level security;

revoke all on public.whatsapp_settings, public.whatsapp_messages, public.whatsapp_stories
  from anon, authenticated;

-- ¿Toca preguntar el menú, o avisar cómo salió una historia?
create function public.whatsapp_has_work()
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1
    from public.whatsapp_settings s,
      lateral (select now() at time zone s.timezone as local) t
    where s.enabled
      and (s.paused_until is null or t.local::date >= s.paused_until)
      and s.last_asked_on is distinct from t.local::date
      and t.local::time >= s.ask_at
      and t.local < t.local::date + s.ask_at + interval '1 hour'
  ) or exists (
    select 1
    from public.whatsapp_stories w
    join public.posts p on p.id = w.post_id
    where w.status = 'scheduled'
      and p.status in ('published', 'failed')
  );
$$;

revoke all on function public.whatsapp_has_work() from public, anon, authenticated;
