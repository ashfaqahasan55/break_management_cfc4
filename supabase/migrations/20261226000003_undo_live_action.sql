-- RPC: undo_last_member_action
-- Restores the most recent undoable live/transfer event for a shift_member.
-- Supports: live_started, live_back, live_still_picking, live_still_out,
--           live_arrived, live_gone_home, live_set_overtime, chamber_transfer.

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
      'chamber_transfer'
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

grant execute on function public.undo_last_member_action(uuid, text) to authenticated;
