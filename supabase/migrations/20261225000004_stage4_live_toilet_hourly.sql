-- Stage 4: Live status, Toilet visits, Station updates (`new_station`),
-- Chamber transfer alerts, Infill overtime end_time, and Hourly headcounts.
-- Matches docs/SPEC.md. Safe to run after Stage 2 & 3 migrations.

-- ---------------------------------------------------------------------------
-- 1. Extend shift_members for Stage 4
-- ---------------------------------------------------------------------------
alter table public.shift_members
  add column if not exists new_station text null,
  add column if not exists snoozed_until timestamptz null,
  add column if not exists expected_end_at timestamptz null,
  add column if not exists transfer_alert_at timestamptz null,
  add column if not exists transfer_from_chamber_id uuid null references public.chambers(id) on delete set null;

-- ---------------------------------------------------------------------------
-- 2. Toilet visits (STRICT PRIVACY: no events log, deleted on shift close,
--    no per-person counts/reports/overtime alerts)
-- ---------------------------------------------------------------------------
create table if not exists public.toilet_visits (
  id uuid primary key default gen_random_uuid(),
  shift_member_id uuid not null references public.shift_members(id) on delete cascade,
  out_at timestamptz not null default now(),
  back_at timestamptz null,
  created_at timestamptz not null default now()
);

-- Enforce at most one open toilet visit per person
create unique index if not exists idx_toilet_visits_one_open
  on public.toilet_visits (shift_member_id)
  where back_at is null;

create index if not exists idx_toilet_visits_shift_member
  on public.toilet_visits (shift_member_id);

-- ---------------------------------------------------------------------------
-- 3. Hourly counts snapshot table (no per-person toilet data)
-- ---------------------------------------------------------------------------
create table if not exists public.hourly_counts (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null references public.shifts(id) on delete cascade,
  chamber_id uuid not null references public.chambers(id) on delete cascade,
  hour_at timestamptz not null,
  staff_group text not null check (staff_group in ('main', 'infill')),
  counts jsonb not null,
  confirmed_counts jsonb null,
  confirmed_by uuid null references public.managers(id) on delete set null,
  confirmed_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint hourly_counts_unique unique (shift_id, chamber_id, hour_at, staff_group)
);

create index if not exists idx_hourly_counts_shift_chamber
  on public.hourly_counts (shift_id, chamber_id, hour_at);

-- Realtime updates
alter publication supabase_realtime add table public.toilet_visits;
alter publication supabase_realtime add table public.hourly_counts;

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
alter table public.toilet_visits enable row level security;
alter table public.hourly_counts enable row level security;

create policy toilet_visits_select on public.toilet_visits
  for select to authenticated
  using (
    exists (
      select 1 from public.shift_members sm
      where sm.id = toilet_visits.shift_member_id
        and public.has_permission('view_shift', sm.chamber_id)
    )
  );

create policy toilet_visits_write on public.toilet_visits
  for all to authenticated
  using (
    exists (
      select 1 from public.shift_members sm
      where sm.id = toilet_visits.shift_member_id
        and public.has_permission('manage_shift', sm.chamber_id)
    )
  )
  with check (
    exists (
      select 1 from public.shift_members sm
      where sm.id = toilet_visits.shift_member_id
        and public.has_permission('manage_shift', sm.chamber_id)
    )
  );

create policy hourly_counts_select on public.hourly_counts
  for select to authenticated
  using (public.has_permission('view_shift', chamber_id));

create policy hourly_counts_write on public.hourly_counts
  for all to authenticated
  using (public.has_permission('manage_shift', chamber_id))
  with check (public.has_permission('manage_shift', chamber_id));

-- ---------------------------------------------------------------------------
-- Helper: close any open toilet visit for a shift_member (silent, no event log)
-- ---------------------------------------------------------------------------
create or replace function public.close_open_toilet_visit(p_shift_member_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.toilet_visits
  set back_at = now()
  where shift_member_id = p_shift_member_id
    and back_at is null;
$$;

-- ---------------------------------------------------------------------------
-- RPC: toggle_toilet_visit (NO events log write — strict privacy rule)
-- ---------------------------------------------------------------------------
create or replace function public.toggle_toilet_visit(
  p_shift_id uuid,
  p_chamber_id uuid,
  p_username text,
  p_action text default 'toggle' -- 'toggle' | 'out' | 'back'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text := upper(trim(coalesce(p_username, '')));
  v_sm public.shift_members;
  v_open public.toilet_visits;
begin
  if not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if v_username = '' then
    return jsonb_build_object('status', 'invalid', 'message', 'Username is required');
  end if;

  select sm.* into v_sm
  from public.shift_members sm
  join public.employees e on e.id = sm.employee_id
  where sm.shift_id = p_shift_id
    and sm.chamber_id = p_chamber_id
    and upper(e.username::text) = v_username
    and sm.gone_at is null
  limit 1;

  if not found then
    return jsonb_build_object('status', 'unknown', 'username', v_username, 'message', v_username || ' not on this shift');
  end if;

  select * into v_open
  from public.toilet_visits
  where shift_member_id = v_sm.id
    and back_at is null
  limit 1;

  if p_action = 'back' then
    if not found then
      return jsonb_build_object('status', 'duplicate', 'username', v_username, 'message', v_username || ' is not currently out');
    end if;
    update public.toilet_visits set back_at = now() where id = v_open.id;
    return jsonb_build_object('status', 'back', 'username', v_username, 'shift_member_id', v_sm.id);
  end if;

  if p_action = 'out' then
    if found then
      return jsonb_build_object('status', 'duplicate', 'username', v_username, 'message', v_username || ' is already out');
    end if;
    insert into public.toilet_visits (shift_member_id, out_at) values (v_sm.id, now());
    return jsonb_build_object('status', 'out', 'username', v_username, 'shift_member_id', v_sm.id);
  end if;

  -- toggle
  if found then
    update public.toilet_visits set back_at = now() where id = v_open.id;
    return jsonb_build_object('status', 'back', 'username', v_username, 'shift_member_id', v_sm.id);
  else
    insert into public.toilet_visits (shift_member_id, out_at) values (v_sm.id, now());
    return jsonb_build_object('status', 'out', 'username', v_username, 'shift_member_id', v_sm.id);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: live_action (one-tap actions: started, back, still_picking, still_out,
--                   gone_home, undo_last, set_overtime, clear_transfer_alert)
-- ---------------------------------------------------------------------------
create or replace function public.live_action(
  p_shift_member_id uuid,
  p_expected_version integer,
  p_action text,
  p_break_no integer default null,
  p_snooze_minutes integer default 15,
  p_new_end_at timestamptz default null,
  p_reason text default null,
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
  v_existing_event public.events;
  v_sm public.shift_members;
  v_asgn public.assignments;
  v_old_json jsonb;
  v_new_json jsonb;
begin
  select * into v_existing_event from public.events where request_id = v_req_id;
  if found then
    return jsonb_build_object('status', 'idempotent_replay');
  end if;

  select * into v_sm from public.shift_members where id = p_shift_member_id for update;
  if not found then
    raise exception 'Shift member not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not public.has_permission('manage_shift', v_sm.chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if v_sm.version <> p_expected_version then
    return jsonb_build_object(
      'status', 'conflict',
      'message', 'Updated on another device. Refreshing…',
      'current_version', v_sm.version
    );
  end if;

  if p_action = 'started' then
    if p_break_no is null then
      raise exception 'break_no required for started' using errcode = '22023';
    end if;
    select * into v_asgn from public.assignments
    where shift_member_id = v_sm.id and break_no = p_break_no for update;
    if not found then
      return jsonb_build_object('status', 'invalid', 'message', 'No break assigned yet');
    end if;
    v_old_json := to_jsonb(v_asgn);
    -- Starting a break closes any open toilet visit automatically (not logged to events)
    perform public.close_open_toilet_visit(v_sm.id);
    update public.assignments set started_at = now() where id = v_asgn.id returning * into v_asgn;
    update public.shift_members set snoozed_until = null, version = version + 1 where id = v_sm.id;
    v_new_json := to_jsonb(v_asgn);

  elsif p_action = 'back' then
    if p_break_no is null then
      raise exception 'break_no required for back' using errcode = '22023';
    end if;
    select * into v_asgn from public.assignments
    where shift_member_id = v_sm.id and break_no = p_break_no for update;
    if not found then
      return jsonb_build_object('status', 'invalid', 'message', 'No break assigned yet');
    end if;
    v_old_json := to_jsonb(v_asgn);
    update public.assignments set returned_at = now() where id = v_asgn.id returning * into v_asgn;
    update public.shift_members set snoozed_until = null, version = version + 1 where id = v_sm.id;
    v_new_json := to_jsonb(v_asgn);

  elsif p_action = 'still_picking' or p_action = 'still_out' then
    v_old_json := to_jsonb(v_sm);
    update public.shift_members
    set snoozed_until = now() + make_interval(mins => greatest(1, coalesce(p_snooze_minutes, 15))),
        version = version + 1
    where id = v_sm.id
    returning * into v_sm;
    v_new_json := to_jsonb(v_sm);

  elsif p_action = 'arrived' then
    v_old_json := to_jsonb(v_sm);
    update public.shift_members set arrived_at = now(), version = version + 1 where id = v_sm.id returning * into v_sm;
    v_new_json := to_jsonb(v_sm);

  elsif p_action = 'gone_home' then
    v_old_json := to_jsonb(v_sm);
    -- Going home closes any open toilet visit automatically (not logged to events)
    perform public.close_open_toilet_visit(v_sm.id);
    update public.shift_members set gone_at = now(), snoozed_until = null, version = version + 1 where id = v_sm.id returning * into v_sm;
    v_new_json := to_jsonb(v_sm);

  elsif p_action = 'set_overtime' then
    v_old_json := to_jsonb(v_sm);
    update public.shift_members set expected_end_at = p_new_end_at, version = version + 1 where id = v_sm.id returning * into v_sm;
    v_new_json := to_jsonb(v_sm);

  elsif p_action = 'clear_transfer_alert' then
    v_old_json := to_jsonb(v_sm);
    update public.shift_members set transfer_alert_at = null, version = version + 1 where id = v_sm.id returning * into v_sm;
    v_new_json := to_jsonb(v_sm);

  else
    raise exception 'Unknown live action: %', p_action using errcode = '22023';
  end if;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_sm.id,
    v_manager_id,
    'live_' || p_action,
    v_old_json,
    v_new_json,
    coalesce(nullif(trim(p_reason), ''), 'Live action: ' || p_action),
    v_req_id
  );

  return jsonb_build_object('status', 'ok', 'action', p_action);
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: bulk_live_action (Bulk Started / Bulk Back)
-- ---------------------------------------------------------------------------
create or replace function public.bulk_live_action(
  p_items jsonb,
  p_action text,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_idx integer := 0;
  v_base_req text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_ok integer := 0;
  v_conflicts integer := 0;
  v_res jsonb;
begin
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items must be a JSON array' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_idx := v_idx + 1;
    v_res := public.live_action(
      p_shift_member_id := (v_item ->> 'shift_member_id')::uuid,
      p_expected_version := (v_item ->> 'expected_version')::integer,
      p_action := p_action,
      p_break_no := (v_item ->> 'break_no')::integer,
      p_reason := 'Bulk ' || p_action,
      p_request_id := v_base_req || ':' || v_idx::text
    );
    if v_res ->> 'status' = 'ok' then
      v_ok := v_ok + 1;
    elsif v_res ->> 'status' = 'conflict' then
      v_conflicts := v_conflicts + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', v_ok, 'conflicts', v_conflicts);
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: move_chamber (keeps break assignments; sets receiving chamber alert)
-- ---------------------------------------------------------------------------
create or replace function public.move_chamber(
  p_shift_member_id uuid,
  p_expected_version integer,
  p_target_chamber_id uuid,
  p_reason text default null,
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
  v_existing_event public.events;
  v_sm public.shift_members;
  v_old_chamber uuid;
  v_asgn record;
  v_old_slot public.break_slots;
  v_new_slot public.break_slots;
begin
  select * into v_existing_event from public.events where request_id = v_req_id;
  if found then
    return jsonb_build_object('status', 'idempotent_replay');
  end if;

  select * into v_sm from public.shift_members where id = p_shift_member_id for update;
  if not found then
    raise exception 'Shift member not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not public.has_permission('manage_shift', v_sm.chamber_id) then
    raise exception 'Permission denied for source chamber' using errcode = '42501';
  end if;

  if v_sm.version <> p_expected_version then
    return jsonb_build_object('status', 'conflict', 'message', 'Updated on another device.');
  end if;

  if v_sm.chamber_id = p_target_chamber_id then
    return jsonb_build_object('status', 'noop', 'message', 'Already in that chamber.');
  end if;

  v_old_chamber := v_sm.chamber_id;

  -- Ensure target chamber has break slots so we can remap while keeping break positions
  perform public.ensure_break_slots(v_sm.shift_id, p_target_chamber_id, v_req_id || ':slots');

  for v_asgn in select * from public.assignments where shift_member_id = v_sm.id
  loop
    select * into v_old_slot from public.break_slots where id = v_asgn.slot_id;
    if found then
      select * into v_new_slot from public.break_slots
      where shift_id = v_sm.shift_id
        and chamber_id = p_target_chamber_id
        and break_no = v_old_slot.break_no
        and position = v_old_slot.position
      limit 1;
      if found then
        update public.assignments set slot_id = v_new_slot.id where id = v_asgn.id;
      end if;
    end if;
  end loop;

  update public.shift_members
  set
    chamber_id = p_target_chamber_id,
    transfer_from_chamber_id = v_old_chamber,
    transfer_alert_at = now(),
    version = version + 1
  where id = v_sm.id;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_sm.id,
    v_manager_id,
    'chamber_transfer',
    jsonb_build_object('chamber_id', v_old_chamber),
    jsonb_build_object('chamber_id', p_target_chamber_id),
    coalesce(nullif(trim(p_reason), ''), 'Chamber transfer'),
    v_req_id
  );

  return jsonb_build_object('status', 'moved', 'from_chamber_id', v_old_chamber, 'to_chamber_id', p_target_chamber_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: batch_update_new_stations (from Google Sheet / table paste diff)
-- ---------------------------------------------------------------------------
create or replace function public.batch_update_new_stations(
  p_shift_id uuid,
  p_chamber_id uuid,
  p_items jsonb, -- [{ username, new_station }]
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_item jsonb;
  v_username text;
  v_station text;
  v_sm public.shift_members;
  v_updated integer := 0;
begin
  if v_manager_id is null or not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_username := upper(trim(coalesce(v_item ->> 'username', '')));
    v_station := nullif(trim(coalesce(v_item ->> 'new_station', '')), '');
    if v_username = '' or v_station is null then
      continue;
    end if;

    select sm.* into v_sm
    from public.shift_members sm
    join public.employees e on e.id = sm.employee_id
    where sm.shift_id = p_shift_id
      and sm.chamber_id = p_chamber_id
      and upper(e.username::text) = v_username
      and sm.gone_at is null
    limit 1;

    if found then
      if v_sm.station is null then
        update public.shift_members set station = v_station, version = version + 1 where id = v_sm.id;
      else
        update public.shift_members set new_station = v_station, version = version + 1 where id = v_sm.id;
      end if;
      v_updated := v_updated + 1;
    end if;
  end loop;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'stations_batch_updated',
    null,
    jsonb_build_object('shift_id', p_shift_id, 'chamber_id', p_chamber_id, 'updated', v_updated),
    'Batch station paste update',
    coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text)
  )
  on conflict (request_id) do nothing;

  return jsonb_build_object('status', 'ok', 'updated', v_updated);
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: snapshot_hourly_counts (called server-side every hour or on demand)
--      Saves picking, on_break, toilet, total_present split into main & infill.
--      NO per-person toilet data stored.
-- ---------------------------------------------------------------------------
create or replace function public.snapshot_hourly_counts(
  p_shift_id uuid,
  p_hour_at timestamptz default date_trunc('hour', now())
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chamber record;
  v_group text;
  v_picking integer;
  v_on_break integer;
  v_toilet integer;
  v_present integer;
  v_written integer := 0;
begin
  for v_chamber in select id from public.chambers loop
    foreach v_group in array array['main', 'infill'] loop
      select
        count(*) filter (
          where sm.arrived_at is not null
            and sm.gone_at is null
            and not exists (
              select 1 from public.toilet_visits tv
              where tv.shift_member_id = sm.id and tv.back_at is null
            )
            and not exists (
              select 1 from public.assignments a
              where a.shift_member_id = sm.id and a.started_at is not null and a.returned_at is null
            )
        ),
        count(*) filter (
          where sm.arrived_at is not null
            and sm.gone_at is null
            and exists (
              select 1 from public.assignments a
              where a.shift_member_id = sm.id and a.started_at is not null and a.returned_at is null
            )
        ),
        count(*) filter (
          where sm.arrived_at is not null
            and sm.gone_at is null
            and exists (
              select 1 from public.toilet_visits tv
              where tv.shift_member_id = sm.id and tv.back_at is null
            )
        ),
        count(*) filter (where sm.arrived_at is not null and sm.gone_at is null)
      into v_picking, v_on_break, v_toilet, v_present
      from public.shift_members sm
      where sm.shift_id = p_shift_id
        and sm.chamber_id = v_chamber.id
        and ((v_group = 'infill' and lower(sm.shift_type) = 'infill')
          or (v_group = 'main' and lower(sm.shift_type) <> 'infill'));

      insert into public.hourly_counts (shift_id, chamber_id, hour_at, staff_group, counts)
      values (
        p_shift_id,
        v_chamber.id,
        p_hour_at,
        v_group,
        jsonb_build_object(
          'picking', v_picking,
          'on_break', v_on_break,
          'toilet', v_toilet,
          'total_present', v_present
        )
      )
      on conflict (shift_id, chamber_id, hour_at, staff_group)
      do update set counts = excluded.counts
      where hourly_counts.confirmed_at is null;

      v_written := v_written + 1;
    end loop;
  end loop;

  return v_written;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: confirm_hourly_count (manager confirms or corrects; keeps both values)
-- ---------------------------------------------------------------------------
create or replace function public.confirm_hourly_count(
  p_hourly_count_id uuid,
  p_confirmed_counts jsonb
)
returns public.hourly_counts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_row public.hourly_counts;
begin
  select * into v_row from public.hourly_counts where id = p_hourly_count_id for update;
  if not found then
    raise exception 'Hourly count row not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not public.has_permission('manage_shift', v_row.chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  update public.hourly_counts
  set
    confirmed_counts = p_confirmed_counts,
    confirmed_by = v_manager_id,
    confirmed_at = now()
  where id = p_hourly_count_id
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: close_shift_purge_toilet (ALWAYS deletes toilet visits on shift close)
-- ---------------------------------------------------------------------------
create or replace function public.close_shift(
  p_shift_id uuid,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_deleted integer := 0;
begin
  if v_manager_id is null or not public.has_any_chamber_permission('manage_shift') then
    raise exception 'Permission denied' using errcode = '42501';
  end if;

  delete from public.toilet_visits tv
  using public.shift_members sm
  where tv.shift_member_id = sm.id
    and sm.shift_id = p_shift_id;
  get diagnostics v_deleted = row_count;

  update public.shifts set state = 'closed' where id = p_shift_id;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'shift_closed',
    null,
    jsonb_build_object('shift_id', p_shift_id, 'toilet_visits_purged', v_deleted),
    'Shift closed (toilet visits permanently deleted)',
    coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text)
  )
  on conflict (request_id) do nothing;

  return jsonb_build_object('status', 'closed', 'toilet_visits_purged', v_deleted);
end;
$$;

-- Optional: if pg_cron is enabled on your Supabase project, schedule hourly snapshots:
-- select cron.schedule(
--   'warehouse-hourly-headcount',
--   '0 * * * *',
--   $$
--     select public.snapshot_hourly_counts(id, date_trunc('hour', now()))
--     from public.shifts
--     where state = 'live';
--   $$
-- );
