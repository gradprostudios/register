-- READ-ONLY. Run in the Supabase SQL Editor on LIVE (rkxuwluybpynxvguhqpn). Changes nothing.
-- Part 2: how a pictorial move releases a linked Hair & Makeup booking (needs_rebook), so a
-- student who missed both can reschedule the pictorial and book HMU again.
-- One query only (the SQL Editor shows just the last result). Send it as Export > CSV.

select 'function' as kind,
       p.proname as name,
       pg_get_functiondef(p.oid) as def
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.prokind = 'f'
   and (p.proname in ('_move_booking', '_hmu_linked', '_student_pictorial', '_student_school')
        or pg_get_functiondef(p.oid) ilike '%needs_rebook%')
union all
select 'trigger',
       t.tgname || ' on ' || t.tgrelid::regclass::text,
       pg_get_triggerdef(t.oid)
  from pg_trigger t
 where not t.tgisinternal
   and t.tgrelid in ('public.slot_bookings'::regclass, 'public.hmu_bookings'::regclass,
                     'public.time_slots'::regclass, 'public.hmu_slots'::regclass)
 order by 1, 2;
