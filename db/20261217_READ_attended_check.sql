-- READ-ONLY. Run in the Supabase SQL Editor on LIVE (rkxuwluybpynxvguhqpn). Changes nothing.
-- Did the "booked but past" AdDU students really miss their pictorial, or did they come and the
-- booking was just never marked completed? Per pictorial day: how many are completed, how many are
-- still booked, and how many of those still-booked students already have pictures in "Clients".
-- Also lists the students whose profile school differs from their booking school.
-- Send the result as Export > CSV.

with past as (
  select bk.username, bk.status, bk.school,
         (t.slot_start at time zone 'Asia/Manila')::date as day,
         trim(c."School") as profile_school,
         (case when nullif(trim(c."Image .1"::text), '') is not null then 1 else 0 end
        + case when nullif(trim(c."Image .2"::text), '') is not null then 1 else 0 end
        + case when nullif(trim(c."Image .3"::text), '') is not null then 1 else 0 end
        + case when nullif(trim(c."Image .4"::text), '') is not null then 1 else 0 end) as images
    from slot_bookings bk
    join time_slots t on t.id = bk.slot_id
    left join "Clients" c on c."Username" = bk.username
   where bk.status in ('booked', 'completed', 'no_show')
     and t.slot_start <= now()
)
select 'per day' as kind, day::text as day_or_user, null as profile_school,
       count(*) filter (where status = 'completed')                 as completed,
       count(*) filter (where status = 'no_show')                   as no_show,
       count(*) filter (where status = 'booked')                    as still_booked,
       count(*) filter (where status = 'booked' and images > 0)     as still_booked_with_images
  from past
 group by day
union all
select 'school differs', username, profile_school, null, null, null, images
  from past
 where status = 'booked' and lower(coalesce(profile_school, '')) <> lower(trim(school))
 order by 1, 2;
