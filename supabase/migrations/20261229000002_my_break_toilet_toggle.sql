-- Allow staff on /my-break (anon) to view and toggle their own current toilet break.
-- Preserves strict privacy:
--   - Only operates on the queried username's own shift_member on the active DD shift.
--   - Does not expose display_name or any other employee.
--   - Does NOT write to public.events (deleted automatically when shift closes).

-- 1. Extend get_my_break to include current open toilet_out_at timestamp (if any)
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

-- 2. Public RPC for staff on /my-break to mark themselves OUT / BACK for toilet break.
--    No events log write (strict privacy rule). Triggers Realtime on toilet_visits.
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
