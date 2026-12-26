-- Stage 2: Core schema for Warehouse Break Planner
-- Matches docs/SPEC.md. Designed to run on Supabase Postgres (London / eu-west-2)
-- or local Supabase CLI.

create extension if not exists pgcrypto;
create extension if not exists citext;

-- ---------------------------------------------------------------------------
-- 1. Chambers
-- ---------------------------------------------------------------------------
create table if not exists public.chambers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) > 0),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. Managers & permissions
-- ---------------------------------------------------------------------------
create table if not exists public.managers (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique,
  display_name text not null check (length(trim(display_name)) > 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.manager_permissions (
  id uuid primary key default gen_random_uuid(),
  manager_id uuid not null references public.managers(id) on delete cascade,
  permission text not null check (length(trim(permission)) > 0),
  chamber_id uuid not null references public.chambers(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint manager_permissions_unique unique (manager_id, permission, chamber_id)
);

create index if not exists idx_manager_permissions_lookup
  on public.manager_permissions (manager_id, chamber_id, permission);

-- ---------------------------------------------------------------------------
-- 3. Employees (fictional usernames in dev/test, e.g. TEST001)
-- ---------------------------------------------------------------------------
create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  username citext not null unique check (length(trim(username::text)) > 0),
  display_name text null,
  home_chamber_id uuid not null references public.chambers(id) on delete restrict,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_employees_home_chamber
  on public.employees (home_chamber_id);

-- ---------------------------------------------------------------------------
-- 4. Shifts (one Europe/London shift_date for the whole night)
-- ---------------------------------------------------------------------------
create table if not exists public.shifts (
  id uuid primary key default gen_random_uuid(),
  shift_date date not null unique,
  state text not null default 'draft' check (state in ('draft', 'live', 'closed')),
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 5. Shift members (shift_type is validated against shift settings in RPCs
--    so Stage 5 Administration can edit shift types without schema migrations)
-- ---------------------------------------------------------------------------
create table if not exists public.shift_members (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null references public.shifts(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete restrict,
  chamber_id uuid not null references public.chambers(id) on delete restrict,
  station text null,
  shift_type text not null check (length(trim(shift_type)) > 0),
  arrived_at timestamptz null,
  gone_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  constraint shift_members_unique unique (shift_id, employee_id)
);

create index if not exists idx_shift_members_shift_chamber
  on public.shift_members (shift_id, chamber_id);

create index if not exists idx_shift_members_employee
  on public.shift_members (employee_id);

-- ---------------------------------------------------------------------------
-- 6. Manager action log (events)
-- ---------------------------------------------------------------------------
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  shift_member_id uuid null references public.shift_members(id) on delete set null,
  manager_id uuid null references public.managers(id) on delete set null,
  type text not null check (length(trim(type)) > 0),
  old jsonb null,
  new jsonb null,
  reason text null,
  request_id text not null unique check (length(trim(request_id)) > 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_events_shift_member_created
  on public.events (shift_member_id, created_at desc);

create index if not exists idx_events_created_at
  on public.events (created_at desc);

-- ---------------------------------------------------------------------------
-- 7. Settings (global when chamber_id is null, or chamber override)
-- ---------------------------------------------------------------------------
create table if not exists public.settings (
  id uuid primary key default gen_random_uuid(),
  chamber_id uuid null references public.chambers(id) on delete cascade,
  key text not null check (length(trim(key)) > 0),
  value jsonb not null,
  created_at timestamptz not null default now()
);

create unique index if not exists idx_settings_global_key
  on public.settings (key)
  where chamber_id is null;

create unique index if not exists idx_settings_chamber_key
  on public.settings (chamber_id, key)
  where chamber_id is not null;

-- Enable Realtime on tables updated collaboratively by multiple devices
alter publication supabase_realtime add table public.shift_members;
alter publication supabase_realtime add table public.shifts;
