-- ============================================================================
-- Sourcing sur mesure : facture des pièces choisies.
--
-- Sur une mission ouverte SANS avance (0321), l'admin choisit des pièces et
-- émet la facture correspondante : une ligne par pièce, au prix revendeur
-- affiché (prix imposé > prix figé > calcul, même règle que 0322/0323).
--
-- La facture est rangée avec les factures d'avance de la mission (kind
-- 'advance') pour reprendre TOUT le circuit existant sans le dupliquer :
-- émission Qonto + email (emit-qonto-invoice), passage « payée » à la
-- synchro (qonto-sync → paid_amount / paid_at), compta (encaissé réel,
-- useAccountingRawData), rattachement à la commande à la clôture.
-- Ce qui la distingue : invoices.sourcing_item_lines (lignes figées des
-- pièces) — non nul = facture de pièces, jamais libellée « Avance ».
--
-- Budget : la facture consomme d'abord le reste à facturer de la mission ;
-- le surplus est ajouté par une allonge (extend_sourcing_mission_budget)
-- qui garde le même % de marge, pour que les pièces ajoutées ensuite gardent
-- leur prix (35 % sur une mission sans avance).
-- Une pièce facturée (facture non annulée) ne peut pas l'être une seconde fois.
-- ============================================================================

alter table public.invoices add column if not exists sourcing_item_lines jsonb;
comment on column public.invoices.sourcing_item_lines is
  'Facture de pièces de sourcing (0325) : [{item_id, title, brand, price}] figées à la création. Null = facture d''avance classique.';

alter table public.b2b_sourcing_items add column if not exists invoice_id uuid
  references public.invoices (id) on delete set null;
create index if not exists b2b_sourcing_items_invoice_id_idx on public.b2b_sourcing_items (invoice_id) where invoice_id is not null;
comment on column public.b2b_sourcing_items.invoice_id is
  'Facture de pièces (0325) qui facture cette pièce. Refacturable seulement si cette facture est annulée.';

-- ----------------------------------------------------------------------------
-- generate_advance_invoice_for_mission (0220) : identique, sauf que la reprise
-- d'une facture « générée mais pas émise » ignore les factures de pièces
-- (sinon « Nouvelle facture d'avance » pouvait ré-émettre une facture de pièces).
-- ----------------------------------------------------------------------------
create or replace function public.generate_advance_invoice_for_mission(p_mission_id uuid, p_amount numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mission record;
  v_profile public.profiles;
  v_pending record;
  v_invoiced numeric;
  v_remaining numeric;
  v_amount numeric;
  v_installment int;
  v_year int;
  v_next_number int;
  v_invoice_number text;
  v_invoice_id uuid;
  v_invoice_type text;
begin
  if not public.is_admin() then
    raise exception 'Accès refusé : réservé aux administrateurs';
  end if;

  select * into v_mission from public.b2b_sourcing_missions where id = p_mission_id;
  if not found then
    raise exception 'Mission de sourcing introuvable';
  end if;

  -- Facture déjà générée mais pas encore émise sur Qonto (échec d'émission) : on la reprend.
  select id, invoice_number, total_amount into v_pending
  from public.invoices
  where sourcing_mission_id = p_mission_id and kind = 'advance' and qonto_invoice_id is null
    and sourcing_item_lines is null
  order by issued_at desc
  limit 1;
  if found and (p_amount is null or round(p_amount, 2) = v_pending.total_amount) then
    return jsonb_build_object('already_generated', true, 'invoice_id', v_pending.id, 'invoice_number', v_pending.invoice_number);
  end if;

  if v_mission.status = 'cancelled' then
    raise exception 'Cette mission est annulée, aucune facture ne peut être générée';
  end if;
  if coalesce(v_mission.advance_amount, 0) <= 0 then
    raise exception 'Montant de l''avance manquant';
  end if;

  select coalesce(sum(total_amount), 0) into v_invoiced
  from public.invoices
  where sourcing_mission_id = p_mission_id and kind = 'advance'
    and transmission_status not in ('cancelled');
  v_remaining := round(v_mission.advance_amount - v_invoiced, 2);
  if v_remaining <= 0 then
    raise exception 'Le budget total de la mission est déjà entièrement facturé';
  end if;

  v_amount := round(coalesce(p_amount, v_remaining), 2);
  if v_amount <= 0 then
    raise exception 'Montant de la facture invalide';
  end if;
  if v_amount > v_remaining then
    raise exception 'Montant trop élevé : il reste % € à facturer sur cette mission', to_char(v_remaining, 'FM999999990.00');
  end if;

  select * into v_profile from public.profiles where id = v_mission.user_id;
  if v_profile.id is null then
    raise exception 'Aucun demandeur rattaché à cette mission';
  end if;
  if v_profile.legal_status is null then
    raise exception 'Statut juridique manquant : complétez le profil du membre avant de générer sa facture';
  end if;

  select count(*) + 1 into v_installment from public.invoices where sourcing_mission_id = p_mission_id and kind = 'advance';

  v_invoice_type := case when v_profile.legal_status = 'individual' then 'b2c_retail' else 'b2b_facturx' end;
  v_year := extract(year from now())::int;

  insert into public.invoice_counters (year, last_number) values (v_year, 0)
    on conflict (year) do nothing;

  update public.invoice_counters
  set last_number = last_number + 1
  where year = v_year
  returning last_number into v_next_number;

  v_invoice_number := 'FAC-' || v_year || '-' || lpad(v_next_number::text, 5, '0');

  insert into public.invoices (
    order_id, sourcing_mission_id, kind, profile_id, invoice_number, total_amount,
    legal_status, billing_details, issued_at, invoice_type, transmission_status
  )
  values (
    v_mission.order_id, p_mission_id, 'advance', v_profile.id, v_invoice_number, v_amount,
    v_profile.legal_status, public.invoice_billing_details(v_profile), now(), v_invoice_type, 'not_applicable'
  )
  returning id into v_invoice_id;

  return jsonb_build_object(
    'already_generated', false, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number,
    'invoice_type', v_invoice_type, 'amount', v_amount, 'installment', v_installment,
    'remaining_after', round(v_remaining - v_amount, 2)
  );
end;
$$;

revoke all on function public.generate_advance_invoice_for_mission(uuid, numeric) from public, anon;
grant execute on function public.generate_advance_invoice_for_mission(uuid, numeric) to authenticated;

-- ----------------------------------------------------------------------------
-- Facture des pièces choisies — admin uniquement, mission en cours ouverte
-- sans avance. Crée la facture (non émise : emit-qonto-invoice l'émet ensuite
-- avec invoice_id) et marque les pièces comme facturées.
-- ----------------------------------------------------------------------------
create or replace function public.generate_items_invoice_for_mission(p_mission_id uuid, p_item_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mission record;
  v_profile public.profiles;
  v_ids uuid[];
  v_found int;
  v_bad text;
  v_lines jsonb;
  v_total numeric;
  v_initial_advance numeric;
  v_invoiced numeric;
  v_remaining numeric;
  v_extension numeric := 0;
  v_year int;
  v_next_number int;
  v_invoice_number text;
  v_invoice_id uuid;
  v_invoice_type text;
begin
  if not public.is_admin() then
    raise exception 'Accès refusé : réservé aux administrateurs';
  end if;

  select array_agg(distinct x) into v_ids from unnest(p_item_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then
    raise exception 'Choisis au moins une pièce à facturer';
  end if;

  select * into v_mission from public.b2b_sourcing_missions where id = p_mission_id for update;
  if not found then
    raise exception 'Mission de sourcing introuvable';
  end if;
  if v_mission.status <> 'active' then
    raise exception 'Seule une mission en cours peut recevoir une facture de pièces';
  end if;

  -- Mission ouverte sans avance (0321) : avance de départ = budget actuel - allonges.
  select coalesce(v_mission.advance_amount, 0) - coalesce(sum((e ->> 'amount')::numeric), 0)
  into v_initial_advance
  from jsonb_array_elements(coalesce(v_mission.budget_extensions, '[]'::jsonb)) e;
  if v_initial_advance > 0.005 then
    raise exception 'Facture par pièces réservée aux missions ouvertes sans avance : ici, les pièces sont couvertes par l''avance du membre';
  end if;

  select * into v_profile from public.profiles where id = v_mission.user_id;
  if v_profile.id is null then
    raise exception 'Aucun demandeur rattaché à cette mission';
  end if;
  if v_profile.legal_status is null then
    raise exception 'Statut juridique manquant : complétez le profil du membre avant de générer sa facture';
  end if;

  -- Pièces verrouillées le temps de la facture (jamais deux factures en parallèle).
  perform 1 from public.b2b_sourcing_items where id = any (v_ids) for update;

  select count(*) into v_found
  from public.b2b_sourcing_items where id = any (v_ids) and mission_id = p_mission_id;
  if v_found <> cardinality(v_ids) then
    raise exception 'Une des pièces n''appartient pas à cette mission';
  end if;

  select string_agg(i.title, ', ') into v_bad
  from public.b2b_sourcing_items i where i.id = any (v_ids) and i.status = 'cancelled';
  if v_bad is not null then
    raise exception 'Pièce annulée, impossible à facturer : %', v_bad;
  end if;

  select string_agg(i.title || ' (' || f.invoice_number || ')', ', ') into v_bad
  from public.b2b_sourcing_items i join public.invoices f on f.id = i.invoice_id
  where i.id = any (v_ids) and f.transmission_status <> 'cancelled';
  if v_bad is not null then
    raise exception 'Pièce déjà facturée : %', v_bad;
  end if;

  with priced as (
    select i.id, i.title, i.brand, i.sort_position, i.created_at,
      coalesce(
        i.custom_reseller_price,
        i.locked_unit_price,
        case when i.cost_price is not null
          then floor(i.cost_price * (1 + public.sourcing_mission_margin_rate(v_mission.advance_amount, v_mission.allocated_cost_budget)))
        end
      ) as price
    from public.b2b_sourcing_items i
    where i.id = any (v_ids)
  )
  select
    jsonb_agg(jsonb_build_object('item_id', id, 'title', title, 'brand', brand, 'price', price) order by sort_position nulls last, created_at),
    sum(price),
    string_agg(case when price is null or price <= 0 then title end, ', ')
  into v_lines, v_total, v_bad
  from priced;
  if v_bad is not null then
    raise exception 'Pièce sans prix revendeur : %', v_bad;
  end if;
  v_total := round(v_total, 2);

  -- Reste à facturer d'abord, puis allonge du surplus (même % de marge).
  select coalesce(sum(total_amount), 0) into v_invoiced
  from public.invoices
  where sourcing_mission_id = p_mission_id and kind = 'advance' and transmission_status <> 'cancelled';
  v_remaining := greatest(round(coalesce(v_mission.advance_amount, 0) - v_invoiced, 2), 0);
  if v_total > v_remaining then
    v_extension := round(v_total - v_remaining, 2);
    perform public.extend_sourcing_mission_budget(
      p_mission_id,
      v_extension,
      case when coalesce(v_mission.advance_amount, 0) > 0 then null
        else round(v_extension * (1 - public.sourcing_mission_margin_rate(0, 0)), 2) end
    );
  end if;

  v_invoice_type := case when v_profile.legal_status = 'individual' then 'b2c_retail' else 'b2b_facturx' end;
  v_year := extract(year from now())::int;

  insert into public.invoice_counters (year, last_number) values (v_year, 0)
    on conflict (year) do nothing;

  update public.invoice_counters
  set last_number = last_number + 1
  where year = v_year
  returning last_number into v_next_number;

  v_invoice_number := 'FAC-' || v_year || '-' || lpad(v_next_number::text, 5, '0');

  insert into public.invoices (
    order_id, sourcing_mission_id, kind, profile_id, invoice_number, total_amount,
    legal_status, billing_details, issued_at, invoice_type, transmission_status, sourcing_item_lines
  )
  values (
    v_mission.order_id, p_mission_id, 'advance', v_profile.id, v_invoice_number, v_total,
    v_profile.legal_status, public.invoice_billing_details(v_profile), now(), v_invoice_type, 'not_applicable', v_lines
  )
  returning id into v_invoice_id;

  update public.b2b_sourcing_items set invoice_id = v_invoice_id where id = any (v_ids);

  return jsonb_build_object(
    'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'amount', v_total,
    'items', cardinality(v_ids), 'budget_extension', v_extension
  );
end;
$$;

revoke all on function public.generate_items_invoice_for_mission(uuid, uuid[]) from public, anon;
grant execute on function public.generate_items_invoice_for_mission(uuid, uuid[]) to authenticated;

notify pgrst, 'reload schema';
