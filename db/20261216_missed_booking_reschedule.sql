-- LIVE (rkxuwluybpynxvguhqpn). FOR REVIEW: not applied by Claude. Run in the Supabase SQL Editor.
--
-- Missed pictorial can be rescheduled (or cancelled) by the student in the portal.
-- "Missed" = the booking is still 'booked' after its day (Philippine time) has ended. The desktop
-- app marks students who came 'completed' once their pictures are in, so those are not touched.
-- On the pictorial day itself nothing changes: the slot still can't be changed online after it starts.
-- Schools with "Lock schedules" stay locked (trg_guard_locked_booking_change is not touched).
--
-- Two functions change, both copied from LIVE (2026-12-16) with one condition each:
--   1. _student_active_booking      'booking_started' only while it is still the pictorial day.
--   2. _hmu_guard_pictorial_move    an HMU time that is already over no longer blocks the move.
--      The existing trigger slot_bookings_hmu_guard then releases that HMU as 'needs_rebook',
--      and the student books a new HMU time for the new day.
-- Same signatures, so grants stay as they are. Portal update (script.js) goes with this.
-- ROLLBACK is at the end.

-- STEP 0 (read-only): students this applies to right now -------------------------------------
select b.school, count(*) as missed_bookings
  from slot_bookings b join time_slots t on t.id = b.slot_id
 where b.status = 'booked'
   and (t.slot_start at time zone 'Asia/Manila')::date < (now() at time zone 'Asia/Manila')::date
 group by b.school order by b.school;

-- STEP 1: changes (run as one block) ----------------------------------------------------------
begin;

create or replace function public._student_active_booking(p_user text,
  out booking_id uuid, out school text, out slot_id uuid, out slot_start timestamptz)
language plpgsql security definer set search_path to 'public' as $function$
begin
  select bk.id, bk.school, bk.slot_id, t.slot_start into booking_id, school, slot_id, slot_start
    from slot_bookings bk join time_slots t on t.id = bk.slot_id
   where bk.username = p_user and bk.status = 'booked'
   for update of bk;
  if booking_id is null then raise exception 'no_active_booking'; end if;
  -- Started and still the pictorial day: no online changes. A past day = missed: allowed.
  if slot_start <= now()
     and (slot_start at time zone 'Asia/Manila')::date >= (now() at time zone 'Asia/Manila')::date then
    raise exception 'booking_started';
  end if;
end $function$;

create or replace function public._hmu_guard_pictorial_move(p_user text, p_school text, p_new_slot_id uuid)
 returns void language plpgsql security definer set search_path to 'public' as $function$
declare v_hmu_start timestamptz; v_hmu_end timestamptz; v_pic timestamptz;
begin
  if not public._hmu_linked(p_school) then return; end if;
  select x.slot_start, x.slot_end into v_hmu_start, v_hmu_end
    from hmu_bookings h join hmu_slots x on x.id = h.hmu_slot_id
   where h.username = p_user and h.status = 'booked';
  if v_hmu_start is null then return; end if;
  -- Missed together with the pictorial: the trigger releases it (needs_rebook) after the move.
  if v_hmu_end <= now() then return; end if;
  select slot_start into v_pic from time_slots where id = p_new_slot_id;
  if v_pic is null then return; end if;   -- _move_booking reports slot_not_found
  if (v_hmu_start at time zone 'Asia/Manila')::date <> (v_pic at time zone 'Asia/Manila')::date
     or v_hmu_end > v_pic then
    raise exception 'hmu_conflict';
  end if;
end;
$function$;

commit;

-- STEP 2 (read-only): verify ------------------------------------------------------------------
select proname, pg_get_functiondef(oid) ilike '%Asia/Manila%' as has_missed_rule
  from pg_proc where proname = '_student_active_booking'
union all
select proname, pg_get_functiondef(oid) ilike '%v_hmu_end <= now()%'
  from pg_proc where proname = '_hmu_guard_pictorial_move';

-- ROLLBACK (only if needed): the LIVE versions from 2026-12-16 --------------------------------
/*
begin;
create or replace function public._student_active_booking(p_user text,
  out booking_id uuid, out school text, out slot_id uuid, out slot_start timestamptz)
language plpgsql security definer set search_path to 'public' as $function$
begin
  select bk.id, bk.school, bk.slot_id, t.slot_start into booking_id, school, slot_id, slot_start
    from slot_bookings bk join time_slots t on t.id = bk.slot_id
   where bk.username = p_user and bk.status = 'booked'
   for update of bk;
  if booking_id is null then raise exception 'no_active_booking'; end if;
  if slot_start <= now() then raise exception 'booking_started'; end if;
end $function$;

create or replace function public._hmu_guard_pictorial_move(p_user text, p_school text, p_new_slot_id uuid)
 returns void language plpgsql security definer set search_path to 'public' as $function$
declare v_hmu_start timestamptz; v_hmu_end timestamptz; v_pic timestamptz;
begin
  if not public._hmu_linked(p_school) then return; end if;
  select x.slot_start, x.slot_end into v_hmu_start, v_hmu_end
    from hmu_bookings h join hmu_slots x on x.id = h.hmu_slot_id
   where h.username = p_user and h.status = 'booked';
  if v_hmu_start is null then return; end if;
  select slot_start into v_pic from time_slots where id = p_new_slot_id;
  if v_pic is null then return; end if;
  if (v_hmu_start at time zone 'Asia/Manila')::date <> (v_pic at time zone 'Asia/Manila')::date
     or v_hmu_end > v_pic then
    raise exception 'hmu_conflict';
  end if;
end;
$function$;
commit;
*/
