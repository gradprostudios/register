-- Portal package pick -> Clients."Package", so the desktop app's details verification shows
-- what the student chose and staff only need to type the JO#.
--
-- Rules (staff entries are never overwritten):
--   * Student picks or changes a package: Clients."Package" becomes that package's name, but only
--     if "Package" is empty, or still holds the student's previous portal pick.
--     Anything staff typed there ("Contracted", "Framed", "Faculty/Staff (Free)", ...) is kept.
--   * Studio confirms the pick: nothing changes ("Package" already has the name).
--   * Studio cancels the pick: "Package" is emptied, but only if it still holds that portal pick.
--   * "JO.", "Amount" and every other column are never touched. No payment here.
--
-- Needs 20261207_package_selection_no_payment.sql first.
-- Run once on LIVE in the SQL Editor. Safe to run again. Undo at the bottom.

begin;

create or replace function public._pkg_pick_to_client() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Nothing the desktop app sees changed (e.g. only updated_at): skip.
  if tg_op = 'UPDATE' and new.package_name is not distinct from old.package_name
     and new.status is not distinct from old.status then
    return new;
  end if;

  if new.status in ('selected', 'confirmed') then
    update "Clients" c
       set "Package" = new.package_name
     where c."Username" = new.username
       and c."Package" is distinct from new.package_name
       and (nullif(trim(c."Package"), '') is null
            or (tg_op = 'UPDATE' and c."Package" = old.package_name));
  elsif new.status = 'cancelled' and tg_op = 'UPDATE' then
    update "Clients" c
       set "Package" = null
     where c."Username" = new.username
       and c."Package" = old.package_name;
  end if;
  return new;
end $$;

-- Only the trigger runs it.
revoke all on function public._pkg_pick_to_client() from public, anon, authenticated;

create or replace trigger trg_student_package_picks_to_client
  after insert or update on public.student_package_picks
  for each row execute function public._pkg_pick_to_client();

commit;

-- Check (should return 1 row: trg_student_package_picks_to_client):
-- select tgname from pg_trigger where tgrelid = 'public.student_package_picks'::regclass
--    and tgname = 'trg_student_package_picks_to_client';

-- UNDO (stops copying; values already written to Clients."Package" stay):
-- drop trigger if exists trg_student_package_picks_to_client on public.student_package_picks;
-- drop function if exists public._pkg_pick_to_client();
