-- Stage 2: Row-Level Security policies and transactional, version-checked RPCs
-- All mutations go through database functions that:
--   1. Check chamber permission for the active manager
--   2. Check `version` on updates/deletes (optimistic concurrency)
--   3. Ignore repeated `request_id` (idempotent retries)
--   4. Write the state change and `events` audit row together in one transaction

-- ---------------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------------
create or replace function public.current_manager_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select m.id
  from public.managers m
  where m.auth_user_id = auth.uid()
    and m.active = true
  limit 1;
$$;

create or replace function public.has_permission(p_permission text, p_chamber_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.managers m
    join public.manager_permissions mp on mp.manager_id = m.id
    where m.auth_user_id = auth.uid()
      and m.active = true
      and mp.chamber_id = p_chamber_id
      and mp.permission = p_permission
  );
$$;

create or replace function public.has_any_chamber_permission(p_permission text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.managers m
    join public.manager_permissions mp on mp.manager_id = m.id
    where m.auth_user_id = auth.uid()
      and m.active = true
      and mp.permission = p_permission
  );
$$;

create or replace function public.get_effective_settings(p_chamber_id uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with global_s as (
    select key, value
    from public.settings
    where chamber_id is null
  ),
  chamber_s as (
    select key, value
    from public.settings
    where p_chamber_id is not null
      and chamber_id = p_chamber_id
  ),
  merged as (
    select g.key, coalesce(c.value, g.value) as value
    from global_s g
    left join chamber_s c on c.key = g.key
    union
    select c.key, c.value
    from chamber_s c
    where not exists (select 1 from global_s g where g.key = c.key)
  )
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  from merged;
$$;

-- ---------------------------------------------------------------------------
-- Enable RLS on EVERY table
-- ---------------------------------------------------------------------------
alter table public.chambers enable row level security;
alter table public.managers enable row level security;
alter table public.manager_permissions enable row level security;
alter table public.employees enable row level security;
alter table public.shifts enable row level security;
alter table public.shift_members enable row level security;
alter table public.events enable row level security;
alter table public.settings enable row level security;

-- Chambers: managers can see chambers they have at least one permission for
create policy chambers_select on public.chambers
  for select to authenticated
  using (
    exists (
      select 1
      from public.manager_permissions mp
      join public.managers m on m.id = mp.manager_id
      where m.auth_user_id = auth.uid()
        and m.active = true
        and mp.chamber_id = chambers.id
    )
  );

-- Managers: active managers can read active manager directory
create policy managers_select on public.managers
  for select to authenticated
  using (public.current_manager_id() is not null);

-- Manager permissions: a manager can read their own permissions (or settings managers can read chamber perms)
create policy manager_permissions_select on public.manager_permissions
  for select to authenticated
  using (
    manager_id = public.current_manager_id()
    or public.has_permission('manage_settings', chamber_id)
  );

-- Employees: scoped by home_chamber_id permission
create policy employees_select on public.employees
  for select to authenticated
  using (public.has_permission('view_shift', home_chamber_id));

create policy employees_insert on public.employees
  for insert to authenticated
  with check (public.has_permission('manage_shift', home_chamber_id));

create policy employees_update on public.employees
  for update to authenticated
  using (public.has_permission('manage_shift', home_chamber_id))
  with check (public.has_permission('manage_shift', home_chamber_id));

-- Shifts: any active manager with view_shift in at least one chamber can read shifts
create policy shifts_select on public.shifts
  for select to authenticated
  using (public.has_any_chamber_permission('view_shift'));

create policy shifts_insert on public.shifts
  for insert to authenticated
  with check (public.has_any_chamber_permission('manage_shift'));

create policy shifts_update on public.shifts
  for update to authenticated
  using (public.has_any_chamber_permission('manage_shift'))
  with check (public.has_any_chamber_permission('manage_shift'));

-- Shift members: scoped by chamber permission
create policy shift_members_select on public.shift_members
  for select to authenticated
  using (public.has_permission('view_shift', chamber_id));

create policy shift_members_insert on public.shift_members
  for insert to authenticated
  with check (public.has_permission('manage_shift', chamber_id));

create policy shift_members_update on public.shift_members
  for update to authenticated
  using (public.has_permission('manage_shift', chamber_id))
  with check (public.has_permission('manage_shift', chamber_id));

create policy shift_members_delete on public.shift_members
  for delete to authenticated
  using (public.has_permission('manage_shift', chamber_id));

-- Events: read scoped to active managers; writes happen via RPCs (security definer)
create policy events_select on public.events
  for select to authenticated
  using (
    public.has_any_chamber_permission('view_shift')
    and (
      shift_member_id is null
      or exists (
        select 1
        from public.shift_members sm
        where sm.id = events.shift_member_id
          and public.has_permission('view_shift', sm.chamber_id)
      )
    )
  );

-- Settings: readable by active managers in matching chamber (or global); editable with manage_settings
create policy settings_select on public.settings
  for select to authenticated
  using (
    (chamber_id is null and public.has_any_chamber_permission('view_shift'))
    or (chamber_id is not null and public.has_permission('view_shift', chamber_id))
  );

create policy settings_write on public.settings
  for all to authenticated
  using (
    (chamber_id is null and public.has_any_chamber_permission('manage_settings'))
    or (chamber_id is not null and public.has_permission('manage_settings', chamber_id))
  )
  with check (
    (chamber_id is null and public.has_any_chamber_permission('manage_settings'))
    or (chamber_id is not null and public.has_permission('manage_settings', chamber_id))
  );

-- ---------------------------------------------------------------------------
-- Helper: ensure an active shift exists for shift_date (copies settings snapshot)
-- ---------------------------------------------------------------------------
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
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
begin
  if v_manager_id is null or not public.has_any_chamber_permission('view_shift') then
    raise exception 'Permission denied' using errcode = '42501';
  end if;

  select * into v_shift
  from public.shifts
  where shift_date = p_shift_date;

  if found then
    return v_shift;
  end if;

  if not public.has_any_chamber_permission('manage_shift') then
    raise exception 'Permission denied to create shift' using errcode = '42501';
  end if;

  insert into public.shifts (shift_date, state, settings)
  values (p_shift_date, 'draft', public.get_effective_settings(null))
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
      'Created shift from Shift Setup',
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

-- ---------------------------------------------------------------------------
-- Helper: validate shift_type against shift settings snapshot
-- ---------------------------------------------------------------------------
create or replace function public.is_valid_shift_type(p_shift_settings jsonb, p_shift_type text)
returns boolean
language sql
immutable
as $$
  select case
    when p_shift_settings ? 'shift_types'
      and jsonb_typeof(p_shift_settings -> 'shift_types') = 'array'
    then exists (
      select 1
      from jsonb_array_elements(p_shift_settings -> 'shift_types') elem
      where elem ->> 'key' = p_shift_type
    )
    else p_shift_type in ('6pm', '8pm', '10pm', 'infill')
  end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: add_shift_member (single manual entry or barcode scan)
-- ---------------------------------------------------------------------------
create or replace function public.add_shift_member(
  p_shift_id uuid,
  p_username text,
  p_chamber_id uuid,
  p_shift_type text,
  p_arrived boolean default false,
  p_display_name text default null,
  p_create_employee boolean default true,
  p_request_id text default null,
  p_reason text default null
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

  -- Idempotency check: ignore repeated request_id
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

  -- Look up or create employee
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

  -- Check duplicate on this shift
  select * into v_member
  from public.shift_members
  where shift_id = p_shift_id
    and employee_id = v_employee.id;

  if found then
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
    shift_type,
    arrived_at,
    version
  )
  values (
    p_shift_id,
    v_employee.id,
    p_chamber_id,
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

-- ---------------------------------------------------------------------------
-- RPC: bulk_add_shift_members (paste import in one transaction)
-- ---------------------------------------------------------------------------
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
      p_arrived := coalesce((v_item ->> 'arrived')::boolean, false),
      p_display_name := v_item ->> 'display_name',
      p_create_employee := p_create_employees,
      p_request_id := v_base_req || ':' || v_idx::text,
      p_reason := 'Bulk paste import'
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

-- ---------------------------------------------------------------------------
-- RPC: update_shift_member (version-checked, atomic event write)
-- ---------------------------------------------------------------------------
create or replace function public.update_shift_member(
  p_shift_member_id uuid,
  p_expected_version integer,
  p_shift_type text default null,
  p_chamber_id uuid default null,
  p_station text default null,
  p_clear_station boolean default false,
  p_arrived_at timestamptz default null,
  p_clear_arrived boolean default false,
  p_gone_at timestamptz default null,
  p_clear_gone boolean default false,
  p_reason text default null,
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
  v_old public.shift_members;
  v_new public.shift_members;
  v_shift public.shifts;
  v_existing_event public.events;
  v_target_chamber uuid;
  v_target_shift_type text;
begin
  -- Idempotency check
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

  select * into v_old
  from public.shift_members
  where id = p_shift_member_id
  for update;

  if not found then
    raise exception 'Shift member not found' using errcode = 'P0002';
  end if;

  v_target_chamber := coalesce(p_chamber_id, v_old.chamber_id);
  if v_manager_id is null or not public.has_permission('manage_shift', v_old.chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if v_old.version <> p_expected_version then
    return jsonb_build_object(
      'status', 'conflict',
      'message', 'This record was updated on another device. Refresh and try again.',
      'current_version', v_old.version,
      'member', to_jsonb(v_old)
    );
  end if;

  select * into v_shift from public.shifts where id = v_old.shift_id;
  v_target_shift_type := lower(trim(coalesce(p_shift_type, v_old.shift_type)));

  if not public.is_valid_shift_type(v_shift.settings, v_target_shift_type) then
    return jsonb_build_object('status', 'invalid', 'message', 'Invalid shift type: ' || v_target_shift_type);
  end if;

  update public.shift_members
  set
    shift_type = v_target_shift_type,
    chamber_id = v_target_chamber,
    station = case
      when p_clear_station then null
      when p_station is not null then nullif(trim(p_station), '')
      else station
    end,
    arrived_at = case
      when p_clear_arrived then null
      when p_arrived_at is not null then p_arrived_at
      else arrived_at
    end,
    gone_at = case
      when p_clear_gone then null
      when p_gone_at is not null then p_gone_at
      else gone_at
    end,
    version = version + 1
  where id = p_shift_member_id
  returning * into v_new;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    v_new.id,
    v_manager_id,
    'member_updated',
    to_jsonb(v_old),
    to_jsonb(v_new),
    nullif(trim(p_reason), ''),
    v_req_id
  );

  return jsonb_build_object(
    'status', 'updated',
    'member', to_jsonb(v_new)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: remove_shift_member (version-checked, writes event before deleting)
-- ---------------------------------------------------------------------------
create or replace function public.remove_shift_member(
  p_shift_member_id uuid,
  p_expected_version integer,
  p_reason text default null,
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
  v_old public.shift_members;
  v_existing_event public.events;
begin
  select * into v_existing_event
  from public.events
  where request_id = v_req_id;

  if found then
    return jsonb_build_object('status', 'idempotent_replay', 'event_id', v_existing_event.id);
  end if;

  select * into v_old
  from public.shift_members
  where id = p_shift_member_id
  for update;

  if not found then
    raise exception 'Shift member not found' using errcode = 'P0002';
  end if;

  if v_manager_id is null or not public.has_permission('manage_shift', v_old.chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if v_old.version <> p_expected_version then
    return jsonb_build_object(
      'status', 'conflict',
      'message', 'This record was updated on another device. Refresh and try again.',
      'current_version', v_old.version
    );
  end if;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_manager_id,
    'member_removed',
    to_jsonb(v_old),
    null,
    coalesce(nullif(trim(p_reason), ''), 'Removed from shift'),
    v_req_id
  );

  delete from public.shift_members where id = p_shift_member_id;

  return jsonb_build_object('status', 'removed', 'id', p_shift_member_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: upsert_employee (create or update staff profile)
-- ---------------------------------------------------------------------------
create or replace function public.upsert_employee(
  p_username text,
  p_home_chamber_id uuid,
  p_display_name text default null,
  p_active boolean default true,
  p_employee_id uuid default null
)
returns public.employees
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text := upper(trim(coalesce(p_username, '')));
  v_employee public.employees;
begin
  if not public.has_permission('manage_shift', p_home_chamber_id) then
    raise exception 'Permission denied for this chamber' using errcode = '42501';
  end if;

  if v_username = '' then
    raise exception 'Username is required' using errcode = '22023';
  end if;

  if p_employee_id is not null then
    update public.employees
    set
      username = v_username,
      display_name = nullif(trim(p_display_name), ''),
      home_chamber_id = p_home_chamber_id,
      active = p_active
    where id = p_employee_id
    returning * into v_employee;

    if not found then
      raise exception 'Employee not found' using errcode = 'P0002';
    end if;
    return v_employee;
  end if;

  insert into public.employees (username, display_name, home_chamber_id, active)
  values (v_username, nullif(trim(p_display_name), ''), p_home_chamber_id, p_active)
  returning * into v_employee;

  return v_employee;
end;
$$;
