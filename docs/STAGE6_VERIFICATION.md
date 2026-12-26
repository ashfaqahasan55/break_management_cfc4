# Stage 6 Verification Checklist

Run these checks with fictional data (`TEST001`…) before moving to Stage 7 deployment preparation.

## 1. Automated simulated nights (20 / 50 / 90 per chamber)
Run:
```bash
npm test
```
Verifies:
- Balanced 20, 50, and 90 person chambers (`Chill` & `Ambient` separately)
- `infill` excluded from break balancing; `main + infill = total`
- `10pm` starters left unassigned for manager choice
- Late arrivals receive paired future slots without moving assigned staff
- Live status counts always sum to the exact chamber total

## 2. Two-device concurrency & idempotency check
1. Open `/live` (or `/planner`) on two browser tabs / devices signed in as managers.
2. Tap **Started** (or change break) on the **same person** on both devices at the same time.
3. Expected result: the first tap succeeds (`version` increments); the second tap returns `"Updated on another device. Refreshing…"` instead of silently overwriting.
4. Re-sending a repeated `request_id` is ignored by Postgres (`events.request_id` unique constraint).

## 3. Chamber permission & RLS check
1. Create a test manager user with permissions ONLY in `Chill`.
2. Confirm they can view/edit `Chill` and receive a permission error when attempting to read or mutate `Ambient` directly.
3. Confirm a manager without `manage_requirements` cannot create or delete rows in `requirements`.
4. Confirm a manager without `manage_settings` cannot call `update_setting` or `purge_expired_data`.

## 4. Toilet privacy check
1. Mark a fictional user OUT and BACK on `/toilet`.
2. Check `/reports` → **Action Log** and query `public.events` — confirm zero toilet visit rows exist.
3. Call `select public.close_shift('<shift_id>');` and confirm `public.toilet_visits` rows for that shift are deleted (`0` remaining).

## 5. Backup & restore drill
1. Take a manual backup from Supabase Dashboard (**Database → Backups**) or `pg_dump`.
2. Restore into a staging/test project.
3. Confirm `chambers`, `shifts`, `shift_members`, `break_slots`, `assignments`, `hourly_counts`, and `settings` match the source counts.
