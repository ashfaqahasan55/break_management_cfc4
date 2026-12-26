-- Allow setting initial `station` directly during Shift Setup (single or bulk paste).
-- Drop the previous 9-arg overload first so PostgREST sees a single clean function signature.

drop function if exists public.add_shift_member(
  uuid, text, uuid, text, boolean, text, boolean, text, text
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
  v_created_employee boolean := false;
  v_existing_event public.events;
begin
  if v_manager_id is null or not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if v_username = '' then
    return jsonb_build_object('status', 'invalid', 'message', 'Username is required');
  end if;

  select * into v_existing_event
  from public.events
  where request_id = v_req_id;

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

  select * into v_employee
  from public.employees
  where username = v_username;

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
  where shift_id = p_shift_id
    and employee_id = v_employee.id;

  if found then
    -- If they are already on shift and the paste includes a station while station is blank, fill it in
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
    shift_id,
    employee_id,
    chamber_id,
    station,
    shift_type,
    arrived_at,
    version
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

create or replace function public.bulk_add_shift_members(
  p_shift_id uuid,
  p_chamber_id uuid,
  p_items jsonb,
  p_create_employees boolean default true,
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
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_added integer := 0;
  v_duplicates integer := 0;
  v_unknown integer := 0;
  v_invalid integer := 0;
begin
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items must be a JSON array' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_idx := v_idx + 1;
    v_res := public.add_shift_member(
      p_shift_id := p_shift_id,
      p_username := v_item ->> 'username',
      p_chamber_id := p_chamber_id,
      p_shift_type := v_item ->> 'shift_type',
      p_arrived := coalesce((v_item ->> 'arrived')::boolean, true),
      p_display_name := v_item ->> 'display_name',
      p_create_employee := p_create_employees,
      p_request_id := v_base_req || ':' || v_idx::text,
      p_reason := 'Bulk paste import',
      p_station := v_item ->> 'station'
    );

    if v_res ->> 'status' = 'added' then
      v_added := v_added + 1;
    elsif v_res ->> 'status' = 'duplicate' then
      v_duplicates := v_duplicates + 1;
    elsif v_res ->> 'status' = 'unknown' then
      v_unknown := v_unknown + 1;
    elsif v_res ->> 'status' = 'invalid' then
      v_invalid := v_invalid + 1;
    end if;

    v_results := v_results || jsonb_build_array(v_res);
  end loop;

  return jsonb_build_object(
    'added', v_added,
    'duplicates', v_duplicates,
    'unknown', v_unknown,
    'invalid', v_invalid,
    'results', v_results
  );
end;
$$;

-- Refresh PostgREST schema cache immediately
notify pgrst, 'reload schema';
