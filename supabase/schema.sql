
create extension if not exists pgcrypto;

-- Fünf Administratorplätze
create table if not exists public.admin_slots (
  slot integer primary key check (slot between 1 and 5),
  email text unique,
  check (email is null or email = lower(email))
);

insert into public.admin_slots(slot, email)
values
  (1, 'sonnendrache@hotmail.com'),
  (2, null),
  (3, null),
  (4, null),
  (5, null)
on conflict (slot) do nothing;

-- Prüft die angemeldete E-Mail-Adresse
create or replace function public.is_myh_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.admin_slots
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- Spielerstammdaten
create table if not exists public.players (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.players(name) values
  ('Mitthrawnnouro'),
  ('Smokingbuddha'),
  ('Rotti'),
  ('Dönk'),
  ('Danarchy')
on conflict (name) do nothing;

-- Events
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  event_date date not null,
  team text,
  registration_ocr text,
  result_ocr text,
  created_at timestamptz not null default now()
);

-- Spieler je Event
create table if not exists public.event_players (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  player_id uuid not null references public.players(id),
  registration_status text not null
    check (registration_status in ('player','reserve')),
  outcome text not null
    check (outcome in ('played','subbed_in','bench','absent')),
  points bigint,
  unique(event_id, player_id)
);

alter table public.admin_slots enable row level security;
alter table public.players enable row level security;
alter table public.events enable row level security;
alter table public.event_players enable row level security;

-- Öffentliche Leserechte
create policy "Public can read players"
on public.players for select using (true);

create policy "Public can read events"
on public.events for select using (true);

create policy "Public can read event players"
on public.event_players for select using (true);

-- Nur Administratoren dürfen Spieler bearbeiten
create policy "Admins manage players"
on public.players for all
using (public.is_myh_admin())
with check (public.is_myh_admin());

-- Nur Administratoren dürfen Events bearbeiten
create policy "Admins manage events"
on public.events for all
using (public.is_myh_admin())
with check (public.is_myh_admin());

create policy "Admins manage event players"
on public.event_players for all
using (public.is_myh_admin())
with check (public.is_myh_admin());

-- Nur Administratoren dürfen Administratorplätze ändern
create policy "Admins manage slots"
on public.admin_slots for all
using (public.is_myh_admin())
with check (public.is_myh_admin());

grant usage on schema public to anon, authenticated;
grant select on public.players, public.events,
  public.event_players to anon, authenticated;
grant all on public.players, public.events,
  public.event_players to authenticated;
grant select, update on public.admin_slots to authenticated;
