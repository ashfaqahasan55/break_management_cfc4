-- Log per-member station_changed events during batch_update_new_stations
-- so every station change has a timestamped audit trail for the shift.

create or replace function public.batch_update_new_stations(
  p_shift_id uuid,
  p_chamber_id uuid,
  p_items jsonb, -- [{ username, new_station }]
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
  v_item jsonb;
  v_username text;
  v_station text;
  v_sm public.shift_members;
  v_prev_station text;
  v_updated integer := 0;
begin
  if v_manager_id is null or not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_username := upper(trim(coalesce(v_item ->> 'username', '')));
    v_station := nullif(trim(coalesce(v_item ->> 'new_station', '')), '');
    if v_username = '' or v_station is null then
      continue;
    end if;

    select sm.* into v_sm
    from public.shift_members sm
    join public.employees e on e.id = sm.employee_id
    where sm.shift_id = p_shift_id
      and sm.chamber_id = p_chamber_id
      and upper(e.username::text) = v_username
      and sm.gone_at is null
    limit 1;

    if found then
      v_prev_station := coalesce(v_sm.new_station, v_sm.station);

      if v_sm.station is null then
        update public.shift_members set station = v_station, version = version + 1 where id = v_sm.id;
      else
        update public.shift_members set new_station = v_station, version = version + 1 where id = v_sm.id;
      end if;

      if coalesce(v_prev_station, '') <> v_station then
        insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
        values (
          v_sm.id,
          v_manager_id,
          'station_changed',
          jsonb_build_object('station', v_prev_station),
          jsonb_build_object('station', v_station),
          coalesce(v_prev_station, '—') || ' → ' || v_station,
          v_req_id || ':' || v_sm.id::text || ':' || v_updated::text
        )
        on conflict (request_id) do nothing;
      end if;

      v_updated := v_updated + 1;
    end if;
  end loop;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'stations_batch_updated',
    null,
    jsonb_build_object('shift_id', p_shift_id, 'chamber_id', p_chamber_id, 'updated', v_updated),
    'Batch station paste update',
    v_req_id
  )
  on conflict (request_id) do nothing;

  return jsonb_build_object('status', 'ok', 'updated', v_updated);
end;
$$;
