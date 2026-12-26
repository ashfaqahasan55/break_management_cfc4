-- Stage 3: Planner tables, chamber-scoped RLS, and transactional RPCs
-- Matches docs/SPEC.md. Safe to run after Stage 2 migrations.

-- ---------------------------------------------------------------------------
-- 1. Preferences (per employee, optional preferred first/second position 1-5)
-- ---------------------------------------------------------------------------
create table if not exists public.preferences (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null unique references public.employees(id) on delete cascade,
  first_position integer null check (first_position between 1 and 5),
  second_position integer null check (second_position between 1 and 5),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. Fixed requirements (NO medical reason stored; own permission)
-- ---------------------------------------------------------------------------
create table if not exists public.requirements (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  position integer not null check (position between 1 and 5),
  approved_by uuid null references public.managers(id) on delete set null,
  expires_on date null,
  created_at timestamptz not null default now()
);

create index if not exists idx_requirements_employee
  on public.requirements (employee_id);

-- ---------------------------------------------------------------------------
-- 3. Friend groups & members (shift_id null = permanent)
-- ---------------------------------------------------------------------------
create table if not exists public.friend_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  shift_id uuid null references public.shifts(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.friend_group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.friend_groups(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint friend_group_members_unique unique (group_id, employee_id)
);

create index if not exists idx_friend_group_members_employee
  on public.friend_group_members (employee_id);

-- ---------------------------------------------------------------------------
-- 4. Break slots (break_no 1-2, position 1-5, Europe/London timestamps)
-- ---------------------------------------------------------------------------
create table if not exists public.break_slots (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null references public.shifts(id) on delete cascade,
  chamber_id uuid not null references public.chambers(id) on delete cascade,
  break_no integer not null check (break_no between 1 and 2),
  position integer not null check (position between 1 and 5),
  starts_at timestamptz not null,
  minutes integer not null check (minutes between 5 and 120),
  created_at timestamptz not null default now(),
  constraint break_slots_unique unique (shift_id, chamber_id, break_no, position)
);

create index if not exists idx_break_slots_shift_chamber
  on public.break_slots (shift_id, chamber_id, break_no, position);

-- ---------------------------------------------------------------------------
-- 5. Assignments (unique per shift_member and break_no)
-- ---------------------------------------------------------------------------
create table if not exists public.assignments (
  id uuid primary key default gen_random_uuid(),
  shift_member_id uuid not null references public.shift_members(id) on delete cascade,
  break_no integer not null check (break_no between 1 and 2),
  slot_id uuid not null references public.break_slots(id) on delete restrict,
  minutes integer not null check (minutes between 5 and 120),
  source text not null check (source in ('auto', 'fixed', 'manual')),
  reason text null,
  started_at timestamptz null,
  returned_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint assignments_unique unique (shift_member_id, break_no)
);

create index if not exists idx_assignments_slot
  on public.assignments (slot_id);

create index if not exists idx_assignments_shift_member
  on public.assignments (shift_member_id);

-- Realtime sync for collaborative planning across devices
alter publication supabase_realtime add table public.break_slots;
alter publication supabase_realtime add table public.assignments;

-- ---------------------------------------------------------------------------
-- Row-Level Security on all new tables
-- ---------------------------------------------------------------------------
alter table public.preferences enable row level security;
alter table public.requirements enable row level security;
alter table public.friend_groups enable row level security;
alter table public.friend_group_members enable row level security;
alter table public.break_slots enable row level security;
alter table public.assignments enable row level security;

-- Preferences: scoped by employee's home chamber
create policy preferences_select on public.preferences
  for select to authenticated
  using (
    exists (
      select 1 from public.employees e
      where e.id = preferences.employee_id
        and public.has_permission('view_shift', e.home_chamber_id)
    )
  );

create policy preferences_write on public.preferences
  for all to authenticated
  using (
    exists (
      select 1 from public.employees e
      where e.id = preferences.employee_id
        and public.has_permission('manage_shift', e.home_chamber_id)
    )
  )
  with check (
    exists (
      select 1 from public.employees e
      where e.id = preferences.employee_id
        and public.has_permission('manage_shift', e.home_chamber_id)
    )
  );

-- Requirements: readable with view_shift, writable ONLY with manage_requirements
create policy requirements_select on public.requirements
  for select to authenticated
  using (
    exists (
      select 1 from public.employees e
      where e.id = requirements.employee_id
        and public.has_permission('view_shift', e.home_chamber_id)
    )
  );

create policy requirements_write on public.requirements
  for all to authenticated
  using (
    exists (
      select 1 from public.employees e
      where e.id = requirements.employee_id
        and public.has_permission('manage_requirements', e.home_chamber_id)
    )
  )
  with check (
    exists (
      select 1 from public.employees e
      where e.id = requirements.employee_id
        and public.has_permission('manage_requirements', e.home_chamber_id)
    )
  );

-- Friend groups & members
create policy friend_groups_select on public.friend_groups
  for select to authenticated
  using (public.has_any_chamber_permission('view_shift'));

create policy friend_groups_write on public.friend_groups
  for all to authenticated
  using (public.has_any_chamber_permission('manage_shift'))
  with check (public.has_any_chamber_permission('manage_shift'));

create policy friend_group_members_select on public.friend_group_members
  for select to authenticated
  using (public.has_any_chamber_permission('view_shift'));

create policy friend_group_members_write on public.friend_group_members
  for all to authenticated
  using (public.has_any_chamber_permission('manage_shift'))
  with check (public.has_any_chamber_permission('manage_shift'));

-- Break slots: scoped by chamber permission
create policy break_slots_select on public.break_slots
  for select to authenticated
  using (public.has_permission('view_shift', chamber_id));

create policy break_slots_write on public.break_slots
  for all to authenticated
  using (public.has_permission('manage_shift', chamber_id))
  with check (public.has_permission('manage_shift', chamber_id));

-- Assignments: scoped by shift_member's chamber permission
create policy assignments_select on public.assignments
  for select to authenticated
  using (
    exists (
      select 1 from public.shift_members sm
      where sm.id = assignments.shift_member_id
        and public.has_permission('view_shift', sm.chamber_id)
    )
  );

create policy assignments_write on public.assignments
  for all to authenticated
  using (
    exists (
      select 1 from public.shift_members sm
      where sm.id = assignments.shift_member_id
        and public.has_permission('manage_shift', sm.chamber_id)
    )
  )
  with check (
    exists (
      select 1 from public.shift_members sm
      where sm.id = assignments.shift_member_id
        and public.has_permission('manage_shift', sm.chamber_id)
    )
  );

-- ---------------------------------------------------------------------------
-- Helper: convert HH:MM on a local Europe/London date to timestamptz
-- ---------------------------------------------------------------------------
create or replace function public.london_local_to_timestamptz(
  p_local_date date,
  p_hhmm text
)
returns timestamptz
language sql
immutable
as $$
  select ((p_local_date::text || ' ' || p_hhmm || ':00')::timestamp at time zone 'Europe/London');
$$;

-- ---------------------------------------------------------------------------
-- RPC: ensure_break_slots (creates the 10 slots using DD-1 for 1st, DD for 2nd)
-- ---------------------------------------------------------------------------
create or replace function public.ensure_break_slots(
  p_shift_id uuid,
  p_chamber_id uuid,
  p_request_id text default null
)
returns setof public.break_slots
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift public.shifts;
  v_first_slots jsonb;
  v_second_slots jsonb;
  v_start_date date;
  v_i integer;
  v_time text;
  v_default_minutes integer := 40;
begin
  if not public.has_permission('view_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  select * into v_shift from public.shifts where id = p_shift_id;
  if not found then
    raise exception 'Shift not found' using errcode = 'P0002';
  end if;

  -- Delivery Date (DD): night shift starts evening of DD - 1, ends morning of DD
  v_start_date := v_shift.shift_date - 1;

  v_first_slots := coalesce(
    v_shift.settings -> 'first_break_slots',
    '["21:00","21:40","22:20","23:00","23:40"]'::jsonb
  );
  v_second_slots := coalesce(
    v_shift.settings -> 'second_break_slots',
    '["01:00","01:40","02:20","03:00","03:40"]'::jsonb
  );

  for v_i in 1..5 loop
    v_time := coalesce(v_first_slots ->> (v_i - 1), '21:00');
    insert into public.break_slots (shift_id, chamber_id, break_no, position, starts_at, minutes)
    values (
      p_shift_id,
      p_chamber_id,
      1,
      v_i,
      public.london_local_to_timestamptz(v_start_date, v_time),
      v_default_minutes
    )
    on conflict (shift_id, chamber_id, break_no, position) do nothing;
  end loop;

  for v_i in 1..5 loop
    v_time := coalesce(v_second_slots ->> (v_i - 1), '01:00');
    insert into public.break_slots (shift_id, chamber_id, break_no, position, starts_at, minutes)
    values (
      p_shift_id,
      p_chamber_id,
      2,
      v_i,
      public.london_local_to_timestamptz(v_shift.shift_date, v_time),
      v_default_minutes
    )
    on conflict (shift_id, chamber_id, break_no, position) do nothing;
  end loop;

  return query
  select *
  from public.break_slots
  where shift_id = p_shift_id
    and chamber_id = p_chamber_id
  order by break_no, position;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: update_break_slot_time (e.g. DST clock-change nights)
-- ---------------------------------------------------------------------------
create or replace function public.update_break_slot_time(
  p_slot_id uuid,
  p_hhmm text,
  p_minutes integer default null,
  p_reason text default null,
  p_request_id text default null
)
returns public.break_slots
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_slot public.break_slots;
  v_shift public.shifts;
  v_target_date date;
  v_new_starts_at timestamptz;
  v_old_json jsonb;
begin
  select * into v_slot from public.break_slots where id = p_slot_id for update;
  if not found then
    raise exception 'Break slot not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not public.has_permission('manage_shift', v_slot.chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if p_hhmm !~ '^\d{2}:\d{2}$' then
    raise exception 'Invalid time format (expected HH:MM)' using errcode = '22023';
  end if;

  select * into v_shift from public.shifts where id = v_slot.shift_id;
  v_target_date := case when v_slot.break_no = 1 then v_shift.shift_date - 1 else v_shift.shift_date end;
  v_new_starts_at := public.london_local_to_timestamptz(v_target_date, p_hhmm);
  v_old_json := to_jsonb(v_slot);

  update public.break_slots
  set
    starts_at = v_new_starts_at,
    minutes = coalesce(p_minutes, minutes)
  where id = p_slot_id
  returning * into v_slot;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'break_slot_updated',
    v_old_json,
    to_jsonb(v_slot),
    coalesce(nullif(trim(p_reason), ''), 'Updated slot time'),
    v_req_id
  )
  on conflict (request_id) do nothing;

  return v_slot;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: apply_allocations (atomic batch save for auto-allocate plan)
-- p_items: [{ shift_member_id, break_no, slot_id, minutes, source, reason }]
-- ---------------------------------------------------------------------------
create or replace function public.apply_allocations(
  p_shift_id uuid,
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
  v_base_req text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_existing_event public.events;
  v_item jsonb;
  v_idx integer := 0;
  v_saved integer := 0;
  v_sm public.shift_members;
  v_slot public.break_slots;
begin
  if v_manager_id is null or not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  select * into v_existing_event from public.events where request_id = v_base_req;
  if found then
    return jsonb_build_object('status', 'idempotent_replay', 'saved', 0);
  end if;

  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items must be a JSON array' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_idx := v_idx + 1;

    select * into v_sm
    from public.shift_members
    where id = (v_item ->> 'shift_member_id')::uuid
      and shift_id = p_shift_id
      and chamber_id = p_chamber_id
    for update;

    if not found then
      raise exception 'Shift member not found in chamber' using errcode = 'P0002';
    end if;

    select * into v_slot
    from public.break_slots
    where id = (v_item ->> 'slot_id')::uuid
      and shift_id = p_shift_id
      and chamber_id = p_chamber_id;

    if not found then
      raise exception 'Break slot not found in chamber' using errcode = 'P0002';
    end if;

    insert into public.assignments (
      shift_member_id,
      break_no,
      slot_id,
      minutes,
      source,
      reason
    )
    values (
      v_sm.id,
      (v_item ->> 'break_no')::integer,
      v_slot.id,
      coalesce((v_item ->> 'minutes')::integer, v_slot.minutes),
      coalesce(v_item ->> 'source', 'auto'),
      v_item ->> 'reason'
    )
    on conflict (shift_member_id, break_no)
    do update set
      slot_id = excluded.slot_id,
      minutes = excluded.minutes,
      source = excluded.source,
      reason = excluded.reason;

    update public.shift_members
    set version = version + 1
    where id = v_sm.id;

    v_saved := v_saved + 1;
  end loop;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'allocations_applied',
    null,
    jsonb_build_object('shift_id', p_shift_id, 'chamber_id', p_chamber_id, 'saved_count', v_saved),
    'Applied break allocation plan',
    v_base_req
  );

  return jsonb_build_object('status', 'applied', 'saved', v_saved);
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: override_assignment (manual override or 10PM starter pick)
-- ---------------------------------------------------------------------------
create or replace function public.override_assignment(
  p_shift_member_id uuid,
  p_expected_version integer,
  p_break_no integer,
  p_slot_id uuid,
  p_minutes integer default null,
  p_source text default 'manual',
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
  v_slot public.break_slots;
  v_old_assignment public.assignments;
  v_new_assignment public.assignments;
begin
  select * into v_existing_event from public.events where request_id = v_req_id;
  if found then
    return jsonb_build_object('status', 'idempotent_replay', 'assignment', v_existing_event.new);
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
      'message', 'Updated on another device. Refresh and try again.',
      'current_version', v_sm.version
    );
  end if;

  select * into v_slot from public.break_slots where id = p_slot_id;
  if not found then
    raise exception 'Break slot not found' using errcode = 'P0002';
  end if;

  select * into v_old_assignment
  from public.assignments
  where shift_member_id = p_shift_member_id
    and break_no = p_break_no;

  insert into public.assignments (shift_member_id, break_no, slot_id, minutes, source, reason)
  values (
    p_shift_member_id,
    p_break_no,
    p_slot_id,
    coalesce(p_minutes, v_slot.minutes),
    p_source,
    coalesce(nullif(trim(p_reason), ''), 'Manual override')
  )
  on conflict (shift_member_id, break_no)
  do update set
    slot_id = excluded.slot_id,
    minutes = excluded.minutes,
    source = excluded.source,
    reason = excluded.reason
  returning * into v_new_assignment;

  update public.shift_members
  set version = version + 1
  where id = p_shift_member_id;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    p_shift_member_id,
    v_manager_id,
    'assignment_overridden',
    case when v_old_assignment.id is not null then to_jsonb(v_old_assignment) else null end,
    to_jsonb(v_new_assignment),
    coalesce(nullif(trim(p_reason), ''), 'Manual override'),
    v_req_id
  );

  return jsonb_build_object('status', 'updated', 'assignment', to_jsonb(v_new_assignment));
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: swap_assignments (swap 2 or more people in ONE transaction)
-- p_swaps: [{ shift_member_id, expected_version, break_no, slot_id, minutes }]
-- ---------------------------------------------------------------------------
create or replace function public.swap_assignments(
  p_swaps jsonb,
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
  v_item jsonb;
  v_sm public.shift_members;
  v_old_row public.assignments;
  v_new_row public.assignments;
  v_before jsonb := '[]'::jsonb;
  v_after jsonb := '[]'::jsonb;
  v_checked_members uuid[] := array[]::uuid[];
  v_member_id uuid;
begin
  select * into v_existing_event from public.events where request_id = v_req_id;
  if found then
    return jsonb_build_object('status', 'idempotent_replay');
  end if;

  if jsonb_typeof(p_swaps) <> 'array' or jsonb_array_length(p_swaps) < 2 then
    raise exception 'At least two assignment changes are required for a swap' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_swaps)
  loop
    v_member_id := (v_item ->> 'shift_member_id')::uuid;

    select * into v_sm from public.shift_members where id = v_member_id for update;
    if not found then
      raise exception 'Shift member not found' using errcode = 'P0002';
    end if;

    if v_manager_id is null or not public.has_permission('manage_shift', v_sm.chamber_id) then
      raise exception 'Permission denied for this chamber' using errcode = '42501';
    end if;

    -- Check expected version once per distinct member inside the swap
    if not (v_member_id = any(v_checked_members)) then
      if v_sm.version <> (v_item ->> 'expected_version')::integer then
        return jsonb_build_object(
          'status', 'conflict',
          'message', 'One of the selected people was updated on another device. Refresh and retry.'
        );
      end if;
      v_checked_members := array_append(v_checked_members, v_member_id);
    end if;

    select * into v_old_row
    from public.assignments
    where shift_member_id = v_member_id
      and break_no = (v_item ->> 'break_no')::integer;

    if found then
      v_before := v_before || jsonb_build_array(to_jsonb(v_old_row));
    end if;

    insert into public.assignments (shift_member_id, break_no, slot_id, minutes, source, reason)
    values (
      v_member_id,
      (v_item ->> 'break_no')::integer,
      (v_item ->> 'slot_id')::uuid,
      (v_item ->> 'minutes')::integer,
      'manual',
      coalesce(nullif(trim(p_reason), ''), 'Manager swap')
    )
    on conflict (shift_member_id, break_no)
    do update set
      slot_id = excluded.slot_id,
      minutes = excluded.minutes,
      source = 'manual',
      reason = excluded.reason
    returning * into v_new_row;

    v_after := v_after || jsonb_build_array(to_jsonb(v_new_row));
  end loop;

  -- Increment version once per member involved
  update public.shift_members
  set version = version + 1
  where id = any(v_checked_members);

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_checked_members[1],
    v_manager_id,
    'assignments_swapped',
    v_before,
    v_after,
    coalesce(nullif(trim(p_reason), ''), 'Manager swap'),
    v_req_id
  );

  return jsonb_build_object('status', 'swapped', 'members_updated', array_length(v_checked_members, 1));
end;
$$;

-- ---------------------------------------------------------------------------
-- RPCs: Preferences, Requirements (manage_requirements), Friend Groups
-- ---------------------------------------------------------------------------
create or replace function public.upsert_preference(
  p_employee_id uuid,
  p_first_position integer default null,
  p_second_position integer default null
)
returns public.preferences
language plpgsql
security definer
set search_path = public
as $$
declare
  v_emp public.employees;
  v_pref public.preferences;
begin
  select * into v_emp from public.employees where id = p_employee_id;
  if not found then
    raise exception 'Employee not found' using errcode = 'P0002';
  end if;

  if not public.has_permission('manage_shift', v_emp.home_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  insert into public.preferences (employee_id, first_position, second_position)
  values (p_employee_id, p_first_position, p_second_position)
  on conflict (employee_id)
  do update set
    first_position = excluded.first_position,
    second_position = excluded.second_position
  returning * into v_pref;

  return v_pref;
end;
$$;

create or replace function public.upsert_requirement(
  p_employee_id uuid,
  p_position integer,
  p_expires_on date default null,
  p_requirement_id uuid default null
)
returns public.requirements
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_emp public.employees;
  v_req public.requirements;
begin
  select * into v_emp from public.employees where id = p_employee_id;
  if not found then
    raise exception 'Employee not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not public.has_permission('manage_requirements', v_emp.home_chamber_id) then
    raise exception 'Requires manage_requirements permission' using errcode = '42501';
  end if;

  if p_requirement_id is not null then
    update public.requirements
    set
      position = p_position,
      expires_on = p_expires_on,
      approved_by = v_manager_id
    where id = p_requirement_id
    returning * into v_req;
    return v_req;
  end if;

  insert into public.requirements (employee_id, position, approved_by, expires_on)
  values (p_employee_id, p_position, v_manager_id, p_expires_on)
  returning * into v_req;

  return v_req;
end;
$$;

create or replace function public.delete_requirement(
  p_requirement_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req public.requirements;
  v_emp public.employees;
begin
  select * into v_req from public.requirements where id = p_requirement_id;
  if not found then
    raise exception 'Requirement not found' using errcode = 'P0002';
  end if;

  select * into v_emp from public.employees where id = v_req.employee_id;
  if not public.has_permission('manage_requirements', v_emp.home_chamber_id) then
    raise exception 'Requires manage_requirements permission' using errcode = '42501';
  end if;

  delete from public.requirements where id = p_requirement_id;
  return jsonb_build_object('status', 'deleted', 'id', p_requirement_id);
end;
$$;

create or replace function public.upsert_friend_group(
  p_name text,
  p_employee_ids uuid[],
  p_shift_id uuid default null,
  p_group_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group public.friend_groups;
  v_emp_id uuid;
begin
  if not public.has_any_chamber_permission('manage_shift') then
    raise exception 'Permission denied' using errcode = '42501';
  end if;

  if p_group_id is not null then
    update public.friend_groups
    set name = trim(p_name), shift_id = p_shift_id
    where id = p_group_id
    returning * into v_group;
    delete from public.friend_group_members where group_id = v_group.id;
  else
    insert into public.friend_groups (name, shift_id)
    values (trim(p_name), p_shift_id)
    returning * into v_group;
  end if;

  if p_employee_ids is not null then
    foreach v_emp_id in array p_employee_ids loop
      insert into public.friend_group_members (group_id, employee_id)
      values (v_group.id, v_emp_id)
      on conflict (group_id, employee_id) do nothing;
    end loop;
  end if;

  return jsonb_build_object('id', v_group.id, 'name', v_group.name, 'shift_id', v_group.shift_id);
end;
$$;

create or replace function public.delete_friend_group(
  p_group_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.has_any_chamber_permission('manage_shift') then
    raise exception 'Permission denied' using errcode = '42501';
  end if;

  delete from public.friend_groups where id = p_group_id;
  return jsonb_build_object('status', 'deleted', 'id', p_group_id);
end;
$$;
