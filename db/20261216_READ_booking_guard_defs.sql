-- READ-ONLY. Run in the Supabase SQL Editor on LIVE (rkxuwluybpynxvguhqpn). Changes nothing.
-- Shows the current code of every function that refuses a change once the pictorial slot has
-- started, so the "missed booking can be rescheduled" change is written against what is live.
-- Results: one row per function. Use "Export > CSV" (or copy the def column) and send it.

select p.proname as name,
       pg_get_function_identity_arguments(p.oid) as args,
       pg_get_functiondef(p.oid) as def
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.prokind = 'f'
   and (p.proname in ('_student_active_booking', 'student_reschedule', 'student_cancel_booking',
                      'student_booking_state', 'student_hmu_state', 'book_slot')
        or pg_get_functiondef(p.oid) ilike '%booking_started%'
        or pg_get_functiondef(p.oid) ilike '%hmu_conflict%')
 order by 1;
