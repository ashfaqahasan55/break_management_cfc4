-- Database performance optimizations:
-- 1. Add missing query-driven and partial indexes for hot paths.
-- 2. Drop redundant/duplicate indexes to reduce write overhead.
-- 3. Wrap auth.uid() in (select auth.uid()) inside RLS helpers/policies
--    so Postgres caches the value once per statement (InitPlan).
-- 4. Remove upper(...) around citext `employees.username` comparisons so
--    Postgres uses the existing case-insensitive unique index instead of
--    sequentially scanning `employees`.

-- ---------------------------------------------------------------------------
-- 1. Add missing query-driven / partial indexes
-- ---------------------------------------------------------------------------
create index if not exists idx_hourly_counts_hour_at
  on public.hourly_counts (hour_at desc);

create index if not exists idx_events_member_type_created
  on public.events (shift_member_id, type, created_at desc)
  where shift_member_id is not null;

create index if not exists idx_shifts_open
  on public.shifts (shift_date)
  where state <> 'closed';

create index if not exists idx_assignments_open
  on public.assignments (shift_member_id)
  where started_at is not null and returned_at is null;

-- ---------------------------------------------------------------------------
-- 2. Drop redundant / duplicate indexes
-- ---------------------------------------------------------------------------
-- Covered by assignments_unique (shift_member_id, break_no)
drop index if exists public.idx_assignments_shift_member;

-- Exact duplicate of break_slots_unique (shift_id, chamber_id, break_no, position)
drop index if exists public.idx_break_slots_shift_chamber;

-- ---------------------------------------------------------------------------
-- 3. RLS helper functions & policy: use (select auth.uid()) InitPlan
-- ---------------------------------------------------------------------------
create or replace function public.current_manager_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select m.id
  from public.managers m
  where m.auth_user_id = (select auth.uid())
    and m.active = true
  limit 1;
$$;

create or replace function public.has_permission(p_permission text, p_chamber_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.managers m
    join public.manager_permissions mp on mp.manager_id = m.id
    where m.auth_user_id = (select auth.uid())
      and m.active = true
      and mp.chamber_id = p_chamber_id
      and mp.permission = p_permission
  );
$$;

create or replace function public.has_any_chamber_permission(p_permission text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.managers m
    join public.manager_permissions mp on mp.manager_id = m.id
    where m.auth_user_id = (select auth.uid())
      and m.active = true
      and mp.permission = p_permission
  );
$$;

drop policy if exists chambers_select on public.chambers;
create policy chambers_select on public.chambers
  for select to authenticated
  using (
    exists (
      select 1
      from public.manager_permissions mp
      join public.managers m on m.id = mp.manager_id
      where m.auth_user_id = (select auth.uid())
        and m.active = true
        and mp.chamber_id = chambers.id
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Fix citext index bypasses (compare employees.username directly)
-- ---------------------------------------------------------------------------

-- 4a. toggle_toilet_visit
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
    and e.username = v_username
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

-- 4b. batch_update_new_stations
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
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_item jsonb;
  v_username text;
  v_station text;
  v_sm public.shift_members;
  v_prev_station text;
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
      and e.username = v_username
      and sm.gone_at is null
    limit 1;

    if found then
      v_prev_station := coalesce(v_sm.new_station, v_sm.station);

      if v_sm.station is null then
        update public.shift_members set station = v_station, version = version + 1 where id = v_sm.id;
      else
        update public.shift_members set new_station = v_station, version = version + 1 where id = v_sm.id;
      end if;

      if coalesce(v_prev_station, '') <> v_station then
        insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
        values (
          v_sm.id,
          v_manager_id,
          'station_changed',
          jsonb_build_object('station', v_prev_station),
          jsonb_build_object('station', v_station),
          coalesce(v_prev_station, '—') || ' → ' || v_station,
          v_req_id || ':' || v_sm.id::text || ':' || v_updated::text
        )
        on conflict (request_id) do nothing;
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
    v_req_id
  )
  on conflict (request_id) do nothing;

  return jsonb_build_object('status', 'ok', 'updated', v_updated);
end;
$$;

-- 4c. toggle_my_toilet_visit
create or replace function public.toggle_my_toilet_visit(
  p_username text,
  p_action text default 'toggle', -- 'toggle' | 'out' | 'back'
  p_shift_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text := upper(trim(coalesce(p_username, '')));
  v_action text := lower(trim(coalesce(p_action, 'toggle')));
  v_shift_date date;
  v_london_now timestamp := timezone('Europe/London', now());
  v_employee public.employees;
  v_shift public.shifts;
  v_sm public.shift_members;
  v_open public.toilet_visits;
  v_now timestamptz := now();
begin
  if v_username = '' then
    return jsonb_build_object('status', 'invalid', 'message', 'Username is required.');
  end if;

  if v_action not in ('toggle', 'out', 'back') then
    return jsonb_build_object('status', 'invalid', 'message', 'Invalid action.');
  end if;

  if p_shift_date is not null then
    v_shift_date := p_shift_date;
  else
    -- Night shift DD rule: before 08:00 London time belongs to today's DD; >= 08:00 belongs to tomorrow's DD
    if extract(hour from v_london_now) >= 8 then
      v_shift_date := (v_london_now::date + 1);
    else
      v_shift_date := v_london_now::date;
    end if;
  end if;

  select * into v_employee
  from public.employees
  where username = v_username
  limit 1;

  if not found then
    return jsonb_build_object('status', 'unknown', 'message', 'Username not found.');
  end if;

  select * into v_shift
  from public.shifts
  where shift_date = v_shift_date
  order by created_at desc
  limit 1;

  if not found then
    return jsonb_build_object('status', 'no_shift', 'message', 'Tonight''s shift has not been set up yet.');
  end if;

  select * into v_sm
  from public.shift_members
  where shift_id = v_shift.id
    and employee_id = v_employee.id
  limit 1;

  if not found then
    return jsonb_build_object('status', 'not_on_shift', 'message', 'You are not listed on tonight''s shift yet.');
  end if;

  if v_sm.gone_at is not null then
    return jsonb_build_object('status', 'gone_home', 'message', 'You are marked as gone home for this shift.');
  end if;

  select * into v_open
  from public.toilet_visits
  where shift_member_id = v_sm.id
    and back_at is null
  limit 1;

  if v_action = 'back' then
    if not found then
      return jsonb_build_object(
        'status', 'duplicate',
        'username', v_employee.username,
        'toilet_out_at', null,
        'message', 'You are already marked back.'
      );
    end if;
    update public.toilet_visits set back_at = v_now where id = v_open.id;
    return jsonb_build_object(
      'status', 'back',
      'username', v_employee.username,
      'toilet_out_at', null,
      'back_at', v_now
    );
  end if;

  if v_action = 'out' then
    if found then
      return jsonb_build_object(
        'status', 'duplicate',
        'username', v_employee.username,
        'toilet_out_at', v_open.out_at,
        'message', 'You are already marked on a toilet break.'
      );
    end if;
    insert into public.toilet_visits (shift_member_id, out_at) values (v_sm.id, v_now);
    return jsonb_build_object(
      'status', 'out',
      'username', v_employee.username,
      'toilet_out_at', v_now
    );
  end if;

  -- toggle
  if found then
    update public.toilet_visits set back_at = v_now where id = v_open.id;
    return jsonb_build_object(
      'status', 'back',
      'username', v_employee.username,
      'toilet_out_at', null,
      'back_at', v_now
    );
  else
    insert into public.toilet_visits (shift_member_id, out_at) values (v_sm.id, v_now);
    return jsonb_build_object(
      'status', 'out',
      'username', v_employee.username,
      'toilet_out_at', v_now
    );
  end if;
end;
$$;

grant execute on function public.toggle_my_toilet_visit(text, text, date) to anon, authenticated;

-- 4d. get_my_break
create or replace function public.get_my_break(
  p_username text,
  p_shift_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text := upper(trim(coalesce(p_username, '')));
  v_shift_date date;
  v_london_now timestamp := timezone('Europe/London', now());
  v_employee public.employees;
  v_shift public.shifts;
  v_sm public.shift_members;
  v_chamber_name text;
  v_b1 record;
  v_b2 record;
  v_toilet_out_at timestamptz;
  v_self_break_enabled boolean := true;
begin
  if v_username = '' then
    return jsonb_build_object('found', false, 'reason', 'empty_username');
  end if;

  if p_shift_date is not null then
    v_shift_date := p_shift_date;
  else
    -- Night shift DD rule: matches getDefaultShiftDate() in src/lib/london-time.ts
    -- Before 08:00 London time belongs to today's DD; >= 08:00 belongs to tomorrow's DD
    if extract(hour from v_london_now) >= 8 then
      v_shift_date := (v_london_now::date + 1);
    else
      v_shift_date := v_london_now::date;
    end if;
  end if;

  select coalesce((s.value)::boolean, true)
  into v_self_break_enabled
  from public.settings s
  where s.chamber_id is null
    and s.key = 'self_break_checkin_enabled'
  limit 1;

  v_self_break_enabled := coalesce(v_self_break_enabled, true);

  select * into v_employee
  from public.employees
  where username = v_username
  limit 1;

  if not found then
    return jsonb_build_object('found', false, 'reason', 'not_found');
  end if;

  select * into v_shift
  from public.shifts
  where shift_date = v_shift_date
  order by created_at desc
  limit 1;

  if not found then
    return jsonb_build_object('found', false, 'reason', 'no_shift');
  end if;

  select * into v_sm
  from public.shift_members
  where shift_id = v_shift.id
    and employee_id = v_employee.id
  limit 1;

  if not found then
    return jsonb_build_object(
      'found', false,
      'reason', 'not_on_shift',
      'shift_date', v_shift.shift_date
    );
  end if;

  select name into v_chamber_name
  from public.chambers
  where id = v_sm.chamber_id;

  select
    bs.starts_at,
    a.minutes,
    a.started_at,
    a.returned_at
  into v_b1
  from public.assignments a
  join public.break_slots bs on bs.id = a.slot_id
  where a.shift_member_id = v_sm.id
    and a.break_no = 1
  limit 1;

  select
    bs.starts_at,
    a.minutes,
    a.started_at,
    a.returned_at
  into v_b2
  from public.assignments a
  join public.break_slots bs on bs.id = a.slot_id
  where a.shift_member_id = v_sm.id
    and a.break_no = 2
  limit 1;

  select tv.out_at
  into v_toilet_out_at
  from public.toilet_visits tv
  where tv.shift_member_id = v_sm.id
    and tv.back_at is null
  order by tv.out_at desc
  limit 1;

  return jsonb_build_object(
    'found', true,
    'username', v_employee.username,
    'shift_date', v_shift.shift_date,
    'chamber_name', v_chamber_name,
    'station', coalesce(v_sm.new_station, v_sm.station),
    'shift_type', v_sm.shift_type,
    'expected_end_at', v_sm.expected_end_at,
    'gone_at', v_sm.gone_at,
    'toilet_out_at', v_toilet_out_at,
    'self_break_checkin_enabled', v_self_break_enabled,
    'first_break', case when v_b1.starts_at is not null then jsonb_build_object(
      'starts_at', v_b1.starts_at,
      'minutes', v_b1.minutes,
      'started_at', v_b1.started_at,
      'returned_at', v_b1.returned_at
    ) else null end,
    'second_break', case when v_b2.starts_at is not null then jsonb_build_object(
      'starts_at', v_b2.starts_at,
      'minutes', v_b2.minutes,
      'started_at', v_b2.started_at,
      'returned_at', v_b2.returned_at
    ) else null end
  );
end;
$$;

grant execute on function public.get_my_break(text, date) to anon, authenticated;

-- 4e. toggle_my_break
create or replace function public.toggle_my_break(
  p_username text,
  p_break_no integer,
  p_action text, -- 'start' | 'back'
  p_shift_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text := upper(trim(coalesce(p_username, '')));
  v_action text := lower(trim(coalesce(p_action, '')));
  v_shift_date date;
  v_london_now timestamp := timezone('Europe/London', now());
  v_self_break_enabled boolean := true;
  v_employee public.employees;
  v_shift public.shifts;
  v_sm public.shift_members;
  v_asgn public.assignments;
  v_starts_at timestamptz;
  v_old_json jsonb;
  v_new_json jsonb;
  v_now timestamptz := now();
begin
  select coalesce((s.value)::boolean, true)
  into v_self_break_enabled
  from public.settings s
  where s.chamber_id is null
    and s.key = 'self_break_checkin_enabled'
  limit 1;

  if not coalesce(v_self_break_enabled, true) then
    return jsonb_build_object(
      'status', 'disabled',
      'message', 'Self-service break sign-in/out is currently disabled. Please see your manager.'
    );
  end if;

  if v_username = '' then
    return jsonb_build_object('status', 'invalid', 'message', 'Username is required.');
  end if;

  if p_break_no not in (1, 2) then
    return jsonb_build_object('status', 'invalid', 'message', 'Invalid break number.');
  end if;

  if v_action not in ('start', 'back') then
    return jsonb_build_object('status', 'invalid', 'message', 'Invalid action.');
  end if;

  if p_shift_date is not null then
    v_shift_date := p_shift_date;
  else
    -- Night shift DD rule: before 08:00 London time belongs to today's DD; >= 08:00 belongs to tomorrow's DD
    if extract(hour from v_london_now) >= 8 then
      v_shift_date := (v_london_now::date + 1);
    else
      v_shift_date := v_london_now::date;
    end if;
  end if;

  select * into v_employee
  from public.employees
  where username = v_username
  limit 1;

  if not found then
    return jsonb_build_object('status', 'unknown', 'message', 'Username not found.');
  end if;

  select * into v_shift
  from public.shifts
  where shift_date = v_shift_date
  order by created_at desc
  limit 1;

  if not found then
    return jsonb_build_object('status', 'no_shift', 'message', 'Tonight''s shift has not been set up yet.');
  end if;

  select * into v_sm
  from public.shift_members
  where shift_id = v_shift.id
    and employee_id = v_employee.id
  for update;

  if not found then
    return jsonb_build_object('status', 'not_on_shift', 'message', 'You are not listed on tonight''s shift yet.');
  end if;

  if v_sm.gone_at is not null then
    return jsonb_build_object('status', 'gone_home', 'message', 'You are marked as gone home for this shift.');
  end if;

  select a.*
  into v_asgn
  from public.assignments a
  where a.shift_member_id = v_sm.id
    and a.break_no = p_break_no
  for update;

  if not found then
    return jsonb_build_object('status', 'no_break', 'message', 'No break assigned for this slot yet.');
  end if;

  select bs.starts_at
  into v_starts_at
  from public.break_slots bs
  where bs.id = v_asgn.slot_id;

  if v_action = 'start' then
    if v_asgn.returned_at is not null then
      return jsonb_build_object(
        'status', 'duplicate',
        'break_no', p_break_no,
        'started_at', v_asgn.started_at,
        'returned_at', v_asgn.returned_at,
        'message', 'This break is already completed.'
      );
    end if;

    if v_asgn.started_at is not null then
      return jsonb_build_object(
        'status', 'duplicate',
        'break_no', p_break_no,
        'started_at', v_asgn.started_at,
        'returned_at', null,
        'message', 'You are already signed out on this break.'
      );
    end if;

    if v_now < (v_starts_at - interval '5 minutes') then
      return jsonb_build_object(
        'status', 'too_early',
        'break_no', p_break_no,
        'starts_at', v_starts_at,
        'message', 'Break sign-out opens 5 minutes before your scheduled break time.'
      );
    end if;

    v_old_json := to_jsonb(v_asgn);
    perform public.close_open_toilet_visit(v_sm.id);
    update public.assignments
      set started_at = v_now
      where id = v_asgn.id
      returning * into v_asgn;
    update public.shift_members
      set snoozed_until = null, version = version + 1
      where id = v_sm.id;
    v_new_json := to_jsonb(v_asgn);

    insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
    values (
      v_sm.id,
      null,
      'live_started',
      v_old_json,
      v_new_json,
      'Staff self scan-out (/my-break)',
      'self-break-start:' || v_asgn.id::text || ':' || extract(epoch from v_now)::text
    );

    return jsonb_build_object(
      'status', 'started',
      'username', v_employee.username,
      'break_no', p_break_no,
      'started_at', v_now,
      'returned_at', null
    );
  end if;

  -- v_action = 'back'
  if v_asgn.started_at is null then
    return jsonb_build_object(
      'status', 'not_started',
      'break_no', p_break_no,
      'message', 'This break has not been started yet.'
    );
  end if;

  if v_asgn.returned_at is not null then
    return jsonb_build_object(
      'status', 'duplicate',
      'break_no', p_break_no,
      'started_at', v_asgn.started_at,
      'returned_at', v_asgn.returned_at,
      'message', 'You are already signed back in from this break.'
    );
  end if;

  v_old_json := to_jsonb(v_asgn);
  update public.assignments
    set returned_at = v_now
    where id = v_asgn.id
    returning * into v_asgn;
  update public.shift_members
    set snoozed_until = null, version = version + 1
    where id = v_sm.id;
  v_new_json := to_jsonb(v_asgn);

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_sm.id,
    null,
    'live_back',
    v_old_json,
    v_new_json,
    'Staff self scan-in (/my-break)',
    'self-break-back:' || v_asgn.id::text || ':' || extract(epoch from v_now)::text
  );

  return jsonb_build_object(
    'status', 'back',
    'username', v_employee.username,
    'break_no', p_break_no,
    'started_at', v_asgn.started_at,
    'returned_at', v_now
  );
end;
$$;

grant execute on function public.toggle_my_break(text, integer, text, date) to anon, authenticated;

-- 4f. find_shift_member_other_chamber
create or replace function public.find_shift_member_other_chamber(
  p_shift_id uuid,
  p_chamber_id uuid,
  p_username text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text := upper(trim(coalesce(p_username, '')));
  v_sm public.shift_members;
  v_emp public.employees;
  v_chamber_name text;
  v_b1 jsonb;
  v_b2 jsonb;
begin
  if not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if v_username = '' then
    return jsonb_build_object('found', false);
  end if;

  select sm.* into v_sm
  from public.shift_members sm
  join public.employees e on e.id = sm.employee_id
  where sm.shift_id = p_shift_id
    and sm.chamber_id <> p_chamber_id
    and e.username = v_username
  limit 1;

  if not found then
    return jsonb_build_object('found', false);
  end if;

  select * into v_emp from public.employees where id = v_sm.employee_id;
  select name into v_chamber_name from public.chambers where id = v_sm.chamber_id;

  select jsonb_build_object(
    'id', a.id,
    'break_no', a.break_no,
    'starts_at', bs.starts_at,
    'minutes', a.minutes,
    'started_at', a.started_at,
    'returned_at', a.returned_at
  )
  into v_b1
  from public.assignments a
  join public.break_slots bs on bs.id = a.slot_id
  where a.shift_member_id = v_sm.id
    and a.break_no = 1
  limit 1;

  select jsonb_build_object(
    'id', a.id,
    'break_no', a.break_no,
    'starts_at', bs.starts_at,
    'minutes', a.minutes,
    'started_at', a.started_at,
    'returned_at', a.returned_at
  )
  into v_b2
  from public.assignments a
  join public.break_slots bs on bs.id = a.slot_id
  where a.shift_member_id = v_sm.id
    and a.break_no = 2
  limit 1;

  return jsonb_build_object(
    'found', true,
    'shift_member_id', v_sm.id,
    'version', v_sm.version,
    'username', v_emp.username,
    'display_name', v_emp.display_name,
    'chamber_id', v_sm.chamber_id,
    'chamber_name', coalesce(v_chamber_name, 'Other chamber'),
    'shift_type', v_sm.shift_type,
    'station', v_sm.station,
    'new_station', v_sm.new_station,
    'arrived_at', v_sm.arrived_at,
    'gone_at', v_sm.gone_at,
    'moved_to_area', v_sm.moved_to_area,
    'first_break', v_b1,
    'second_break', v_b2
  );
end;
$$;

grant execute on function public.find_shift_member_other_chamber(uuid, uuid, text) to authenticated;

notify pgrst, 'reload schema';
