-- Track staff moved between Pick chambers and external areas (e.g. Inbound / Decant, Bagging, Despatch)

alter table public.shift_members
  add column if not exists moved_to_area text null;

-- Move someone from Pick to an external area (e.g. Inbound / Decant, Bagging)
create or replace function public.move_to_external_area(
  p_shift_member_id uuid,
  p_expected_version integer,
  p_area_name text,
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
  v_area text := nullif(trim(p_area_name), '');
  v_existing_event public.events;
  v_sm public.shift_members;
  v_old_json jsonb;
begin
  if v_area is null then
    raise exception 'Target area name is required' using errcode = '22023';
  end if;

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

  v_old_json := jsonb_build_object(
    'chamber_id', v_sm.chamber_id,
    'moved_to_area', v_sm.moved_to_area
  );

  perform public.close_open_toilet_visit(v_sm.id);

  update public.shift_members
  set
    moved_to_area = v_area,
    snoozed_until = null,
    version = version + 1
  where id = v_sm.id
  returning * into v_sm;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_sm.id,
    v_manager_id,
    'area_transfer_out',
    v_old_json,
    jsonb_build_object('area', v_area),
    'Moved to ' || v_area,
    v_req_id
  );

  return jsonb_build_object('status', 'moved', 'area', v_area);
end;
$$;

grant execute on function public.move_to_external_area(uuid, integer, text, text) to authenticated;

-- Bring someone back to Pick from an external area
create or replace function public.return_from_external_area(
  p_shift_member_id uuid,
  p_expected_version integer,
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
  v_prev_area text;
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

  v_prev_area := coalesce(v_sm.moved_to_area, 'Other area');

  update public.shift_members
  set
    moved_to_area = null,
    version = version + 1
  where id = v_sm.id
  returning * into v_sm;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_sm.id,
    v_manager_id,
    'area_transfer_return',
    jsonb_build_object('area', v_prev_area),
    jsonb_build_object('chamber_id', v_sm.chamber_id),
    'Returned from ' || v_prev_area,
    v_req_id
  );

  return jsonb_build_object('status', 'returned', 'from_area', v_prev_area);
end;
$$;

grant execute on function public.return_from_external_area(uuid, integer, text) to authenticated;

-- Add someone who came from another area (e.g. Inbound / Decant) into tonight's Pick chamber
create or replace function public.add_external_area_arrival(
  p_shift_id uuid,
  p_chamber_id uuid,
  p_username text,
  p_from_area text,
  p_station text default null,
  p_shift_type text default '6pm',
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
  v_area text := coalesce(nullif(trim(p_from_area), ''), 'Other area');
  v_existing_event public.events;
  v_add_res jsonb;
  v_member_id uuid;
begin
  select * into v_existing_event from public.events where request_id = v_req_id;
  if found then
    return jsonb_build_object('status', 'idempotent_replay');
  end if;

  if v_manager_id is null or not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  v_add_res := public.add_shift_member(
    p_shift_id => p_shift_id,
    p_chamber_id => p_chamber_id,
    p_username => p_username,
    p_station => p_station,
    p_shift_type => p_shift_type,
    p_arrived => true,
    p_create_employee => true,
    p_request_id => v_req_id || ':add'
  );

  if (v_add_res->>'status') = 'duplicate' then
    v_member_id := (v_add_res->'member'->>'id')::uuid;
    update public.shift_members
    set
      chamber_id = p_chamber_id,
      moved_to_area = null,
      station = coalesce(nullif(trim(p_station), ''), station),
      arrived_at = coalesce(arrived_at, now()),
      version = version + 1
    where id = v_member_id;
  else
    v_member_id := (v_add_res->'member'->>'id')::uuid;
  end if;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_member_id,
    v_manager_id,
    'area_transfer_in',
    jsonb_build_object('area', v_area),
    jsonb_build_object('chamber_id', p_chamber_id),
    'Came from ' || v_area,
    v_req_id
  );

  return jsonb_build_object('status', 'added', 'shift_member_id', v_member_id, 'from_area', v_area);
end;
$$;

grant execute on function public.add_external_area_arrival(uuid, uuid, text, text, text, text, text) to authenticated;

-- Extend undo_last_member_action to also undo area_transfer_out and area_transfer_return
create or replace function public.undo_last_member_action(
  p_shift_member_id uuid,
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
  v_last_event public.events;
  v_old_chamber uuid;
  v_asgn record;
  v_old_slot public.break_slots;
  v_target_slot public.break_slots;
begin
  select * into v_existing_event from public.events where request_id = v_req_id;
  if found then
    return jsonb_build_object('status', 'idempotent_replay');
  end if;

  select * into v_sm from public.shift_members where id = p_shift_member_id for update;
  if not found then
    raise exception 'Shift member not found' using errcode = 'P0002';
  end if;

  select * into v_last_event
  from public.events
  where shift_member_id = p_shift_member_id
    and type in (
      'live_started',
      'live_back',
      'live_still_picking',
      'live_still_out',
      'live_arrived',
      'live_gone_home',
      'live_set_overtime',
      'chamber_transfer',
      'area_transfer_out',
      'area_transfer_return'
    )
  order by created_at desc
  limit 1;

  if not found then
    return jsonb_build_object('status', 'nothing_to_undo', 'message', 'No recent action found to undo.');
  end if;

  if v_last_event.type = 'chamber_transfer' then
    v_old_chamber := (v_last_event.old->>'chamber_id')::uuid;
    if v_manager_id is null or (
      not public.has_permission('manage_shift', v_sm.chamber_id)
      and not public.has_permission('manage_shift', v_old_chamber)
    ) then
      raise exception 'Permission denied to undo chamber transfer' using errcode = '42501';
    end if;

    perform public.ensure_break_slots(v_sm.shift_id, v_old_chamber, v_req_id || ':slots');

    for v_asgn in select * from public.assignments where shift_member_id = v_sm.id
    loop
      select * into v_old_slot from public.break_slots where id = v_asgn.slot_id;
      if found then
        select * into v_target_slot from public.break_slots
        where shift_id = v_sm.shift_id
          and chamber_id = v_old_chamber
          and break_no = v_old_slot.break_no
          and position = v_old_slot.position
        limit 1;
        if found then
          update public.assignments set slot_id = v_target_slot.id where id = v_asgn.id;
        end if;
      end if;
    end loop;

    update public.shift_members
    set
      chamber_id = v_old_chamber,
      transfer_from_chamber_id = null,
      transfer_alert_at = null,
      version = version + 1
    where id = v_sm.id
    returning * into v_sm;

  else
    if v_manager_id is null or not public.has_permission('manage_shift', v_sm.chamber_id) then
      raise exception 'Permission denied for this chamber' using errcode = '42501';
    end if;

    if v_last_event.type in ('live_started', 'live_back') then
      update public.assignments
      set
        started_at = (v_last_event.old->>'started_at')::timestamptz,
        returned_at = (v_last_event.old->>'returned_at')::timestamptz
      where id = (v_last_event.old->>'id')::uuid;

      update public.shift_members
      set version = version + 1
      where id = v_sm.id
      returning * into v_sm;

    elsif v_last_event.type in (
      'live_still_picking',
      'live_still_out',
      'live_arrived',
      'live_gone_home',
      'live_set_overtime'
    ) then
      update public.shift_members
      set
        snoozed_until = (v_last_event.old->>'snoozed_until')::timestamptz,
        arrived_at = (v_last_event.old->>'arrived_at')::timestamptz,
        gone_at = (v_last_event.old->>'gone_at')::timestamptz,
        expected_end_at = (v_last_event.old->>'expected_end_at')::timestamptz,
        version = version + 1
      where id = v_sm.id
      returning * into v_sm;

    elsif v_last_event.type = 'area_transfer_out' then
      update public.shift_members
      set
        moved_to_area = v_last_event.old->>'moved_to_area',
        version = version + 1
      where id = v_sm.id
      returning * into v_sm;

    elsif v_last_event.type = 'area_transfer_return' then
      update public.shift_members
      set
        moved_to_area = v_last_event.old->>'area',
        version = version + 1
      where id = v_sm.id
      returning * into v_sm;
    end if;
  end if;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_sm.id,
    v_manager_id,
    'undo_' || v_last_event.type,
    v_last_event.new,
    v_last_event.old,
    'Undo ' || v_last_event.type,
    v_req_id
  );

  return jsonb_build_object(
    'status', 'undone',
    'undone_type', v_last_event.type
  );
end;
$$;
