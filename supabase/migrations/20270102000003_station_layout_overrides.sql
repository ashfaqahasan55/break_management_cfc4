-- Admin floor layout overrides for public.stations and per-chamber layout config
-- Allows admins (manage_settings permission) to fix aisle placement,
-- column (left/right), station ordering, flip direction (high->low), swap columns,
-- and reorder aisles directly from the /stations UI.

alter table public.stations
  add column if not exists layout_column text null check (layout_column in ('left', 'right')),
  add column if not exists layout_order integer null;

-- ---------------------------------------------------------------------------
-- RPC: update_station_layout (admin only)
-- ---------------------------------------------------------------------------
create or replace function public.update_station_layout(
  p_station_id uuid,
  p_aisle text default null,
  p_station_number integer default null,
  p_side text default null,
  p_clear_side boolean default false,
  p_is_platform boolean default null,
  p_layout_column text default null,
  p_clear_layout_column boolean default false,
  p_layout_order integer default null,
  p_clear_layout_order boolean default false,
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
  v_old public.stations;
  v_new public.stations;
  v_existing_event public.events;
  v_next_side text;
  v_next_col text;
begin
  select * into v_old from public.stations where id = p_station_id;
  if not found then
    raise exception 'Station not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not (
    public.has_permission('manage_settings', v_old.chamber_id)
    or public.has_any_chamber_permission('manage_settings')
  ) then
    raise exception 'Requires manage_settings (Admin) permission' using errcode = '42501';
  end if;

  select * into v_existing_event
  from public.events
  where request_id = v_req_id;

  if found then
    return jsonb_build_object(
      'status', 'idempotent_replay',
      'event_id', v_existing_event.id,
      'station', to_jsonb(v_old)
    );
  end if;

  if p_clear_side then
    v_next_side := null;
  elsif p_side is not null then
    v_next_side := lower(trim(p_side));
    if v_next_side not in ('left', 'right') then
      raise exception 'Invalid side: %', p_side using errcode = '22023';
    end if;
  else
    v_next_side := v_old.side;
  end if;

  if p_clear_layout_column then
    v_next_col := null;
  elsif p_layout_column is not null then
    v_next_col := lower(trim(p_layout_column));
    if v_next_col not in ('left', 'right') then
      raise exception 'Invalid layout_column: %', p_layout_column using errcode = '22023';
    end if;
  else
    v_next_col := v_old.layout_column;
  end if;

  update public.stations
  set
    aisle = coalesce(nullif(trim(p_aisle), ''), aisle),
    station_number = coalesce(greatest(0, p_station_number), station_number),
    side = v_next_side,
    is_platform = coalesce(p_is_platform, is_platform),
    layout_column = v_next_col,
    layout_order = case
      when p_clear_layout_order then null
      when p_layout_order is not null then p_layout_order
      else layout_order
    end,
    updated_at = now(),
    updated_by = v_manager_id
  where id = p_station_id
  returning * into v_new;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'station_layout_updated',
    to_jsonb(v_old),
    to_jsonb(v_new),
    'Admin updated station floor layout',
    v_req_id
  );

  return jsonb_build_object(
    'status', 'ok',
    'station', to_jsonb(v_new)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: save_chamber_floor_config (admin only)
--   Saves per-chamber floor layout settings into public.settings
--   key = 'station_floor_layout'.
-- ---------------------------------------------------------------------------
create or replace function public.save_chamber_floor_config(
  p_chamber_id uuid,
  p_config jsonb,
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
begin
  if v_manager_id is null or not (
    public.has_permission('manage_settings', p_chamber_id)
    or public.has_any_chamber_permission('manage_settings')
  ) then
    raise exception 'Requires manage_settings (Admin) permission' using errcode = '42501';
  end if;

  select * into v_existing_event
  from public.events
  where request_id = v_req_id;

  if found then
    return jsonb_build_object('status', 'idempotent_replay', 'config', p_config);
  end if;

  insert into public.settings (chamber_id, key, value)
  values (p_chamber_id, 'station_floor_layout', coalesce(p_config, '{}'::jsonb))
  on conflict (chamber_id, key) where chamber_id is not null
  do update set value = excluded.value;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'station_floor_config_updated',
    null,
    jsonb_build_object('chamber_id', p_chamber_id, 'config', p_config),
    'Admin updated chamber floor layout config',
    v_req_id
  );

  return jsonb_build_object('status', 'ok', 'config', p_config);
end;
$$;

notify pgrst, 'reload schema';
