-- Stage 5: Clear chamber safety RPC, Settings management, Retention purge, and Reports
-- Matches docs/SPEC.md. Safe to run after Stage 2–4 migrations.

-- ---------------------------------------------------------------------------
-- 1. RPC: clear_chamber_roster (safety-locked pre-plan reset)
--    Blocks clearing if ANY break has already started in that chamber.
-- ---------------------------------------------------------------------------
create or replace function public.clear_chamber_roster(
  p_shift_id uuid,
  p_chamber_id uuid,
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
  v_started_count integer := 0;
  v_removed integer := 0;
begin
  if v_manager_id is null or not public.has_permission('manage_shift', p_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  select count(*) into v_started_count
  from public.assignments a
  join public.shift_members sm on sm.id = a.shift_member_id
  where sm.shift_id = p_shift_id
    and sm.chamber_id = p_chamber_id
    and a.started_at is not null;

  if v_started_count > 0 then
    return jsonb_build_object(
      'status', 'blocked',
      'message', 'Cannot clear chamber: ' || v_started_count || ' break(s) have already started.'
    );
  end if;

  delete from public.shift_members
  where shift_id = p_shift_id
    and chamber_id = p_chamber_id;
  get diagnostics v_removed = row_count;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'chamber_cleared',
    null,
    jsonb_build_object('shift_id', p_shift_id, 'chamber_id', p_chamber_id, 'removed', v_removed),
    'Cleared chamber roster in Shift Setup',
    v_req_id
  )
  on conflict (request_id) do nothing;

  return jsonb_build_object('status', 'cleared', 'removed', v_removed);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. RPC: update_setting (authorised managers only; applies to future shifts)
-- ---------------------------------------------------------------------------
create or replace function public.update_setting(
  p_key text,
  p_value jsonb,
  p_chamber_id uuid default null,
  p_request_id text default null
)
returns public.settings
language plpgsql
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_row public.settings;
  v_old_value jsonb;
begin
  if p_chamber_id is null then
    if v_manager_id is null or not public.has_any_chamber_permission('manage_settings') then
      raise exception 'Requires manage_settings permission' using errcode = '42501';
    end if;
    select value into v_old_value from public.settings where chamber_id is null and key = p_key;
    insert into public.settings (chamber_id, key, value)
    values (null, p_key, p_value)
    on conflict (key) where chamber_id is null
    do update set value = excluded.value
    returning * into v_row;
  else
    if v_manager_id is null or not public.has_permission('manage_settings', p_chamber_id) then
      raise exception 'Requires manage_settings permission for this chamber' using errcode = '42501';
    end if;
    select value into v_old_value from public.settings where chamber_id = p_chamber_id and key = p_key;
    insert into public.settings (chamber_id, key, value)
    values (p_chamber_id, p_key, p_value)
    on conflict (chamber_id, key) where chamber_id is not null
    do update set value = excluded.value
    returning * into v_row;
  end if;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'setting_updated',
    jsonb_build_object('key', p_key, 'value', v_old_value),
    jsonb_build_object('key', p_key, 'value', p_value),
    'Updated setting: ' || p_key,
    v_req_id
  )
  on conflict (request_id) do nothing;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. RPC: purge_expired_data (automatic retention enforcement)
--    Defaults from docs/SPEC.md:
--      - break history (`assignments`): 90 days (3 months)
--      - `hourly_counts`: 90 days (3 months)
--      - action log (`events`): 14 days (2 weeks)
--    Toilet visits are already deleted immediately when a shift closes.
-- ---------------------------------------------------------------------------
create or replace function public.purge_expired_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_retention jsonb;
  v_break_days integer;
  v_hourly_days integer;
  v_log_days integer;
  v_deleted_events integer := 0;
  v_deleted_hourly integer := 0;
  v_deleted_assignments integer := 0;
begin
  if auth.uid() is not null and not public.has_any_chamber_permission('manage_settings') then
    raise exception 'Requires manage_settings permission' using errcode = '42501';
  end if;

  select value into v_retention
  from public.settings
  where chamber_id is null and key = 'retention'
  limit 1;

  v_break_days := greatest(1, coalesce((v_retention ->> 'break_history_days')::integer, 90));
  v_hourly_days := greatest(1, coalesce((v_retention ->> 'hourly_counts_days')::integer, 90));
  v_log_days := greatest(1, coalesce((v_retention ->> 'action_log_days')::integer, 14));

  delete from public.events
  where created_at < now() - make_interval(days => v_log_days);
  get diagnostics v_deleted_events = row_count;

  delete from public.hourly_counts
  where created_at < now() - make_interval(days => v_hourly_days);
  get diagnostics v_deleted_hourly = row_count;

  delete from public.assignments
  where created_at < now() - make_interval(days => v_break_days);
  get diagnostics v_deleted_assignments = row_count;

  return jsonb_build_object(
    'deleted_events', v_deleted_events,
    'deleted_hourly_counts', v_deleted_hourly,
    'deleted_assignments', v_deleted_assignments,
    'retention_days', jsonb_build_object(
      'action_log_days', v_log_days,
      'hourly_counts_days', v_hourly_days,
      'break_history_days', v_break_days
    )
  );
end;
$$;

-- Optional daily retention job if pg_cron is enabled on Supabase:
-- select cron.schedule(
--   'warehouse-retention-purge',
--   '30 5 * * *',
--   $$ select public.purge_expired_data(); $$
-- );
