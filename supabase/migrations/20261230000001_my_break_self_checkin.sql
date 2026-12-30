-- Allow staff on /my-break (anon) to self scan-out (start) and scan-in (return)
-- for their own scheduled breaks (1st or 2nd break), controlled by a global
-- toggle in public.settings ('self_break_checkin_enabled').
-- Rules:
--   - Global setting 'self_break_checkin_enabled' defaults to true and takes effect immediately.
--   - Only operates on the queried username's own shift_member on the active DD shift.
--   - Scan-out ('start') is allowed starting 5 minutes before the scheduled break slot.
--   - Starting a break closes any open toilet visit automatically (silent, no event log).
--   - Logs 'live_started' / 'live_back' to public.events with manager_id = null so
--     managers can see self check-ins in audit reports and Undo still works.

-- 1. Seed default setting (enabled by default; managers can toggle off in Settings)
insert into public.settings (chamber_id, key, value)
values (null, 'self_break_checkin_enabled', 'true'::jsonb)
on conflict (key) where chamber_id is null do nothing;

-- 2. Extend get_my_break to return self_break_checkin_enabled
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
  where upper(username) = v_username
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

-- 3. Public RPC for staff self break sign-out / sign-in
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
  where upper(username) = v_username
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
