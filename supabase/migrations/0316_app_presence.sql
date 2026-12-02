-- Où se connecte un compte : site public (ozeparis.com) ou espace B2B
-- (pro.ozeparis.com). Chaque site appelle touch_app_presence() à l'ouverture
-- d'une session ; l'admin affiche l'origine de l'inscription et la dernière
-- connexion sur chaque site.
--
-- Écritures limitées (drops) : au plus une mise à jour toutes les 10 min par
-- compte et par site (filtre dans l'update + throttle côté navigateur).
--
-- Annulation :
--   drop function if exists public.touch_app_presence(text);
--   alter table public.profiles drop column if exists signup_app,
--     drop column if exists last_public_seen_at, drop column if exists last_b2b_seen_at;

alter table public.profiles
  add column if not exists signup_app text check (signup_app is null or signup_app in ('public', 'b2b')),
  add column if not exists last_public_seen_at timestamptz,
  add column if not exists last_b2b_seen_at timestamptz;

-- Origine des comptes existants, déduite : membre d'une entreprise revendeuse
-- = B2B, sinon compte client du site public. Les comptes admin/staff restent vides.
update public.profiles p
set signup_app = case
  when p.role = 'reseller' or exists (select 1 from public.reseller_contacts rc where rc.profile_id = p.id) then 'b2b'
  else 'public'
end
where p.signup_app is null and p.role in ('client', 'reseller');

create or replace function public.touch_app_presence(p_app text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or p_app not in ('public', 'b2b') then
    return;
  end if;
  if p_app = 'public' then
    update public.profiles
    set last_public_seen_at = now(),
        signup_app = coalesce(signup_app, case when role in ('client', 'reseller') then 'public' end)
    where id = auth.uid()
      and (last_public_seen_at is null or last_public_seen_at < now() - interval '10 minutes');
  else
    update public.profiles
    set last_b2b_seen_at = now(),
        signup_app = coalesce(signup_app, case when role in ('client', 'reseller') then 'b2b' end)
    where id = auth.uid()
      and (last_b2b_seen_at is null or last_b2b_seen_at < now() - interval '10 minutes');
  end if;
end;
$$;

revoke all on function public.touch_app_presence(text) from public, anon;
grant execute on function public.touch_app_presence(text) to authenticated;

notify pgrst, 'reload schema';
