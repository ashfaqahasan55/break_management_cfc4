-- Automatic shift lifecycle based on Europe/London Delivery Date (DD).
-- For a shift with Delivery Date `DD`:
--   - Starts at 18:00 on DD - 1 (Europe/London)
--   - Ends at   08:00 on DD     (Europe/London)
-- Example: the shift starting 18:00 on 25 Dec is DD 2026-12-26.
--   - Before 25 Dec 18:00 -> upcoming ('draft')
--   - 25 Dec 18:00 to 26 Dec 08:00 -> active ('live')
--   - From 26 Dec 08:00 onwards -> finished ('closed', toilet visits purged)

create or replace function public.shift_starts_at(p_delivery_date date)
returns timestamptz
language sql
immutable
as $$
  select ((p_delivery_date - 1)::text || ' 18:00:00')::timestamp at time zone 'Europe/London';
$$;

create or replace function public.shift_ends_at(p_delivery_date date)
returns timestamptz
language sql
immutable
as $$
  select (p_delivery_date::text || ' 08:00:00')::timestamp at time zone 'Europe/London';
$$;

create or replace function public.current_london_delivery_date()
returns date
language sql
stable
as $$
  select case
    when extract(hour from (now() at time zone 'Europe/London')) >= 8
      then (now() at time zone 'Europe/London')::date + 1
    else (now() at time zone 'Europe/London')::date
  end;
$$;

-- Synchronises shift states automatically based on Europe/London clock:
-- 1. Closes any past shifts whose DD 08:00 end time has passed (and deletes their toilet_visits).
-- 2. Activates today's shift ('live') automatically once 18:00 on DD - 1 is reached.
create or replace function public.sync_shift_states()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_closed integer := 0;
  v_activated integer := 0;
  v_purged_toilet integer := 0;
begin
  -- Purge toilet visits for shifts that have passed DD 08:00
  delete from public.toilet_visits tv
  using public.shift_members sm
  join public.shifts s on s.id = sm.shift_id
  where tv.shift_member_id = sm.id
    and s.state <> 'closed'
    and now() >= public.shift_ends_at(s.shift_date);
  get diagnostics v_purged_toilet = row_count;

  -- Close past shifts
  update public.shifts
  set state = 'closed'
  where state <> 'closed'
    and now() >= public.shift_ends_at(shift_date);
  get diagnostics v_closed = row_count;

  -- Activate shifts whose start window (DD - 1 18:00) has started and not yet ended
  update public.shifts
  set state = 'live'
  where state = 'draft'
    and now() >= public.shift_starts_at(shift_date)
    and now() < public.shift_ends_at(shift_date);
  get diagnostics v_activated = row_count;

  return jsonb_build_object(
    'closed', v_closed,
    'activated', v_activated,
    'toilet_visits_purged', v_purged_toilet,
    'active_delivery_date', public.current_london_delivery_date()
  );
end;
$$;

-- Update ensure_shift to sync states and set the right initial state automatically
create or replace function public.ensure_shift(
  p_shift_date date,
  p_request_id text default null
)
returns public.shifts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_shift public.shifts;
  v_initial_state text;
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
begin
  if v_manager_id is null or not public.has_any_chamber_permission('view_shift') then
    raise exception 'Permission denied' using errcode = '42501';
  end if;

  -- Keep shift states up to date automatically
  perform public.sync_shift_states();

  select * into v_shift
  from public.shifts
  where shift_date = p_shift_date;

  if found then
    return v_shift;
  end if;

  if not public.has_any_chamber_permission('manage_shift') then
    raise exception 'Permission denied to create shift' using errcode = '42501';
  end if;

  v_initial_state := case
    when now() >= public.shift_ends_at(p_shift_date) then 'closed'
    when now() >= public.shift_starts_at(p_shift_date) then 'live'
    else 'draft'
  end;

  insert into public.shifts (shift_date, state, settings)
  values (p_shift_date, v_initial_state, public.get_effective_settings(null))
  on conflict (shift_date) do nothing
  returning * into v_shift;

  if found then
    insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
    values (
      null,
      v_manager_id,
      'shift_created',
      null,
      to_jsonb(v_shift),
      'Created shift for DD ' || p_shift_date::text,
      v_req_id
    )
    on conflict (request_id) do nothing;
    return v_shift;
  end if;

  select * into v_shift
  from public.shifts
  where shift_date = p_shift_date;

  return v_shift;
end;
$$;

-- Update delete_employee to sync shift states first so finished shifts never block deletion
drop function if exists public.delete_employee(uuid);
drop function if exists public.delete_employee(uuid, boolean);

create or replace function public.delete_employee(
  p_employee_id uuid,
  p_delete_history boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_emp public.employees;
  v_active_count integer := 0;
  v_past_count integer := 0;
begin
  perform public.sync_shift_states();

  select * into v_emp from public.employees where id = p_employee_id;
  if not found then
    return jsonb_build_object('status', 'not_found', 'message', 'Staff profile not found.');
  end if;

  if not public.has_permission('manage_shift', v_emp.home_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  -- Only block if currently on a shift whose end time (DD 08:00 London) has NOT passed
  select count(*) into v_active_count
  from public.shift_members sm
  join public.shifts s on s.id = sm.shift_id
  where sm.employee_id = p_employee_id
    and s.state in ('draft', 'live')
    and now() < public.shift_ends_at(s.shift_date)
    and sm.gone_at is null;

  if v_active_count > 0 then
    return jsonb_build_object(
      'status', 'active_shift',
      'message', v_emp.username || ' is currently on an active shift. Remove them from Shift Setup first.'
    );
  end if;

  select count(*) into v_past_count
  from public.shift_members
  where employee_id = p_employee_id;

  if v_past_count > 0 and not p_delete_history then
    return jsonb_build_object(
      'status', 'has_history',
      'past_count', v_past_count,
      'message', v_emp.username || ' has ' || v_past_count || ' past shift record(s).'
    );
  end if;

  if v_past_count > 0 then
    delete from public.shift_members where employee_id = p_employee_id;
  end if;

  delete from public.employees where id = p_employee_id;
  return jsonb_build_object(
    'status', 'deleted',
    'id', p_employee_id,
    'username', v_emp.username,
    'past_removed', v_past_count
  );
end;
$$;

-- Optional pg_cron schedule on Supabase to run automatically every hour:
-- select cron.schedule(
--   'warehouse-sync-shift-states',
--   '0 * * * *',
--   $$ select public.sync_shift_states(); $$
-- );

notify pgrst, 'reload schema';
