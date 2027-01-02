-- Station floor status master table & RPCs
-- Tracks every physical station in Chill and Ambient, its operational status
-- from the company Google Sheet (OK, Disabled, Gui Issue, Grid/Dash/Bot, etc.),
-- optional notes (e.g. MR, MK2, ticket info), and optional scanner_type (e.g. MK3).

create table if not exists public.stations (
  id uuid primary key default gen_random_uuid(),
  chamber_id uuid not null references public.chambers(id) on delete cascade,
  station_code text not null check (length(trim(station_code)) > 0),
  base_code text not null check (length(trim(base_code)) > 0),
  aisle text not null default '01' check (length(trim(aisle)) > 0),
  station_number integer not null default 0 check (station_number >= 0),
  side text null check (side in ('left', 'right')),
  is_platform boolean not null default false,
  status text not null default 'OK' check (length(trim(status)) > 0),
  note text null,
  scanner_type text null,
  updated_at timestamptz not null default now(),
  updated_by uuid null references public.managers(id) on delete set null,
  constraint stations_chamber_base_unique unique (chamber_id, base_code)
);

create index if not exists idx_stations_chamber_aisle_num
  on public.stations (chamber_id, aisle, station_number);

alter table public.stations enable row level security;

drop policy if exists stations_select on public.stations;
create policy stations_select on public.stations
  for select
  to authenticated
  using (
    public.has_permission('view_shift', chamber_id)
    or public.has_permission('manage_shift', chamber_id)
  );

-- ---------------------------------------------------------------------------
-- RPC: bulk_upsert_stations
--   Upserts station status rows pasted/imported from the company Google Sheet.
-- ---------------------------------------------------------------------------
create or replace function public.bulk_upsert_stations(
  p_chamber_id uuid,
  p_items jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_item jsonb;
  v_existing_event public.events;
  v_station_code text;
  v_base_code text;
  v_aisle text;
  v_station_number integer;
  v_side text;
  v_is_platform boolean;
  v_status text;
  v_note text;
  v_scanner_type text;
  v_upserted integer := 0;
  v_skipped integer := 0;
  v_existing_id uuid;
  v_inserted integer := 0;
  v_updated integer := 0;
begin
  if v_manager_id is null or not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items must be a JSON array' using errcode = '22023';
  end if;

  select * into v_existing_event
  from public.events
  where request_id = v_req_id;

  if found then
    return jsonb_build_object(
      'status', 'idempotent_replay',
      'event_id', v_existing_event.id,
      'upserted', 0
    );
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_station_code := nullif(trim(coalesce(v_item ->> 'station_code', '')), '');
    v_base_code := upper(nullif(trim(coalesce(v_item ->> 'base_code', '')), ''));
    if v_station_code is null or v_base_code is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_aisle := coalesce(nullif(trim(coalesce(v_item ->> 'aisle', '')), ''), '01');
    v_station_number := greatest(0, coalesce((v_item ->> 'station_number')::integer, 0));
    v_side := lower(nullif(trim(coalesce(v_item ->> 'side', '')), ''));
    if v_side not in ('left', 'right') then
      v_side := null;
    end if;
    v_is_platform := coalesce((v_item ->> 'is_platform')::boolean, false);
    v_status := coalesce(nullif(trim(coalesce(v_item ->> 'status', '')), ''), 'OK');
    v_note := nullif(trim(coalesce(v_item ->> 'note', '')), '');
    v_scanner_type := nullif(trim(coalesce(v_item ->> 'scanner_type', '')), '');

    select id into v_existing_id
    from public.stations
    where chamber_id = p_chamber_id
      and base_code = v_base_code;

    if found then
      update public.stations
      set
        station_code = v_station_code,
        aisle = v_aisle,
        station_number = v_station_number,
        side = v_side,
        is_platform = v_is_platform,
        status = v_status,
        note = v_note,
        scanner_type = coalesce(v_scanner_type, scanner_type),
        updated_at = now(),
        updated_by = v_manager_id
      where id = v_existing_id;
      v_updated := v_updated + 1;
    else
      insert into public.stations (
        chamber_id,
        station_code,
        base_code,
        aisle,
        station_number,
        side,
        is_platform,
        status,
        note,
        scanner_type,
        updated_at,
        updated_by
      )
      values (
        p_chamber_id,
        v_station_code,
        v_base_code,
        v_aisle,
        v_station_number,
        v_side,
        v_is_platform,
        v_status,
        v_note,
        v_scanner_type,
        now(),
        v_manager_id
      );
      v_inserted := v_inserted + 1;
    end if;

    v_upserted := v_upserted + 1;
  end loop;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'stations_status_synced',
    null,
    jsonb_build_object(
      'chamber_id', p_chamber_id,
      'upserted', v_upserted,
      'inserted', v_inserted,
      'updated', v_updated,
      'skipped', v_skipped
    ),
    'Synced station statuses from sheet',
    v_req_id
  );

  return jsonb_build_object(
    'status', 'ok',
    'upserted', v_upserted,
    'inserted', v_inserted,
    'updated', v_updated,
    'skipped', v_skipped
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: update_station_status
--   Quick mid-shift manual status/note update for a single station.
-- ---------------------------------------------------------------------------
create or replace function public.update_station_status(
  p_station_id uuid,
  p_status text,
  p_note text default null,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_status text := coalesce(nullif(trim(coalesce(p_status, '')), ''), 'OK');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_old public.stations;
  v_new public.stations;
  v_existing_event public.events;
begin
  select * into v_old from public.stations where id = p_station_id;
  if not found then
    raise exception 'Station not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not public.has_permission('manage_shift', v_old.chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  select * into v_existing_event
  from public.events
  where request_id = v_req_id;

  if found then
    return jsonb_build_object(
      'status', 'idempotent_replay',
      'event_id', v_existing_event.id,
      'station', to_jsonb(v_old)
    );
  end if;

  update public.stations
  set
    status = v_status,
    note = v_note,
    updated_at = now(),
    updated_by = v_manager_id
  where id = p_station_id
  returning * into v_new;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'station_status_updated',
    to_jsonb(v_old),
    to_jsonb(v_new),
    'Manual station status update',
    v_req_id
  );

  return jsonb_build_object(
    'status', 'ok',
    'station', to_jsonb(v_new)
  );
end;
$$;

-- Enable Realtime on stations table
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'stations'
  ) then
    alter publication supabase_realtime add table public.stations;
  end if;
end;
$$;

notify pgrst, 'reload schema';
