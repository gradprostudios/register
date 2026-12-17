-- READ-ONLY. Run in the Supabase SQL Editor on LIVE (rkxuwluybpynxvguhqpn). Changes nothing.
-- One row per student whose pictorial is still 'booked' but its time has passed (missed or today).
-- The "blocker" column says why that student can't pick a new schedule in the portal right now.
-- Send the result as Export > CSV.

with fx as (
  select bool_or(p.proname = '_student_active_booking'
                 and pg_get_functiondef(p.oid) ilike '%Asia/Manila%') as sql_applied
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
), b as (
  select bk.id, bk.username, bk.school as booking_school, trim(c."School") as profile_school,
         t.slot_start,
         (t.slot_start at time zone 'Asia/Manila')::date as pictorial_day,
         (now() at time zone 'Asia/Manila')::date as today,
         s.is_enabled, s.lock_changes,
         (select count(*) from time_slots x
           where x.school = bk.school and not x.is_closed and x.slot_start > now()
             and x.booked_count < x.capacity) as open_slots,
         (select h.status from hmu_bookings h where h.username = bk.username
           order by h.updated_at desc limit 1) as hmu_status,
         (select r.status from reschedule_requests r where r.username = bk.username
           order by r.created_at desc limit 1) as last_request
    from slot_bookings bk
    join time_slots t on t.id = bk.slot_id
    left join "Clients" c on c."Username" = bk.username
    left join slot_settings s on s.school = bk.school
   where bk.status = 'booked' and t.slot_start <= now()
)
select b.username, b.booking_school, b.pictorial_day, b.today - b.pictorial_day as days_ago,
       b.is_enabled, b.lock_changes, b.open_slots, b.hmu_status, b.last_request,
       case
         when not fx.sql_applied                      then 'SQL 20261216 not run yet'
         when b.pictorial_day >= b.today              then 'pictorial is today: button shows tomorrow'
         when coalesce(b.lock_changes, false)         then 'school is locked (Lock schedules)'
         when not coalesce(b.is_enabled, false)       then 'booking turned off for the school'
         when lower(coalesce(b.profile_school, '')) <> lower(trim(b.booking_school))
                                                      then 'profile school differs from booking school'
         when b.open_slots = 0                        then 'no open future slots'
         else 'OK: Reschedule should work'
       end as blocker
  from b cross join fx
 order by blocker, b.booking_school, b.pictorial_day, b.username;
