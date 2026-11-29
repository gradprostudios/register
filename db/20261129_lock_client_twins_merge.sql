-- SECURITY FIX: client_twins and merge_client could be called by ANY website visitor
-- (anon / signed-in students) with the public website key:
--   * client_twins  -> lists names, emails, contact numbers, usernames, schools, JO, last login
--   * merge_client  -> DELETES a student record and moves logins between records
-- They are desktop-app tools. The desktop app already writes "Clients" directly, which
-- anon/authenticated are not allowed to do (live_lock_public_tables.sql), so it runs as
-- service_role and keeps working after this.
--
-- Run in the Supabase SQL Editor (LIVE), all at once.

begin;
revoke execute on function public.client_twins(text)                    from public, anon, authenticated;
revoke execute on function public.merge_client(text, text, boolean, text) from public, anon, authenticated;
grant  execute on function public.client_twins(text)                    to service_role;
grant  execute on function public.merge_client(text, text, boolean, text) to service_role;
commit;

-- Verify: want false, false, true on both rows
select p.proname,
       has_function_privilege('anon', p.oid, 'execute')          as anon_can_run,
       has_function_privilege('authenticated', p.oid, 'execute') as signed_in_can_run,
       has_function_privilege('service_role', p.oid, 'execute')  as desktop_can_run
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('client_twins', 'merge_client');

-- UNDO (only if the desktop app's "twins / merge" feature stops working):
-- grant execute on function public.client_twins(text) to anon, authenticated;
-- grant execute on function public.merge_client(text, text, boolean, text) to anon, authenticated;
