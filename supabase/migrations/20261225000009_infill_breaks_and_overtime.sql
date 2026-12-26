-- Stage 4/5 extension: Automatic Infill 00:20 (40m) break + Overtime (until 06:00) 20m break
-- Uses position = 0 in `break_slots` for infill-only slots so they NEVER mix with
-- the 5 main balanced slots (positions 1-5).

-- 1. Allow position = 0 for infill-only break slots
alter table public.break_slots drop constraint if exists break_slots_position_check;
alter table public.break_slots add constraint break_slots_position_check check (position between 0 and 5);

-- 2. Helper: ensure infill break slot (break_no 1 = 00:20 40m, break_no 2 = 04:30 20m OT)
create or replace function public.ensure_infill_break_slot(
  p_shift_id uuid,
  p_chamber_id uuid,
  p_break_no integer default 1,
  p_hhmm text default null,
  p_minutes integer default null
)
returns public.break_slots
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift public.shifts;
  v_infill_cfg jsonb;
  v_time text;
  v_mins integer;
  v_slot public.break_slots;
begin
  select * into v_shift from public.shifts where id = p_shift_id;
  if not found then
    raise exception 'Shift not found' using errcode = 'P0002';
  end if;

  -- Read configurable infill settings from shift snapshot
  select elem into v_infill_cfg
  from jsonb_array_elements(coalesce(v_shift.settings -> 'shift_types', '[]'::jsonb)) elem
  where lower(elem ->> 'key') = 'infill'
  limit 1;

  if p_break_no = 1 then
    v_time := coalesce(nullif(trim(p_hhmm), ''), nullif(trim(v_infill_cfg ->> 'break_time'), ''), '00:20');
    v_mins := coalesce(p_minutes, nullif((v_infill_cfg ->> 'break_minutes')::integer, 0), 40);
  else
    v_time := coalesce(nullif(trim(p_hhmm), ''), nullif(trim(v_infill_cfg ->> 'overtime_break_time'), ''), nullif(trim(v_infill_cfg ->> 'end_time'), ''), '04:30');
    v_mins := coalesce(p_minutes, nullif((v_infill_cfg ->> 'overtime_break_minutes')::integer, 0), 20);
  end if;

  insert into public.break_slots (shift_id, chamber_id, break_no, position, starts_at, minutes)
  values (
    p_shift_id,
    p_chamber_id,
    p_break_no,
    0,
    public.london_local_to_timestamptz(v_shift.shift_date, v_time),
    v_mins
  )
  on conflict (shift_id, chamber_id, break_no, position)
  do update set
    starts_at = excluded.starts_at,
    minutes = excluded.minutes
  returning * into v_slot;

  return v_slot;
end;
$$;

-- 3. Update add_shift_member so new infill staff automatically get their 00:20 (40m) break
drop function if exists public.add_shift_member(
  uuid, text, uuid, text, boolean, text, boolean, text, text, text
);

create or replace function public.add_shift_member(
  p_shift_id uuid,
  p_username text,
  p_chamber_id uuid,
  p_shift_type text,
  p_arrived boolean default true,
  p_display_name text default null,
  p_create_employee boolean default true,
  p_request_id text default null,
  p_reason text default null,
  p_station text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_username text := upper(trim(coalesce(p_username, '')));
  v_shift_type text := lower(trim(coalesce(p_shift_type, '')));
  v_station text := nullif(trim(coalesce(p_station, '')), '');
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_shift public.shifts;
  v_employee public.employees;
  v_member public.shift_members;
  v_infill_slot public.break_slots;
  v_created_employee boolean := false;
  v_existing_event public.events;
begin
  if v_manager_id is null or not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if v_username = '' then
    return jsonb_build_object('status', 'invalid', 'message', 'Username is required');
  end if;

  select * into v_existing_event from public.events where request_id = v_req_id;
  if found then
    return jsonb_build_object(
      'status', 'idempotent_replay',
      'event_id', v_existing_event.id,
      'member', v_existing_event.new
    );
  end if;

  select * into v_shift from public.shifts where id = p_shift_id;
  if not found then
    raise exception 'Shift not found' using errcode = 'P0002';
  end if;

  if not public.is_valid_shift_type(v_shift.settings, v_shift_type) then
    return jsonb_build_object('status', 'invalid', 'message', 'Invalid shift type: ' || v_shift_type);
  end if;

  select * into v_employee from public.employees where username = v_username;
  if not found then
    if not p_create_employee then
      return jsonb_build_object(
        'status', 'unknown',
        'username', v_username,
        'message', 'Staff member not found'
      );
    end if;

    insert into public.employees (username, display_name, home_chamber_id, active)
    values (v_username, nullif(trim(p_display_name), ''), p_chamber_id, true)
    returning * into v_employee;
    v_created_employee := true;
  end if;

  select * into v_member
  from public.shift_members
  where shift_id = p_shift_id and employee_id = v_employee.id;

  if found then
    if v_station is not null and v_member.station is null then
      update public.shift_members
      set station = v_station, version = version + 1
      where id = v_member.id
      returning * into v_member;
    end if;
    return jsonb_build_object(
      'status', 'duplicate',
      'message', v_username || ' is already on this shift',
      'employee', to_jsonb(v_employee),
      'member', to_jsonb(v_member)
    );
  end if;

  insert into public.shift_members (
    shift_id, employee_id, chamber_id, station, shift_type, arrived_at, version
  )
  values (
    p_shift_id,
    v_employee.id,
    p_chamber_id,
    v_station,
    v_shift_type,
    case when p_arrived then now() else null end,
    1
  )
  returning * into v_member;

  -- Automatically assign infill's 00:20 (40m) break
  if v_shift_type = 'infill' then
    v_infill_slot := public.ensure_infill_break_slot(p_shift_id, p_chamber_id, 1);
    insert into public.assignments (shift_member_id, break_no, slot_id, minutes, source, reason)
    values (v_member.id, 1, v_infill_slot.id, v_infill_slot.minutes, 'auto', 'Infill default break')
    on conflict (shift_member_id, break_no) do nothing;
  end if;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_member.id,
    v_manager_id,
    case when v_created_employee then 'member_added_and_employee_created' else 'member_added' end,
    null,
    to_jsonb(v_member) || jsonb_build_object('username', v_employee.username),
    coalesce(nullif(trim(p_reason), ''), 'Added via Shift Setup'),
    v_req_id
  );

  return jsonb_build_object(
    'status', 'added',
    'created_employee', v_created_employee,
    'employee', to_jsonb(v_employee),
    'member', to_jsonb(v_member)
  );
end;
$$;

-- 4. RPC: grant_infill_overtime (extends end time to 06:00 and assigns 20m OT break)
create or replace function public.grant_infill_overtime(
  p_shift_member_id uuid,
  p_expected_version integer,
  p_end_hhmm text default '06:00',
  p_ot_break_hhmm text default '04:30',
  p_ot_break_minutes integer default 20,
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
  v_shift public.shifts;
  v_ot_slot public.break_slots;
  v_new_end timestamptz;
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
    return jsonb_build_object('status', 'conflict', 'message', 'Updated on another device. Refreshing…');
  end if;

  select * into v_shift from public.shifts where id = v_sm.shift_id;
  v_new_end := public.london_local_to_timestamptz(v_shift.shift_date, p_end_hhmm);

  -- Create/ensure infill OT break slot (position 0, break_no 2)
  v_ot_slot := public.ensure_infill_break_slot(
    v_sm.shift_id,
    v_sm.chamber_id,
    2,
    p_ot_break_hhmm,
    greatest(5, coalesce(p_ot_break_minutes, 20))
  );

  insert into public.assignments (shift_member_id, break_no, slot_id, minutes, source, reason)
  values (
    v_sm.id,
    2,
    v_ot_slot.id,
    v_ot_slot.minutes,
    'manual',
    'Authorised overtime until ' || p_end_hhmm || ' (+' || v_ot_slot.minutes || 'm break)'
  )
  on conflict (shift_member_id, break_no)
  do update set
    slot_id = excluded.slot_id,
    minutes = excluded.minutes,
    source = 'manual',
    reason = excluded.reason;

  update public.shift_members
  set
    expected_end_at = v_new_end,
    version = version + 1
  where id = v_sm.id;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_sm.id,
    v_manager_id,
    'live_infill_overtime',
    jsonb_build_object('expected_end_at', v_sm.expected_end_at),
    jsonb_build_object('expected_end_at', v_new_end, 'ot_break_time', p_ot_break_hhmm, 'ot_break_minutes', v_ot_slot.minutes),
    'Infill overtime authorised until ' || p_end_hhmm,
    v_req_id
  );

  return jsonb_build_object(
    'status', 'ok',
    'expected_end_at', v_new_end,
    'ot_break_minutes', v_ot_slot.minutes
  );
end;
$$;

-- 5. Backfill any existing infill staff on current/future shifts who don't yet have break 1
do $$
declare
  v_rec record;
  v_slot public.break_slots;
begin
  for v_rec in
    select sm.id, sm.shift_id, sm.chamber_id
    from public.shift_members sm
    where lower(sm.shift_type) = 'infill'
      and not exists (
        select 1 from public.assignments a
        where a.shift_member_id = sm.id and a.break_no = 1
      )
  loop
    v_slot := public.ensure_infill_break_slot(v_rec.shift_id, v_rec.chamber_id, 1);
    insert into public.assignments (shift_member_id, break_no, slot_id, minutes, source, reason)
    values (v_rec.id, 1, v_slot.id, v_slot.minutes, 'auto', 'Infill default break')
    on conflict (shift_member_id, break_no) do nothing;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
