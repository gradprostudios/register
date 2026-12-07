-- Package selection (no payment): admin "Packages" page + student "Choose your package" step
-- and "My Package" card.
--
-- Same as the TEST migration "package_selection_no_payment" (20261207062004), plus:
--   * a check first that the helpers it needs already exist (nothing is changed if one is missing),
--   * safe to run again (if not exists / drop policy if exists / create or replace),
--   * the two staff_* functions are not callable by anon (they check is_staff() anyway).
--
-- New tables only. The old, unrelated table package_selections is not touched.
-- Every school starts with package selection OFF (no package_settings row = off).
--
-- Run once on LIVE in the SQL Editor. Safe to run again.

begin;

-- 0. Needs these from the existing portal; stop before changing anything if one is missing.
do $$
begin
  if to_regprocedure('public._student_from_token(uuid)') is null then raise exception 'missing public._student_from_token(uuid)'; end if;
  if to_regprocedure('public._student_school(text)')    is null then raise exception 'missing public._student_school(text)'; end if;
  if to_regprocedure('public.is_staff()')               is null then raise exception 'missing public.is_staff()'; end if;
  if to_regclass('public."Clients"')                    is null then raise exception 'missing table public."Clients"'; end if;
end $$;

-- 1. Tables
create table if not exists public.package_settings (
  school        text primary key,
  is_enabled    boolean     not null default false,
  allow_change  boolean     not null default true,
  cutoff_at     timestamptz,
  notice_text   text        default 'No payment needed now — payment on pictorial day.',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.school_packages (
  id            uuid primary key default gen_random_uuid(),
  school        text        not null,
  name          text        not null,
  inclusions    text,
  display_price numeric(10,2),
  is_active     boolean     not null default true,
  sort_order    smallint    not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint school_packages_school_name_uk unique (school, name)
);
create index if not exists school_packages_school_idx on public.school_packages (school, is_active, sort_order);

create table if not exists public.student_package_picks (
  id            uuid primary key default gen_random_uuid(),
  username      text        not null unique,
  school        text        not null,
  package_id    uuid        not null references public.school_packages(id) on delete restrict,
  package_name  text        not null,
  display_price numeric(10,2),
  status        text        not null default 'selected'
                check (status in ('selected','confirmed','cancelled')),
  selected_at   timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  confirmed_at  timestamptz,
  confirmed_by  uuid
);
create index if not exists student_package_picks_school_idx on public.student_package_picks (school, status);

-- 2. updated_at
create or replace function public._pkg_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

create or replace trigger trg_package_settings_touch before update on public.package_settings
  for each row execute function public._pkg_touch();
create or replace trigger trg_school_packages_touch before update on public.school_packages
  for each row execute function public._pkg_touch();
create or replace trigger trg_student_package_picks_touch before update on public.student_package_picks
  for each row execute function public._pkg_touch();

-- 3. RLS: staff only. Students never read these tables; they use the RPCs below.
alter table public.package_settings      enable row level security;
alter table public.school_packages       enable row level security;
alter table public.student_package_picks enable row level security;

drop policy if exists "staff manage package_settings" on public.package_settings;
create policy "staff manage package_settings" on public.package_settings
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage school_packages" on public.school_packages;
create policy "staff manage school_packages" on public.school_packages
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage student_package_picks" on public.student_package_picks;
create policy "staff manage student_package_picks" on public.student_package_picks
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- 4. Student: state (menu + current pick)
create or replace function public.student_package_state(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user text; v_school text; s package_settings%rowtype; k student_package_picks%rowtype;
begin
  v_user   := public._student_from_token(p_token);
  v_school := public._student_school(v_user);
  select * into s from package_settings where lower(trim(school)) = lower(coalesce(v_school,''));
  select * into k from student_package_picks where username = v_user;
  return jsonb_build_object(
    'enabled',      coalesce(s.is_enabled, false),
    'allow_change', coalesce(s.allow_change, true),
    'cutoff_at',    s.cutoff_at,
    'is_closed',    s.cutoff_at is not null and now() > s.cutoff_at,
    'notice_text',  s.notice_text,
    'packages', coalesce((
       select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'inclusions', p.inclusions,
                                           'display_price', p.display_price)
                        order by p.sort_order, p.name)
         from school_packages p
        where lower(trim(p.school)) = lower(coalesce(v_school,'')) and p.is_active), '[]'::jsonb),
    'pick', case when k.id is null or k.status = 'cancelled' then null else jsonb_build_object(
       'package_id', k.package_id, 'package_name', k.package_name, 'display_price', k.display_price,
       'status', k.status, 'selected_at', k.selected_at) end);
end $$;

-- 5. Student: choose / change package
create or replace function public.student_select_package(p_token uuid, p_package_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user text; v_school text; s package_settings%rowtype; p school_packages%rowtype; k student_package_picks%rowtype;
begin
  v_user   := public._student_from_token(p_token);
  v_school := public._student_school(v_user);
  select * into s from package_settings where lower(trim(school)) = lower(coalesce(v_school,''));
  if not coalesce(s.is_enabled, false) then raise exception 'packages_not_enabled'; end if;
  if s.cutoff_at is not null and now() > s.cutoff_at then raise exception 'package_cutoff_passed'; end if;

  select * into p from school_packages
   where id = p_package_id and is_active and lower(trim(school)) = lower(coalesce(v_school,''));
  if p.id is null then raise exception 'invalid_package'; end if;

  select * into k from student_package_picks where username = v_user for update;
  if k.id is not null and k.status = 'confirmed' then raise exception 'package_already_confirmed'; end if;
  if k.id is not null and k.status = 'selected' and not s.allow_change and k.package_id <> p.id
    then raise exception 'package_change_not_allowed'; end if;

  insert into student_package_picks (username, school, package_id, package_name, display_price, status, selected_at)
  values (v_user, coalesce(v_school,''), p.id, p.name, p.display_price, 'selected', now())
  on conflict (username) do update
     set school = excluded.school, package_id = excluded.package_id, package_name = excluded.package_name,
         display_price = excluded.display_price, status = 'selected', selected_at = now(),
         confirmed_at = null, confirmed_by = null;

  return jsonb_build_object('ok', true, 'package_name', p.name, 'display_price', p.display_price);
end $$;

-- 6. Staff: list picks (null school = all schools), with the student's name
create or replace function public.staff_list_package_picks(p_school text, p_status text default null)
returns table (id uuid, username text, full_name text, school text, package_name text,
               display_price numeric, status text, selected_at timestamptz, confirmed_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'not_staff'; end if;
  return query
    select k.id, k.username, c."Full Name", k.school, k.package_name, k.display_price,
           k.status, k.selected_at, k.confirmed_at
      from student_package_picks k
      left join "Clients" c on c."Username" = k.username
     where (p_school is null or lower(trim(k.school)) = lower(trim(p_school)))
       and (p_status is null or k.status = p_status)
     order by k.selected_at desc;
end $$;

-- 7. Staff: confirm / cancel / reopen a pick
create or replace function public.staff_set_package_pick_status(p_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'not_staff'; end if;
  if p_status not in ('selected','confirmed','cancelled') then raise exception 'invalid_status'; end if;
  update student_package_picks
     set status = p_status,
         confirmed_at = case when p_status = 'confirmed' then now() else null end,
         confirmed_by = case when p_status = 'confirmed' then auth.uid() else null end
   where id = p_id;
  if not found then raise exception 'pick_not_found'; end if;
  return jsonb_build_object('ok', true, 'status', p_status);
end $$;

-- 8. Who may call what. Students are not Supabase Auth users (anon key + session token).
revoke all on function public.student_package_state(uuid)               from public;
revoke all on function public.student_select_package(uuid, uuid)       from public;
revoke all on function public.staff_list_package_picks(text, text)      from public, anon;
revoke all on function public.staff_set_package_pick_status(uuid, text) from public, anon;
grant execute on function public.student_package_state(uuid)               to anon, authenticated;
grant execute on function public.student_select_package(uuid, uuid)       to anon, authenticated;
grant execute on function public.staff_list_package_picks(text, text)      to authenticated;
grant execute on function public.staff_set_package_pick_status(uuid, text) to authenticated;

commit;

-- Check after running (should list 3 tables and 4 functions):
-- select tablename from pg_tables where schemaname = 'public'
--   and tablename in ('package_settings','school_packages','student_package_picks');
-- select proname from pg_proc where pronamespace = 'public'::regnamespace
--   and proname in ('student_package_state','student_select_package','staff_list_package_picks','staff_set_package_pick_status');
