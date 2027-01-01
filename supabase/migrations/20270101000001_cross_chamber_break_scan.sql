-- Handle staff who were physically moved between chambers (e.g. Ambient <-> Chill)
-- without being moved in the app first, when the receiving chamber manager scans
-- them during break time.
--
-- Adds two security-definer RPCs:
--   1. find_shift_member_other_chamber: checks if a scanned username is on tonight's
--      shift in a different chamber (returns break summary, NEVER toilet data).
--   2. transfer_and_scan_break: atomically transfers the member to the receiving
--      chamber (requires manage_shift on target chamber), remaps their break slot
--      to preserve break timing, logs chamber_transfer, and optionally starts or
--      ends their break in the same transaction.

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
    and upper(e.username::text) = v_username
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

create or replace function public.transfer_and_scan_break(
  p_shift_member_id uuid,
  p_expected_version integer,
  p_target_chamber_id uuid,
  p_scan_action text default 'none', -- 'none' | 'started' | 'back'
  p_break_no integer default null,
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
  v_old_chamber_name text;
  v_new_chamber_name text;
  v_asgn record;
  v_old_slot public.break_slots;
  v_new_slot public.break_slots;
  v_target_asgn public.assignments;
  v_target_slot public.break_slots;
  v_old_asgn_json jsonb;
  v_new_asgn_json jsonb;
  v_chosen_break_no integer;
  v_chosen_starts_at timestamptz;
  v_has_b1 boolean := false;
  v_has_b2 boolean := false;
  v_shift_type_lower text;
  v_default_minutes integer := 20;
begin
  if p_scan_action not in ('none', 'started', 'back') then
    raise exception 'Invalid scan action: %', p_scan_action using errcode = '22023';
  end if;

  select * into v_existing_event from public.events where request_id = v_req_id;
  if found then
    return jsonb_build_object('status', 'idempotent_replay');
  end if;

  select * into v_sm from public.shift_members where id = p_shift_member_id for update;
  if not found then
    raise exception 'Shift member not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not public.has_permission('manage_shift', p_target_chamber_id) then
    raise exception 'Permission denied for target chamber' using errcode = '42501';
  end if;

  if v_sm.version <> p_expected_version then
    return jsonb_build_object(
      'status', 'conflict',
      'message', 'Updated on another device. Refreshing…',
      'current_version', v_sm.version
    );
  end if;

  v_old_chamber := v_sm.chamber_id;
  select name into v_old_chamber_name from public.chambers where id = v_old_chamber;
  select name into v_new_chamber_name from public.chambers where id = p_target_chamber_id;

  -- If already moved to target chamber, still allow scan action below
  if v_old_chamber <> p_target_chamber_id then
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
      transfer_alert_at = null,
      moved_to_area = null,
      arrived_at = case when p_scan_action = 'started' then coalesce(arrived_at, now()) else arrived_at end,
      snoozed_until = case when p_scan_action in ('started', 'back') then null else snoozed_until end,
      version = version + 1
    where id = v_sm.id
    returning * into v_sm;

    insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
    values (
      v_sm.id,
      v_manager_id,
      'chamber_transfer',
      jsonb_build_object('chamber_id', v_old_chamber),
      jsonb_build_object('chamber_id', p_target_chamber_id),
      'Moved on break scan from ' || coalesce(v_old_chamber_name, 'other chamber'),
      v_req_id
    );
  else
    -- Already in target chamber: still log request_id marker only if no scan event follows
    update public.shift_members
    set
      moved_to_area = null,
      arrived_at = case when p_scan_action = 'started' then coalesce(arrived_at, now()) else arrived_at end,
      snoozed_until = case when p_scan_action in ('started', 'back') then null else snoozed_until end,
      version = version + 1
    where id = v_sm.id
    returning * into v_sm;
  end if;

  if p_scan_action = 'started' then
    if v_sm.gone_at is not null then
      return jsonb_build_object(
        'status', 'moved_only',
        'from_chamber_name', coalesce(v_old_chamber_name, 'other chamber'),
        'to_chamber_name', coalesce(v_new_chamber_name, 'this chamber'),
        'message', 'Moved to ' || coalesce(v_new_chamber_name, 'this chamber') || ', but member is already marked gone home.'
      );
    end if;

    -- Prefer explicitly requested unstarted break, else earliest unstarted break
    if p_break_no is not null then
      select a.* into v_target_asgn
      from public.assignments a
      where a.shift_member_id = v_sm.id
        and a.break_no = p_break_no
        and a.started_at is null
      for update;
    end if;

    if v_target_asgn.id is null then
      select a.* into v_target_asgn
      from public.assignments a
      join public.break_slots bs on bs.id = a.slot_id
      where a.shift_member_id = v_sm.id
        and a.started_at is null
      order by bs.starts_at asc, a.break_no asc
      limit 1
      for update;
    end if;

    -- Auto-assign nearest slot in target chamber if no unstarted break exists yet
    if v_target_asgn.id is null then
      select
        exists (select 1 from public.assignments where shift_member_id = v_sm.id and break_no = 1),
        exists (select 1 from public.assignments where shift_member_id = v_sm.id and break_no = 2)
      into v_has_b1, v_has_b2;

      v_shift_type_lower := lower(v_sm.shift_type);
      if not v_has_b1 then
        v_chosen_break_no := 1;
      elsif not v_has_b2 and v_shift_type_lower not in ('10pm', 'infill') then
        v_chosen_break_no := 2;
      else
        return jsonb_build_object(
          'status', 'moved_only',
          'from_chamber_name', coalesce(v_old_chamber_name, 'other chamber'),
          'to_chamber_name', coalesce(v_new_chamber_name, 'this chamber'),
          'message', 'Moved to ' || coalesce(v_new_chamber_name, 'this chamber') || ', but all breaks are already used.'
        );
      end if;

      select * into v_target_slot
      from public.break_slots
      where shift_id = v_sm.shift_id
        and chamber_id = p_target_chamber_id
        and break_no = v_chosen_break_no
      order by abs(extract(epoch from (starts_at - now()))) asc
      limit 1;

      if not found then
        return jsonb_build_object(
          'status', 'moved_only',
          'from_chamber_name', coalesce(v_old_chamber_name, 'other chamber'),
          'to_chamber_name', coalesce(v_new_chamber_name, 'this chamber'),
          'message', 'Moved to ' || coalesce(v_new_chamber_name, 'this chamber') || ', but no break slot is configured.'
        );
      end if;

      v_default_minutes := coalesce(v_target_slot.minutes, 20);
      insert into public.assignments (shift_member_id, break_no, slot_id, minutes, source, reason)
      values (
        v_sm.id,
        v_chosen_break_no,
        v_target_slot.id,
        v_default_minutes,
        'manual',
        'Auto-assigned on cross-chamber break scan'
      )
      returning * into v_target_asgn;
    end if;

    v_old_asgn_json := to_jsonb(v_target_asgn);
    perform public.close_open_toilet_visit(v_sm.id);
    update public.assignments set started_at = now() where id = v_target_asgn.id returning * into v_target_asgn;
    v_new_asgn_json := to_jsonb(v_target_asgn);
    select starts_at into v_chosen_starts_at from public.break_slots where id = v_target_asgn.slot_id;

    insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
    values (
      v_sm.id,
      v_manager_id,
      'live_started',
      v_old_asgn_json,
      v_new_asgn_json,
      'Started break after cross-chamber move from ' || coalesce(v_old_chamber_name, 'other chamber'),
      v_req_id || ':started'
    );

    return jsonb_build_object(
      'status', 'ok',
      'scan_action', 'started',
      'from_chamber_name', coalesce(v_old_chamber_name, 'other chamber'),
      'to_chamber_name', coalesce(v_new_chamber_name, 'this chamber'),
      'break_no', v_target_asgn.break_no,
      'slot_starts_at', v_chosen_starts_at
    );

  elsif p_scan_action = 'back' then
    select a.* into v_target_asgn
    from public.assignments a
    where a.shift_member_id = v_sm.id
      and a.started_at is not null
      and a.returned_at is null
    order by a.started_at desc
    limit 1
    for update;

    if not found then
      return jsonb_build_object(
        'status', 'moved_only',
        'from_chamber_name', coalesce(v_old_chamber_name, 'other chamber'),
        'to_chamber_name', coalesce(v_new_chamber_name, 'this chamber'),
        'message', 'Moved to ' || coalesce(v_new_chamber_name, 'this chamber') || ', but member is not currently out on break.'
      );
    end if;

    v_old_asgn_json := to_jsonb(v_target_asgn);
    update public.assignments set returned_at = now() where id = v_target_asgn.id returning * into v_target_asgn;
    v_new_asgn_json := to_jsonb(v_target_asgn);
    select starts_at into v_chosen_starts_at from public.break_slots where id = v_target_asgn.slot_id;

    insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
    values (
      v_sm.id,
      v_manager_id,
      'live_back',
      v_old_asgn_json,
      v_new_asgn_json,
      'Returned from break after cross-chamber move from ' || coalesce(v_old_chamber_name, 'other chamber'),
      v_req_id || ':back'
    );

    return jsonb_build_object(
      'status', 'ok',
      'scan_action', 'back',
      'from_chamber_name', coalesce(v_old_chamber_name, 'other chamber'),
      'to_chamber_name', coalesce(v_new_chamber_name, 'this chamber'),
      'break_no', v_target_asgn.break_no,
      'slot_starts_at', v_chosen_starts_at
    );
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'scan_action', 'none',
    'from_chamber_name', coalesce(v_old_chamber_name, 'other chamber'),
    'to_chamber_name', coalesce(v_new_chamber_name, 'this chamber')
  );
end;
$$;

grant execute on function public.transfer_and_scan_break(uuid, integer, uuid, text, integer, text) to authenticated;
