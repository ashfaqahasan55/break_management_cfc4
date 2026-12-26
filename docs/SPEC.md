# Build brief: warehouse break planner

You are building a web app for Area Managers on a warehouse picking night shift. Save this file as `docs/SPEC.md` and treat it as the source of truth.

## How to work
- Build one stage at a time. Show a plan first, then code, tests and plain-English run steps. Stop and wait for my approval after each stage.
- Use fictional data only (TEST001 and so on).
- Stack: Next.js, TypeScript, Tailwind, Supabase (Postgres, Auth, Realtime, London region). Keep business rules in plain, tested TypeScript and SQL so hosting can change.
- Never commit secrets. If a rule is unclear or contradictory, ask. Do not guess.

## Final rules

### Shifts and slots
- Chambers: Chill and Ambient, planned and counted separately, about 90 people each.
- First breaks: 21:00, 21:40, 22:20, 23:00, 23:40. Second breaks: 01:00, 01:40, 02:20, 03:00, 03:40.
- 6PM starters: two 40-minute breaks. 8PM starters: two by default, prefer 23:00 or 23:40.
- 10PM starters: one 50-minute break, manager picks 03:00 or 03:40. Never auto-assign it.
- A manager can set any person's shift type regardless of arrival time.
- 8PM and 10PM starters are loaded before arrival as Expected.
- First and second breaks share the same position. A manager can override; record it.
- Use Europe/London with timestamps, and one Delivery Date (DD) for the whole night: DD is the next day after the 18:00 start (e.g. a shift starting 18:00 on 25 Dec is DD 26 Dec, matching paper and roster). On clock-change nights, warn and let the manager edit that night's times.

### Allocation (manual by default; auto-allocation toggleable in Settings)
- By default, `auto_allocation_enabled` is **false**: managers walk station-to-station, search by station or username, and manually assign each picker's break slot (pairing 1st and 2nd break by default; overrideable).
- When `auto_allocation_enabled` is turned **on** in Settings, the repeatable auto-allocation engine applies these rules with a reason shown for each choice:
1. In each half, every slot stays within 2 of that half's five-slot average. If impossible, ask the manager. Balance both halves together, counting 10PM starters in slots 4 and 5 of the second half.
2. Order: fixed requirements, friend groups (maximum 4), 8PM preferences, people who like unpopular slots, everyone else by fairness, then improving swaps.
3. Fixed requirements beat friend groups. Ask before breaking the limit or splitting a group. Store no medical reason. Friend groups never automatically change anyone in another chamber; if a friend is in the same chamber, only show a suggestion badge naming the friend and their slot.
- Station updates come from manual paste/entry. Support the 3-column Google Sheet format (`username`, `note` [optional], `station` e.g. `AZ02B04 (Left)`), skipping blank unmanned rows. Keep original `station` and record updates in `new_station` via an "Update Stations" diff-preview button (built in Stage 4).
4. People who prefer 21:00 or 21:40 get it every night unless oversubscribed, then rotate.
5. Burden: 21:00 = 2, 21:40 = 1 (0 if preferred). Weight halves every 4 shifts worked. Lowest burden gets the less popular slots.
6. Late arrivals get a suggested future slot for approval. Never move anyone already assigned. A late 6PM starter still gets two paired breaks.
7. Leaving early frees their future slots. Swaps of two or more people happen in one transaction.

### Live status
- Exactly one status per person: Expected, Late, Picking, Break due, On break, Due back, Toilet, Gone home. Counts add up to the total.
- Never assume a break started or ended. Break due and Due back are calculated from times and confirmed actions.
- Late means expected but not arrived 15 minutes after shift start.
- Break due counts as still working until departure is confirmed. If not started 40 minutes after the slot, flag it for a new time.
- One-tap actions: Started, Back, Still picking, Still out, Move station, Move chamber, Gone home, Change break, Undo. Bulk Started and Back.
- "Still picking" and "Still out" record a check and snooze the alert.
- Station and chamber moves keep break assignments. Warn on a station clash or an overloaded slot in the new chamber.

### Infill staff and hourly headcount
- Shift type Infill: usually 10-15 people, arriving 21:00 to cover breaks. Load by paste or scan.
- One break at 00:20 (40 minutes, configurable). Leave at 04:30 unless a manager records overtime with a new end time.
- Not part of the Google Sheet headcount and not counted in break slot balancing. Always show main staff, infill and total separately.
- Same live statuses as everyone else. Never mark them gone automatically; after their end time, flag them for confirmation.
- Hourly page: from 21:00 to the end of the last shift, show picking, on break, toilet and total present, split into main and infill. Save a snapshot each hour on the database server, even if no screen is open. A manager can confirm or correct it; keep both values and show unconfirmed hours clearly.
- Add an `hourly_counts` table: shift_id, chamber_id, hour_at, staff_group (main, infill), counts jsonb, confirmed_counts jsonb null, confirmed_by, confirmed_at; unique on shift, chamber, hour and group. Keep 3 months. Do not include per-person toilet data.
- Infill start, break, length and end times are editable settings.
- Build this in Stage 4. Include `infill` as a shift type from Stage 2.

### Toilet page
- Mark out and back with one scan or tap. Starting a break or going home closes the visit.
- No per-person counts, rankings, reports or overtime alerts. Do not write visits to the action log. Delete them when the shift closes. This is not a setting.

### Retention and settings
- Break history (slot, actual start and return): 3 months.
- Manager action log: 2 weeks. Purge both automatically.
- An Administration screen must let authorised managers change: retention periods, slot times, break lengths, slot difference, shift types, 8PM preferences, late grace, snooze, friend group size, burden weights and permissions. Do not hardcode these.
- Settings changes apply to future shifts; each shift keeps a copy of the settings it used.

## Database
All tables have a uuid `id` and `created_at`.

| Table | Columns and constraints |
|---|---|
| chambers | name unique |
| managers | auth_user_id unique, display_name, active |
| manager_permissions | manager_id, permission, chamber_id |
| employees | username citext unique, display_name null, home_chamber_id, active |
| preferences | employee_id unique, first_position 1-5 null, second_position 1-5 null |
| requirements | employee_id, position 1-5, approved_by, expires_on |
| friend_groups / friend_group_members | name, shift_id null if permanent / group_id, employee_id, unique pair |
| shifts | shift_date unique, state (draft, live, closed), settings jsonb |
| shift_members | shift_id, employee_id (unique pair), chamber_id, station, shift_type, arrived_at, gone_at, version int |
| break_slots | shift_id, chamber_id, break_no 1-2, position 1-5, starts_at, minutes |
| assignments | shift_member_id, break_no (unique pair), slot_id, minutes, source (auto, fixed, manual), started_at, returned_at |
| toilet_visits | shift_member_id, out_at, back_at; one open visit per person |
| events | shift_member_id, manager_id, type, old jsonb, new jsonb, reason, request_id unique |
| settings | chamber_id null, key, value jsonb |

- Row-level security on every table, scoped by chamber permission. All managers start with all permissions; fixed requirements have their own permission.
- Changes go through database functions that check `version`, write the change and event together, and ignore a repeated `request_id`.
- A chamber transfer may be sent by one manager; the receiving chamber gets an alert.

## Screens
Live (home), Toilet, Shift setup, Break planner, Staff profiles, Reports, Settings. Large buttons, clear status text as well as colour, works on laptop, tablet and phone. A barcode scanner types like a keyboard: accept Enter or Tab, keep focus, and sound differently for success, duplicate and unknown. Show an offline banner, never show an unsaved tap as saved, and offer a printable plan.

## Stages
2. Login, chambers, fictional staff, manual entry, paste and scan.
3. Allocation engine with automated tests, then planner screen.
4. Live status, toilet page, stations, transfers, headcounts.
5. Action log, retention purge, reports, settings screen.
6. Simulated nights with 20, 50 and 90 people per chamber, late and missing staff, two devices tapping at once, permission tests, backup restore.
7. Deployment preparation only, after written company approval.

**Start now with Stage 2 only.** First list your plan and any questions, and wait. or come up with best efficeint approach if you think so.
