-- 0326 : statut juridique des pros établis hors de France.
--
-- Jusqu'ici set_reseller_legal_info imposait un SIRET (14 chiffres) et un
-- n° de TVA au format FR, même pour un pays d'immatriculation étranger :
-- un indépendant belge (n° d'entreprise BCE) ne pouvait pas enregistrer
-- son statut, donc ni commander ni recevoir de facture.
--
-- Désormais, selon le pays d'immatriculation (legal_country, ISO) :
--   - France (ou non renseigné) : inchangé — SIRET 14 chiffres, TVA FR + 11 ;
--   - autre pays : n° d'entreprise du pays (BCE, IDE, RCS…), 4 à 20
--     caractères alphanumériques (espaces, points et tirets retirés), et
--     n° de TVA intracommunautaire au format européen (2 lettres + 8 à 12).
-- Le n° étranger reste stocké dans profiles.siret (même colonne, libellé
-- « N° d'entreprise » à l'écran et sur les factures).
--
-- country_name_to_iso gagne l'Espagne (déjà proposée dans les adresses).

create or replace function public.country_name_to_iso(p_country text)
returns text
language sql
immutable
as $$
  select case lower(trim(coalesce(p_country, '')))
    when 'france' then 'FR'
    when 'fr' then 'FR'
    when 'belgique' then 'BE'
    when 'be' then 'BE'
    when 'suisse' then 'CH'
    when 'ch' then 'CH'
    when 'luxembourg' then 'LU'
    when 'lu' then 'LU'
    when 'monaco' then 'MC'
    when 'mc' then 'MC'
    when 'espagne' then 'ES'
    when 'spain' then 'ES'
    when 'españa' then 'ES'
    when 'es' then 'ES'
    else coalesce(nullif(trim(p_country), ''), 'FR')
  end;
$$;

create or replace function public.set_reseller_legal_info(
  p_legal_status text,
  p_legal_entity_name text,
  p_siret text,
  p_vat_number text,
  p_legal_form text,
  p_address text,
  p_city text,
  p_postal_code text,
  p_country text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_current_status text;
  v_first_name text;
  v_last_name text;
  v_country text := coalesce(public.country_name_to_iso(p_country), 'FR');
  v_siret text := nullif(trim(coalesce(p_siret, '')), '');
  v_vat text := nullif(regexp_replace(upper(coalesce(p_vat_number, '')), '[\s.\-]', '', 'g'), '');
  v_legal_form text := nullif(trim(coalesce(p_legal_form, '')), '');
  v_entity_name text := nullif(trim(coalesce(p_legal_entity_name, '')), '');
begin
  if v_user_id is null or public.current_reseller_id() is null then
    raise exception 'Aucun compte revendeur actif associé à cet utilisateur';
  end if;

  select legal_status, first_name, last_name into v_current_status, v_first_name, v_last_name
  from public.profiles where id = v_user_id;

  if v_current_status is not null then
    raise exception 'Le statut juridique a déjà été défini et ne peut plus être modifié. Contactez votre administrateur OZË Paris pour le corriger.';
  end if;

  if p_legal_status not in ('individual', 'sole_proprietorship', 'company') then
    raise exception 'Statut juridique invalide';
  end if;

  -- EI : dénomination toujours dérivée de l'identité civile déjà connue.
  if p_legal_status = 'sole_proprietorship' then
    v_entity_name := trim(coalesce(v_first_name, '') || ' ' || coalesce(v_last_name, '')) || ' EI';
  end if;

  if p_legal_status in ('sole_proprietorship', 'company') then
    if v_entity_name is null or v_entity_name = 'EI' then
      raise exception 'Impossible de déterminer votre dénomination : votre prénom et nom doivent être renseignés au préalable';
    end if;
    if v_country = 'FR' then
      if v_siret is null or v_siret !~ '^[0-9]{14}$' then
        raise exception 'Le numéro SIRET doit comporter exactement 14 chiffres';
      end if;
    else
      v_siret := nullif(regexp_replace(upper(coalesce(v_siret, '')), '[\s.\-]', '', 'g'), '');
      if v_siret is null or v_siret !~ '^[0-9A-Z]{4,20}$' then
        raise exception 'Le numéro d''entreprise doit comporter entre 4 et 20 chiffres ou lettres (ex. Belgique : numéro BCE à 10 chiffres)';
      end if;
    end if;
  end if;

  if p_legal_status = 'company' and v_legal_form is null then
    raise exception 'La forme juridique est obligatoire pour une société';
  end if;

  -- N° de TVA intracommunautaire : facultatif, format vérifié s'il est fourni.
  if v_vat is not null then
    if v_country = 'FR' and v_vat !~ '^FR[0-9A-Z]{11}$' then
      raise exception 'Le numéro de TVA intracommunautaire doit être au format FR suivi de 11 caractères (ex: FR12345678901)';
    elsif v_country <> 'FR' and v_vat !~ '^[A-Z]{2}[0-9A-Z]{8,12}$' then
      raise exception 'Le numéro de TVA intracommunautaire doit commencer par le code pays (ex: BE0123456789)';
    end if;
  end if;

  update public.profiles
  set legal_status = p_legal_status,
      legal_entity_name = case when p_legal_status = 'individual' then null else v_entity_name end,
      siret = case when p_legal_status = 'individual' then null else v_siret end,
      vat_number = case when p_legal_status = 'individual' then null else v_vat end,
      legal_form = case when p_legal_status = 'company' then v_legal_form else null end,
      legal_address = case when p_legal_status = 'individual' then null else nullif(trim(coalesce(p_address, '')), '') end,
      legal_city = case when p_legal_status = 'individual' then null else nullif(trim(coalesce(p_city, '')), '') end,
      legal_postal_code = case when p_legal_status = 'individual' then null else nullif(trim(coalesce(p_postal_code, '')), '') end,
      legal_country = case when p_legal_status = 'individual' then null else v_country end
  where id = v_user_id;

  return jsonb_build_object('success', true);
end;
$$;

grant execute on function public.set_reseller_legal_info(text, text, text, text, text, text, text, text, text) to authenticated;

notify pgrst, 'reload schema';
