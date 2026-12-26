-- Stage 2 Seed Data (FICTIONAL DATA ONLY — TEST001..TEST030)
-- Safe to run multiple times (idempotent).

-- 1. Chambers
insert into public.chambers (name)
values ('Chill'), ('Ambient')
on conflict (name) do nothing;

-- 2. Default global settings (copied into each shift's `settings` jsonb snapshot)
insert into public.settings (chamber_id, key, value)
values
  (null, 'shift_types', '[
    {"key": "6pm",    "label": "6PM",    "start_time": "18:00", "break_count": 2, "break_minutes": 40, "default_arrived": false, "counts_in_balance": true},
    {"key": "8pm",    "label": "8PM",    "start_time": "20:00", "break_count": 2, "break_minutes": 40, "default_arrived": false, "counts_in_balance": true, "preferred_positions": [4, 5]},
    {"key": "10pm",   "label": "10PM",   "start_time": "22:00", "break_count": 1, "break_minutes": 50, "default_arrived": false, "counts_in_balance": true, "allowed_second_positions": [4, 5]},
    {"key": "infill", "label": "Infill", "start_time": "21:00", "break_count": 1, "break_minutes": 40, "break_time": "00:20", "end_time": "04:30", "default_arrived": false, "counts_in_balance": false}
  ]'::jsonb),
  (null, 'first_break_slots', '["21:00","21:40","22:20","23:00","23:40"]'::jsonb),
  (null, 'second_break_slots', '["01:00","01:40","02:20","03:00","03:40"]'::jsonb),
  (null, 'max_slot_diff', '2'::jsonb),
  (null, 'friend_group_max_size', '4'::jsonb),
  (null, 'late_grace_minutes', '15'::jsonb),
  (null, 'snooze_minutes', '15'::jsonb),
  (null, 'burden_weights', '{"1": 2, "2": 1, "3": 0, "4": 0, "5": 0, "half_life_shifts": 4}'::jsonb),
  (null, 'retention', '{"break_history_days": 90, "hourly_counts_days": 90, "action_log_days": 14}'::jsonb),
  (null, 'auto_allocation_enabled', 'false'::jsonb),
  (null, 'permissions_catalog', '["view_shift","manage_shift","manage_requirements","manage_settings","view_reports"]'::jsonb)
on conflict (key) where chamber_id is null
do update set value = excluded.value;

-- 3. Fictional employees (TEST001..TEST015 in Chill, TEST016..TEST030 in Ambient)
with chill as (select id from public.chambers where name = 'Chill' limit 1),
     ambient as (select id from public.chambers where name = 'Ambient' limit 1),
     nums as (select generate_series(1, 30) as n)
insert into public.employees (username, display_name, home_chamber_id, active)
select
  'TEST' || lpad(n::text, 3, '0'),
  'Fictional Picker ' || lpad(n::text, 3, '0'),
  case when n <= 15 then (select id from chill) else (select id from ambient) end,
  true
from nums
on conflict (username) do nothing;

-- 4. Provisioning your first manager account (manual step after creating a user in Supabase Auth):
-- Replace YOUR_AUTH_USER_UUID and run in the SQL Editor:
--
-- with m as (
--   insert into public.managers (auth_user_id, display_name, active)
--   values ('YOUR_AUTH_USER_UUID', 'Area Manager 1', true)
--   on conflict (auth_user_id) do update set active = true
--   returning id
-- )
-- insert into public.manager_permissions (manager_id, permission, chamber_id)
-- select m.id, p.permission, c.id
-- from m
-- cross join public.chambers c
-- cross join unnest(array['view_shift','manage_shift','manage_requirements','manage_settings','view_reports']) as p(permission)
-- on conflict do nothing;
