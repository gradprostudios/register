-- Allow ONE rebook for a locked school (AdDU / Kalasag Yearbook staff).
-- Staff (desktop app, mobile) tick a student -> Clients."Rebook Allowed" = 'Yes' (+ who / when).
-- The student can then reschedule OR cancel ONE time on the website. After that change the
-- marker is cleared automatically ("Rebook Used At" is filled) and the booking locks again.
-- Who allowed it stays in "Rebook Allowed By" / "Rebook Allowed At" as the record.
-- The four Rebook columns are never sent to the student's browser.
--
-- Run in the Supabase SQL Editor (LIVE), all at once. Needs 20261124_lock_booking_changes.sql first.

-- STEP 0 (read-only): functions that send a Clients row to the browser.
-- Rows with strips_secrets = true get the Rebook columns hidden in STEP 1. Paste any false row to Claude.
-- (strips_secrets should be true for every row that returns a student profile) (they get the Rebook columns added in STEP 1).
select p.proname,
       p.prosrc like '%''Facebook ID'']%' as strips_secrets
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosrc like '%to_jsonb(%' and p.prosrc like '%Clients%'
order by 1;

-- STEP 1: changes --------------------------------------------------------------------------
begin;

alter table public."Clients" add column if not exists "Rebook Allowed"    text default '';
alter table public."Clients" add column if not exists "Rebook Allowed By" text default '';
alter table public."Clients" add column if not exists "Rebook Allowed At" text default '';
alter table public."Clients" add column if not exists "Rebook Used At"    text default '';

-- One place that decides "is this student allowed?" ('Yes', 'yes', ' YES ' all count).
create or replace function public._rebook_allowed(v text)
returns boolean language sql immutable as $$ select lower(trim(coalesce(v, ''))) = 'yes' $$;

-- Guard: same as before, but a locked school lets the student through ONCE when staff allowed it.
create or replace function public._guard_locked_booking_change()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare v_role text; v_locked boolean; v_n integer;
begin
  if old.status is distinct from 'booked' then return new; end if;
  if new.slot_id is not distinct from old.slot_id and new.status is distinct from 'cancelled' then
    return new;  -- e.g. marking 'completed' stays allowed
  end if;
  v_role := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                     nullif(current_setting('request.jwt.claims', true), '')::json->>'role');
  if v_role is null or v_role not in ('anon', 'authenticated') then return new; end if;
  if v_role = 'authenticated' and public.is_staff() then return new; end if;
  select s.lock_changes into v_locked from slot_settings s where s.school = old.school;
  if not coalesce(v_locked, false) then return new; end if;

  -- Locked school: allowed only when staff ticked this student (one time).
  update "Clients"
     set "Rebook Allowed" = '', "Rebook Used At" = to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD"T"HH24:MI:SS')
   where "Username" = old.username and public._rebook_allowed("Rebook Allowed");
  get diagnostics v_n = row_count;
  if v_n > 0 then return new; end if;
  raise exception 'changes_locked';
end $function$;
revoke all on function public._guard_locked_booking_change() from public, anon, authenticated;

-- Portal asks this to show / hide the Reschedule and Cancel buttons: unlocked for an allowed student.
create or replace function public.portal_changes_locked(p_token uuid)
returns boolean language plpgsql stable security definer set search_path to 'public' as $function$
declare v_user text; v_locked boolean; v_allowed boolean;
begin
  v_user := public._student_from_token(p_token);
  select s.lock_changes, public._rebook_allowed(c."Rebook Allowed") into v_locked, v_allowed
    from "Clients" c join slot_settings s on s.school = trim(c."School")
   where c."Username" = v_user
   limit 1;
  return coalesce(v_locked, false) and not coalesce(v_allowed, false);
end $function$;
revoke all on function public.portal_changes_locked(uuid) from public;
grant execute on function public.portal_changes_locked(uuid) to anon, authenticated;

-- Keep the Rebook columns (incl. the staff name) out of every profile reply to the browser:
-- add them to the list of secret columns each function already removes.
do $strip$
declare r record; v_def text;
begin
  for r in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosrc like '%to_jsonb(%' and p.prosrc like '%Clients%'
       and p.prosrc like '%''Facebook ID'']%' and p.prosrc not like '%''Rebook Allowed By''%'
  loop
    v_def := pg_get_functiondef(r.oid);
    v_def := replace(v_def, '''Facebook ID'']',
      '''Facebook ID'',''Rebook Allowed'',''Rebook Allowed By'',''Rebook Allowed At'',''Rebook Used At'']');
    execute v_def;
  end loop;
end
$strip$;

commit;

-- STEP 2 (read-only): verify -----------------------------------------------------------------
-- a) four Rebook columns
select column_name from information_schema.columns
 where table_schema = 'public' and table_name = 'Clients' and column_name like 'Rebook%' order by column_name;
-- b) every function that returns a student profile must say hides_rebook = true (paste any false row)
select p.proname, p.prosrc like '%''Rebook Allowed By''%' as hides_rebook
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosrc like '%to_jsonb(%' and p.prosrc like '%Clients%'
order by 1;
