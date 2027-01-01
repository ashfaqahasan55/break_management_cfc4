-- Admin-only Manager & Permissions RPCs
-- Strictly requires `manage_settings` permission (Owner / authorised admins only).
-- Prevents self-lockout: you cannot deactivate yourself or remove your own
-- `manage_settings` permission.

-- ---------------------------------------------------------------------------
-- 1. RPC: list_managers_admin
-- ---------------------------------------------------------------------------
create or replace function public.list_managers_admin()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_manager_id uuid := public.current_manager_id();
  v_result jsonb;
begin
  if v_manager_id is null or not public.has_any_chamber_permission('manage_settings') then
    raise exception 'Requires manage_settings permission' using errcode = '42501';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'auth_user_id', m.auth_user_id,
        'email', u.email,
        'display_name', m.display_name,
        'active', m.active,
        'created_at', m.created_at,
        'is_self', (m.id = v_manager_id),
        'permissions', coalesce(
          (
            select jsonb_agg(
              jsonb_build_object(
                'chamber_id', mp.chamber_id,
                'permission', mp.permission
              )
              order by mp.chamber_id, mp.permission
            )
            from public.manager_permissions mp
            where mp.manager_id = m.id
          ),
          '[]'::jsonb
        )
      )
      order by m.active desc, m.display_name asc
    ),
    '[]'::jsonb
  )
  into v_result
  from public.managers m
  left join auth.users u on u.id = m.auth_user_id;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. RPC: upsert_manager_by_email
--    Links an existing Supabase Auth user (created in Dashboard -> Auth -> Users)
--    to public.managers and assigns initial chamber permissions.
-- ---------------------------------------------------------------------------
create or replace function public.upsert_manager_by_email(
  p_email text,
  p_display_name text,
  p_chamber_permissions jsonb,
  p_request_id text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := public.current_manager_id();
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := trim(coalesce(p_display_name, ''));
  v_auth_user_id uuid;
  v_target_manager_id uuid;
  v_item jsonb;
  v_chamber_id uuid;
  v_perm text;
  v_allowed_perms text[] := array[
    'view_shift',
    'manage_shift',
    'manage_requirements',
    'manage_settings',
    'view_reports'
  ];
begin
  if v_actor_id is null or not public.has_any_chamber_permission('manage_settings') then
    raise exception 'Requires manage_settings permission' using errcode = '42501';
  end if;

  if v_email = '' then
    raise exception 'Email address is required' using errcode = '22023';
  end if;

  if v_name = '' then
    raise exception 'Display name is required' using errcode = '22023';
  end if;

  select u.id into v_auth_user_id
  from auth.users u
  where lower(u.email) = v_email
  limit 1;

  if v_auth_user_id is null then
    raise exception 'No Supabase Auth account found for "%". Create the user first in Supabase Dashboard -> Authentication -> Users.', v_email
      using errcode = 'P0002';
  end if;

  insert into public.managers (auth_user_id, display_name, active)
  values (v_auth_user_id, v_name, true)
  on conflict (auth_user_id)
  do update set
    display_name = excluded.display_name,
    active = true
  returning id into v_target_manager_id;

  if jsonb_typeof(coalesce(p_chamber_permissions, '[]'::jsonb)) = 'array' then
    for v_item in select * from jsonb_array_elements(coalesce(p_chamber_permissions, '[]'::jsonb))
    loop
      v_chamber_id := (v_item ->> 'chamber_id')::uuid;
      v_perm := v_item ->> 'permission';
      if v_perm is null or not (v_perm = any(v_allowed_perms)) then
        raise exception 'Invalid permission: %', coalesce(v_perm, 'null') using errcode = '22023';
      end if;
      insert into public.manager_permissions (manager_id, chamber_id, permission)
      values (v_target_manager_id, v_chamber_id, v_perm)
      on conflict (manager_id, permission, chamber_id) do nothing;
    end loop;
  end if;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_actor_id,
    'manager_upserted',
    null,
    jsonb_build_object(
      'target_manager_id', v_target_manager_id,
      'email', v_email,
      'display_name', v_name,
      'permissions', coalesce(p_chamber_permissions, '[]'::jsonb)
    ),
    'Added or updated manager: ' || v_name,
    v_req_id
  )
  on conflict (request_id) do nothing;

  return v_target_manager_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. RPC: set_manager_active
-- ---------------------------------------------------------------------------
create or replace function public.set_manager_active(
  p_manager_id uuid,
  p_active boolean,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := public.current_manager_id();
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_old_active boolean;
  v_display_name text;
begin
  if v_actor_id is null or not public.has_any_chamber_permission('manage_settings') then
    raise exception 'Requires manage_settings permission' using errcode = '42501';
  end if;

  if p_manager_id = v_actor_id and not p_active then
    raise exception 'You cannot deactivate your own account.' using errcode = '22023';
  end if;

  select active, display_name into v_old_active, v_display_name
  from public.managers
  where id = p_manager_id;

  if not found then
    raise exception 'Manager not found' using errcode = 'P0002';
  end if;

  update public.managers
  set active = p_active
  where id = p_manager_id;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_actor_id,
    'manager_active_changed',
    jsonb_build_object('target_manager_id', p_manager_id, 'active', v_old_active),
    jsonb_build_object('target_manager_id', p_manager_id, 'active', p_active),
    case when p_active then 'Reactivated manager: ' else 'Deactivated manager: ' end || v_display_name,
    v_req_id
  )
  on conflict (request_id) do nothing;

  return jsonb_build_object('id', p_manager_id, 'active', p_active);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. RPC: set_manager_permissions
--    Atomically updates a manager's display name and full permission matrix.
-- ---------------------------------------------------------------------------
create or replace function public.set_manager_permissions(
  p_manager_id uuid,
  p_display_name text,
  p_chamber_permissions jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := public.current_manager_id();
  v_req_id text := coalesce(nullif(trim(p_request_id), ''), gen_random_uuid()::text);
  v_name text := trim(coalesce(p_display_name, ''));
  v_old_perms jsonb;
  v_new_perms jsonb := coalesce(p_chamber_permissions, '[]'::jsonb);
  v_item jsonb;
  v_chamber_id uuid;
  v_perm text;
  v_keeps_settings boolean := false;
  v_allowed_perms text[] := array[
    'view_shift',
    'manage_shift',
    'manage_requirements',
    'manage_settings',
    'view_reports'
  ];
begin
  if v_actor_id is null or not public.has_any_chamber_permission('manage_settings') then
    raise exception 'Requires manage_settings permission' using errcode = '42501';
  end if;

  if jsonb_typeof(v_new_perms) <> 'array' then
    raise exception 'Permissions payload must be an array' using errcode = '22023';
  end if;

  if not exists (select 1 from public.managers where id = p_manager_id) then
    raise exception 'Manager not found' using errcode = 'P0002';
  end if;

  for v_item in select * from jsonb_array_elements(v_new_perms)
  loop
    v_chamber_id := (v_item ->> 'chamber_id')::uuid;
    v_perm := v_item ->> 'permission';
    if v_perm is null or not (v_perm = any(v_allowed_perms)) then
      raise exception 'Invalid permission: %', coalesce(v_perm, 'null') using errcode = '22023';
    end if;
    if v_perm = 'manage_settings' then
      v_keeps_settings := true;
    end if;
  end loop;

  if p_manager_id = v_actor_id and not v_keeps_settings then
    raise exception 'You cannot remove your own manage_settings permission.' using errcode = '22023';
  end if;

  select coalesce(
    jsonb_agg(jsonb_build_object('chamber_id', mp.chamber_id, 'permission', mp.permission)),
    '[]'::jsonb
  )
  into v_old_perms
  from public.manager_permissions mp
  where mp.manager_id = p_manager_id;

  if v_name <> '' then
    update public.managers
    set display_name = v_name
    where id = p_manager_id;
  end if;

  delete from public.manager_permissions
  where manager_id = p_manager_id;

  for v_item in select * from jsonb_array_elements(v_new_perms)
  loop
    insert into public.manager_permissions (manager_id, chamber_id, permission)
    values (p_manager_id, (v_item ->> 'chamber_id')::uuid, v_item ->> 'permission')
    on conflict (manager_id, permission, chamber_id) do nothing;
  end loop;

  insert into public.events (shift_member_id, manager_id, type, old, new, reason, request_id)
  values (
    null,
    v_actor_id,
    'manager_permissions_updated',
    jsonb_build_object('target_manager_id', p_manager_id, 'permissions', v_old_perms),
    jsonb_build_object('target_manager_id', p_manager_id, 'permissions', v_new_perms),
    'Updated permissions for manager ' || coalesce(nullif(v_name, ''), p_manager_id::text),
    v_req_id
  )
  on conflict (request_id) do nothing;

  return jsonb_build_object('id', p_manager_id, 'permissions', v_new_perms);
end;
$$;

-- Restrict RPC execution to authenticated users only (functions still enforce manage_settings).
revoke execute on function public.list_managers_admin() from public, anon;
grant execute on function public.list_managers_admin() to authenticated;

revoke execute on function public.upsert_manager_by_email(text, text, jsonb, text) from public, anon;
grant execute on function public.upsert_manager_by_email(text, text, jsonb, text) to authenticated;

revoke execute on function public.set_manager_active(uuid, boolean, text) from public, anon;
grant execute on function public.set_manager_active(uuid, boolean, text) to authenticated;

revoke execute on function public.set_manager_permissions(uuid, text, jsonb, text) from public, anon;
grant execute on function public.set_manager_permissions(uuid, text, jsonb, text) to authenticated;
