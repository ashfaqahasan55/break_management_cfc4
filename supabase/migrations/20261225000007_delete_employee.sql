-- Safe employee deletion:
-- 1. Blocks deleting anyone currently on a draft or live shift.
-- 2. Allows permanently deleting former staff who only have closed/past shift history
--    when explicitly confirmed (`p_delete_history = true`).
--    `events.shift_member_id` uses `on delete set null`, preserving audit history.

drop function if exists public.delete_employee(uuid);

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
  select * into v_emp from public.employees where id = p_employee_id;
  if not found then
    return jsonb_build_object('status', 'not_found', 'message', 'Staff profile not found.');
  end if;

  if not public.has_permission('manage_shift', v_emp.home_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  -- Check if currently on any open (draft or live) shift
  select count(*) into v_active_count
  from public.shift_members sm
  join public.shifts s on s.id = sm.shift_id
  where sm.employee_id = p_employee_id
    and s.state in ('draft', 'live')
    and sm.gone_at is null;

  if v_active_count > 0 then
    return jsonb_build_object(
      'status', 'active_shift',
      'message', v_emp.username || ' is currently on an active shift. Remove them from Shift Setup first.'
    );
  end if;

  -- Check past/closed shift records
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

notify pgrst, 'reload schema';
