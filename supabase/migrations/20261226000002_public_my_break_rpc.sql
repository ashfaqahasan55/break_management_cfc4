-- Public read-only RPC for staff to check their own break times by username
-- Returns ONLY the queried user's chamber, station, shift type, and break times.
-- Does not expose display_name, medical/fixed requirements, or any other employee.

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
begin
  if v_username = '' then
    return jsonb_build_object('found', false, 'reason', 'empty_username');
  end if;

  if p_shift_date is not null then
    v_shift_date := p_shift_date;
  else
    -- Night shift DD rule: before 14:00 London time belongs to today's DD; >= 14:00 belongs to tomorrow's DD
    if extract(hour from v_london_now) >= 14 then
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

  return jsonb_build_object(
    'found', true,
    'username', v_employee.username,
    'shift_date', v_shift.shift_date,
    'chamber_name', v_chamber_name,
    'station', coalesce(v_sm.new_station, v_sm.station),
    'shift_type', v_sm.shift_type,
    'expected_end_at', v_sm.expected_end_at,
    'gone_at', v_sm.gone_at,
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
