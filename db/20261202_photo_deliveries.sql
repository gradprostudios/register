-- Soft-copy photo delivery through the student portal (Google Drive links).
--
-- Flow: staff upload one folder per student to Drive (EDITED_TO_SEND / RAW_TO_SEND / <school>/).
-- The Apps Script matches each folder to a student, shares it "anyone with the link (view)",
-- and writes one row here. The portal shows the link only to that logged-in student.
--
-- Access rule: open for 7 days after release. If the student opens it, it stays open
-- until 7 days after that first open. Then the script turns sharing off, and later
-- deletes the folder permanently.
--
-- Run once on LIVE in the SQL Editor. Safe to run again.

create table if not exists public.photo_deliveries (
  id              bigserial primary key,
  username        text not null,                       -- Clients."Username"
  kind            text not null check (kind in ('edited', 'raw')),
  school          text,
  student_name    text,                                -- the Drive folder name, for staff
  folder_id       text not null,
  folder_url      text not null,
  released_at     timestamptz not null default now(),
  first_opened_at timestamptz,                         -- first click in the portal
  expires_at      timestamptz not null,
  sharing_on      boolean not null default true,       -- the script keeps Drive in step with this
  deleted_at      timestamptz,                         -- folder permanently deleted
  updated_at      timestamptz not null default now(),
  unique (username, kind)
);
create index if not exists photo_deliveries_expiry_idx on public.photo_deliveries (expires_at) where deleted_at is null;

-- Nobody reads this table directly from the website. Students go through the functions below;
-- staff (admin page) may read it; the Apps Script uses the service key.
alter table public.photo_deliveries enable row level security;
revoke all on public.photo_deliveries from public, anon, authenticated;
revoke all on sequence public.photo_deliveries_id_seq from public, anon, authenticated;
grant select on public.photo_deliveries to authenticated;
drop policy if exists photo_deliveries_staff_read on public.photo_deliveries;
create policy photo_deliveries_staff_read on public.photo_deliveries
  for select to authenticated using (public.is_staff());
grant all on public.photo_deliveries to service_role;
grant all on sequence public.photo_deliveries_id_seq to service_role;

-- Name key used to match a Drive folder name to a student:
-- case, accents, dots and spacing do not matter ("Requillo, Mordegai M." = "REQUILLO,  Mordegai M").
create or replace function public._photo_name_key(v text)
returns text language sql immutable set search_path to 'public' as $function$
  select trim(regexp_replace(regexp_replace(
           replace(translate(lower(coalesce(v, '')), 'ñáàâäéèêëíìîïóòôöúùûü', 'naaaaeeeeiiiioooouuuu'), '.', ' '),
           '\s*,\s*', ', ', 'g'), '\s+', ' ', 'g'))
$function$;

-- For the Apps Script only (service key). Returns every student at that school whose name matches.
-- The script auto-delivers only when exactly one comes back.
create or replace function public.photo_match_student(p_name text, p_school text)
returns jsonb language sql stable security definer set search_path to 'public' as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'username', c."Username", 'full_name', c."Full Name", 'school', c."School")), '[]'::jsonb)
    from "Clients" c
   where lower(trim(c."School")) = lower(trim(p_school))
     and coalesce(c."Username", '') <> ''
     and (public._photo_name_key(c."Full Name") = public._photo_name_key(p_name)
          or public._photo_name_key(concat_ws(', ', c."Last Name", c."First Name")) = public._photo_name_key(p_name))
$function$;
revoke all on function public.photo_match_student(text, text) from public, anon, authenticated;
grant execute on function public.photo_match_student(text, text) to service_role;

-- Portal: the logged-in student's deliveries. The link is included only while it is open.
create or replace function public.student_photo_deliveries(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare v_user text;
begin
  v_user := public._student_from_token(p_token);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'kind', d.kind,
             'released_at', d.released_at,
             'first_opened_at', d.first_opened_at,
             'expires_at', d.expires_at,
             'url', case when d.sharing_on and d.deleted_at is null and d.expires_at > now() then d.folder_url end)
           order by d.kind)
      from photo_deliveries d
     where d.username = v_user and d.released_at <= now()), '[]'::jsonb);
end $function$;
revoke all on function public.student_photo_deliveries(uuid) from public;
grant execute on function public.student_photo_deliveries(uuid) to anon, authenticated;

-- Portal: the student clicked Open. The first click keeps the link open 7 more days from now.
create or replace function public.student_photo_opened(p_token uuid, p_kind text)
returns timestamptz language plpgsql volatile security definer set search_path to 'public' as $function$
declare v_user text; v_exp timestamptz;
begin
  v_user := public._student_from_token(p_token);
  update photo_deliveries
     set first_opened_at = now(),
         expires_at = greatest(expires_at, now() + interval '7 days'),
         updated_at = now()
   where username = v_user and kind = p_kind
     and first_opened_at is null and sharing_on and deleted_at is null and expires_at > now()
  returning expires_at into v_exp;
  if v_exp is null then
    select expires_at into v_exp from photo_deliveries where username = v_user and kind = p_kind;
  end if;
  return v_exp;
end $function$;
revoke all on function public.student_photo_opened(uuid, text) from public;
grant execute on function public.student_photo_opened(uuid, text) to anon, authenticated;
