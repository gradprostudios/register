-- LIVE (rkxuwluybpynxvguhqpn). FOR REVIEW: not applied by Claude. Run in the Supabase SQL Editor.
--
-- Missed pictorial: rebook only with staff approval (desktop app "Allow Rebook").
-- Replaces the rule of 20261216_missed_booking_reschedule.sql and 20261217_missed_only_without_pictures.sql
-- (this file has everything; it works whether or not those were run).
--
--   Slot not started yet          -> as before: free if the school is unlocked; with "Lock schedules"
--                                    on, only with Allow Rebook (20261129_allow_rebook.sql).
--   Started (or passed), NOT allowed -> no online changes ('rebook_not_allowed').
--   Started (or passed), "Allow Rebook" -> reschedule OR cancel ONE time, right away (e.g. 9:00 slot,
--                                    staff allow at 9:10, the student can rebook at 9:10). The
--                                    marker is cleared ("Rebook Used At" filled).
--   Completed                     -> unchanged (no online changes).
--
-- Changes: _student_has_pictures (helper), _student_active_booking, student_booking_state (adds
-- booking.has_pictures and booking.rebook_allowed, a yes/no for the student's own record only;
-- the staff name and dates stay hidden). Same signatures, grants stay. Run STEP 1 as one block.
-- Needs 20261129_allow_rebook.sql (already live: the desktop app uses it).

-- STEP 0 (read-only): must return 1 row: true -------------------------------------------------
select to_regprocedure('public._rebook_allowed(text)') is not null
   and exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'Clients' and column_name = 'Rebook Used At') as ready;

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
declare v_school text; v_locked boolean;
begin
  select bk.id, bk.school, bk.slot_id, t.slot_start
    into booking_id, school, slot_id, slot_start
    from slot_bookings bk join time_slots t on t.id = bk.slot_id
   where bk.username = p_user and bk.status = 'booked'
   for update of bk;
  if booking_id is null then raise exception 'no_active_booking'; end if;
  if slot_start <= now() then
    -- Started or passed: only when staff allowed a rebook for this student (Allow Rebook).
    if not exists (select 1 from "Clients" c where c."Username" = p_user
                     and public._rebook_allowed(c."Rebook Allowed")) then
      raise exception 'rebook_not_allowed';
    end if;
    -- One time: use up the approval. A locked school's trigger (_guard_locked_booking_change)
    -- uses it up itself, so leave it for the trigger there.
    v_school := school;
    select s.lock_changes into v_locked from slot_settings s where s.school = v_school;
    if not coalesce(v_locked, false) then
      update "Clients"
         set "Rebook Allowed" = '',
             "Rebook Used At" = to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD"T"HH24:MI:SS')
       where "Username" = p_user;
    end if;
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
        'status', v_b.status, 'has_pictures', public._student_has_pictures(v_user),
        'rebook_allowed', exists (select 1 from "Clients" c where c."Username" = v_user
                                    and public._rebook_allowed(c."Rebook Allowed"))) end,
    'pending_request', case when v_r.id is null then null else jsonb_build_object(
        'id', v_r.id, 'type', v_r.request_type, 'requested_slot_id', v_r.requested_slot_id, 'created_at', v_r.created_at) end
  );
end $function$;


commit;

-- STEP 2 (read-only): verify, should be 3 rows, all true ---------------------------------------
select '_student_has_pictures' as name, to_regprocedure('public._student_has_pictures(text)') is not null as ok
union all
select proname, pg_get_functiondef(oid) ilike '%rebook_not_allowed%'
  from pg_proc where proname = '_student_active_booking'
union all
select proname, pg_get_functiondef(oid) ilike '%rebook_allowed%'
  from pg_proc where proname = 'student_booking_state';

-- ROLLBACK (only if needed): re-run STEP 1 of 20261217_missed_only_without_pictures.sql
-- (back to: missed = next day, no pictures, no approval needed).
