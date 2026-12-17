-- LIVE (rkxuwluybpynxvguhqpn). FOR REVIEW: not applied by Claude. Run in the Supabase SQL Editor.
--
-- Follow-up to 20261216_missed_booking_reschedule.sql.
-- A past booking that is still 'booked' only counts as MISSED when the student has no pictures yet
-- ("Image .1" .. "Image .4" in "Clients" all empty). A student with at least one picture came to
-- the pictorial (the desktop app just hasn't reached ShotCount yet), so they keep the old rule:
-- no reschedule / cancel online.
--
--   1. _student_has_pictures(user)   new helper, not callable from the website.
--   2. _student_active_booking       'booking_started' also for a past booking with pictures.
--   3. student_booking_state         booking gets "has_pictures" so the portal hides Reschedule.
--      Copied from LIVE (2026-12-16) with only that one field added.
-- Same signatures for 2 and 3, so grants stay as they are. ROLLBACK is at the end.

-- STEP 0 (read-only): past 'booked' students with / without pictures --------------------------
select count(*) filter (where pics)     as came_has_pictures,
       count(*) filter (where not pics) as missed_no_pictures
  from (select exists (select 1 from "Clients" c where c."Username" = b.username
                         and (nullif(trim(c."Image .1"::text), '') is not null
                           or nullif(trim(c."Image .2"::text), '') is not null
                           or nullif(trim(c."Image .3"::text), '') is not null
                           or nullif(trim(c."Image .4"::text), '') is not null)) as pics
          from slot_bookings b join time_slots t on t.id = b.slot_id
         where b.status = 'booked' and t.slot_start <= now()) q;

-- STEP 1: changes (run as one block) ----------------------------------------------------------
begin;

create or replace function public._student_has_pictures(p_user text)
returns boolean language sql stable security definer set search_path to 'public' as $function$
  select exists (select 1 from "Clients" c where c."Username" = p_user
                   and (nullif(trim(c."Image .1"::text), '') is not null
                     or nullif(trim(c."Image .2"::text), '') is not null
                     or nullif(trim(c."Image .3"::text), '') is not null
                     or nullif(trim(c."Image .4"::text), '') is not null));
$function$;
revoke all on function public._student_has_pictures(text) from public, anon, authenticated;

create or replace function public._student_active_booking(p_user text,
  out booking_id uuid, out school text, out slot_id uuid, out slot_start timestamptz)
language plpgsql security definer set search_path to 'public' as $function$
begin
  select bk.id, bk.school, bk.slot_id, t.slot_start into booking_id, school, slot_id, slot_start
    from slot_bookings bk join time_slots t on t.id = bk.slot_id
   where bk.username = p_user and bk.status = 'booked'
   for update of bk;
  if booking_id is null then raise exception 'no_active_booking'; end if;
  -- Started: no online changes on the pictorial day, nor later if the student has pictures
  -- (they came). A past day with no pictures = missed: allowed.
  if slot_start <= now()
     and ((slot_start at time zone 'Asia/Manila')::date >= (now() at time zone 'Asia/Manila')::date
          or public._student_has_pictures(p_user)) then
    raise exception 'booking_started';
  end if;
end $function$;

create or replace function public.student_booking_state(p_token uuid)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare v_user text; v_school text; v_set slot_settings%rowtype; v_b record; v_r record;
begin
  v_user := public._student_from_token(p_token);
  select trim(c."School") into v_school from "Clients" c where c."Username" = v_user;
  select * into v_set from slot_settings s
   where s.is_enabled and lower(trim(s.school)) = lower(coalesce(v_school, '')) limit 1;
  -- The active booking; if none, the latest completed one for the student's current school.
  select b.id, b.slot_id, t.slot_start, t.slot_end, b.status into v_b
    from slot_bookings b join time_slots t on t.id = b.slot_id
   where b.username = v_user
     and (b.status = 'booked'
          or (b.status = 'completed' and lower(trim(b.school)) = lower(coalesce(v_school, ''))))
   order by (b.status = 'booked') desc, t.slot_start desc
   limit 1;
  select r.id, r.request_type, r.requested_slot_id, r.created_at into v_r
    from reschedule_requests r where r.username = v_user and r.status = 'pending'
   order by r.created_at desc limit 1;
  return jsonb_build_object(
    'username', v_user,
    'school', v_school,
    'enabled', v_set.school is not null,
    'start_date', v_set.start_date,
    'end_date', v_set.end_date,
    'cutoff_hours', v_set.reschedule_cutoff_hours,
    'booking', case when v_b.id is null then null else jsonb_build_object(
        'id', v_b.id, 'slot_id', v_b.slot_id, 'slot_start', v_b.slot_start, 'slot_end', v_b.slot_end,
        'status', v_b.status, 'has_pictures', public._student_has_pictures(v_user)) end,
    'pending_request', case when v_r.id is null then null else jsonb_build_object(
        'id', v_r.id, 'type', v_r.request_type, 'requested_slot_id', v_r.requested_slot_id, 'created_at', v_r.created_at) end
  );
end $function$;

commit;

-- STEP 2 (read-only): verify, should be 3 rows, all true ---------------------------------------
select proname, true as ok from pg_proc where proname = '_student_has_pictures'
union all
select proname, pg_get_functiondef(oid) ilike '%_student_has_pictures%' from pg_proc
 where proname in ('_student_active_booking', 'student_booking_state');

-- ROLLBACK (only if needed) -------------------------------------------------------------------
-- Re-run STEP 1 of 20261216_missed_booking_reschedule.sql (restores _student_active_booking),
-- then the student_booking_state above without the 'has_pictures' field,
-- then: drop function public._student_has_pictures(text);
