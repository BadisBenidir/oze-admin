-- ============================================================================
-- Sourcing sur mesure : prix revendeur des pièces.
-- 1. Mission SANS avance (advance_amount = 0, voir 0321) : marge par défaut de
--    30 % sur le coût d'achat (avant : aucune marge calculable → pas de prix).
-- 2. Prix FIGÉ à l'ajout de la pièce (locked_unit_price) : une allonge ou une
--    modification de l'avance/enveloppe ne recalcule plus les pièces déjà
--    présentes. Recalculé seulement si le coût d'achat de la pièce change.
-- Priorité : prix imposé (custom_reseller_price, 0152) > prix figé > calcul.
-- Même règle côté front : src/utils/sourcingPricing.ts.
-- ============================================================================

-- Taux de marge (sur le coût) d'une mission à l'instant T.
create or replace function public.sourcing_mission_margin_rate(p_advance numeric, p_cost_budget numeric)
returns numeric
language sql
immutable
as $$
  select case when p_advance > 0 then (p_advance - p_cost_budget) / p_advance else 0.30 end;
$$;

alter table public.b2b_sourcing_items add column if not exists locked_unit_price numeric;
comment on column public.b2b_sourcing_items.locked_unit_price is
  'Prix revendeur figé à l''ajout de la pièce (0322) : floor(cost_price * (1 + marge de la mission à ce moment)). Une allonge ne le change pas ; recalculé si cost_price change.';

create or replace function public.lock_sourcing_item_price()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mission record;
begin
  if new.cost_price is null then
    new.locked_unit_price := null;
    return new;
  end if;
  select advance_amount, allocated_cost_budget into v_mission
  from public.b2b_sourcing_missions where id = new.mission_id;
  new.locked_unit_price := floor(new.cost_price * (1 + public.sourcing_mission_margin_rate(v_mission.advance_amount, v_mission.allocated_cost_budget)));
  return new;
end;
$$;

drop trigger if exists trg_lock_sourcing_item_price on public.b2b_sourcing_items;
create trigger trg_lock_sourcing_item_price
  before insert or update of cost_price on public.b2b_sourcing_items
  for each row execute function public.lock_sourcing_item_price();

-- Pièces déjà présentes : on fige leur prix actuel (même calcul qu'aujourd'hui,
-- 30 % pour les missions sans avance).
update public.b2b_sourcing_items i
set locked_unit_price = floor(i.cost_price * (1 + public.sourcing_mission_margin_rate(m.advance_amount, m.allocated_cost_budget)))
from public.b2b_sourcing_missions m
where m.id = i.mission_id and i.cost_price is not null and i.locked_unit_price is null;

create or replace view public.reseller_sourcing_items as
select
  i.id,
  i.mission_id,
  i.title,
  i.brand,
  i.photos,
  i.status,
  i.created_at,
  p.description,
  p.condition,
  p.material,
  p.colors,
  p.serial_number,
  p.defects,
  p.defect_images,
  c.name as category_name,
  case
    when not m.show_unit_prices then null
    when i.custom_reseller_price is not null then i.custom_reseller_price
    when i.locked_unit_price is not null then i.locked_unit_price
    when i.cost_price is not null and m.advance_amount > 0
      then floor(i.cost_price * (1 + (m.advance_amount - m.allocated_cost_budget) / m.advance_amount))
    when i.cost_price is not null
      then floor(i.cost_price * 1.30)
    else null
  end as unit_price
from public.b2b_sourcing_items i
join public.b2b_sourcing_missions m on m.id = i.mission_id
left join public.products p on p.id = i.product_id
left join public.categories c on c.id = p.category_id
where m.is_published_to_reseller = true
  and i.status != 'cancelled'
  and m.user_id = auth.uid();

grant select on public.reseller_sourcing_items to authenticated;

CREATE OR REPLACE FUNCTION public.reseller_validate_sourcing_mission(p_mission_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_mission record;
  v_reseller_email text;
  v_order_id uuid;
  v_item_count integer;
  v_margin_rate numeric;
  v_total_billed numeric;
begin
  if not public.reseller_can_transact() then
    raise exception 'Accès découverte : validation de mission non autorisée sur ce compte';
  end if;

  select * into v_mission from public.b2b_sourcing_missions where id = p_mission_id for update;
  if v_mission is null then
    raise exception 'Mission introuvable';
  end if;

  if v_mission.user_id is distinct from auth.uid() then
    raise exception 'Accès refusé';
  end if;

  if v_mission.status <> 'active' then
    raise exception 'Cette mission n''est plus en cours de sélection';
  end if;
  if not v_mission.is_published_to_reseller then
    raise exception 'Cette mission n''est pas encore prête à être validée';
  end if;

  -- Mission sans avance (0321) : 30 % par défaut sur le coût d'achat.
  v_margin_rate := case when v_mission.advance_amount > 0
    then (v_mission.advance_amount - v_mission.allocated_cost_budget) / v_mission.advance_amount
    else 0.30
  end;

  create temporary table tmp_sourcing_alloc (
    item_id uuid primary key,
    product_id uuid,
    cost_price numeric,
    custom_reseller_price numeric,
    locked_unit_price numeric,
    alloc numeric
  ) on commit drop;

  insert into tmp_sourcing_alloc (item_id, product_id, cost_price, custom_reseller_price, locked_unit_price)
  select i.id, i.product_id, i.cost_price, i.custom_reseller_price, i.locked_unit_price
  from public.b2b_sourcing_items i
  where i.mission_id = p_mission_id and i.status <> 'cancelled';

  select count(*) into v_item_count from tmp_sourcing_alloc;
  if v_item_count = 0 then
    raise exception 'Aucune pièce à valider sur cette mission';
  end if;

  if exists (select 1 from tmp_sourcing_alloc where product_id is null) then
    raise exception 'Certaines pièces ne sont pas encore finalisées par notre équipe — contactez-nous avant de valider';
  end if;

  perform 1 from public.products p join tmp_sourcing_alloc t on t.product_id = p.id for update;

  if exists (
    select 1 from tmp_sourcing_alloc t join public.products p on p.id = t.product_id
    where p.status not in ('draft', 'sourced-b2b')
  ) then
    raise exception 'Certaines pièces ne sont plus disponibles — contactez notre équipe';
  end if;

  -- Prix effectif = celui imposé manuellement, sinon le calcul automatique
  -- (même règle que SourcingMissionDetailModal.tsx / reseller_sourcing_
  -- items.unit_price). Bloque plutôt que de facturer 0 € si ni l'un ni
  -- l'autre n'est disponible (cost_price manquant et pas de prix imposé) —
  -- ne devrait jamais arriver pour une pièce déjà liée à un produit, mais
  -- jamais silencieusement à moitié gratuit si ça arrivait quand même.
  update tmp_sourcing_alloc
  set alloc = coalesce(custom_reseller_price, locked_unit_price, case when cost_price is not null and v_margin_rate is not null then floor(cost_price * (1 + v_margin_rate)) else null end);

  if exists (select 1 from tmp_sourcing_alloc where alloc is null) then
    raise exception 'Le prix de certaines pièces n''a pas pu être déterminé — contactez notre équipe';
  end if;

  select coalesce(sum(alloc), 0) into v_total_billed from tmp_sourcing_alloc;

  select coalesce((select p.email from public.profiles p where p.id = v_mission.user_id), r.contact_email)
    into v_reseller_email from public.resellers r where r.id = v_mission.reseller_id;

  insert into public.orders (
    order_number, email, status, total_amount, subtotal, shipping_cost, currency,
    payment_status, reseller_id, placed_by_profile_id,
    order_channel, approval_status, approved_at
  ) values (
    public.next_sourcing_order_number(v_mission.reference), v_reseller_email, 'confirmed', v_total_billed, v_total_billed, 0, 'EUR',
    'paid', v_mission.reseller_id, v_mission.user_id,
    'b2b', 'approved', now()
  )
  returning id into v_order_id;

  insert into public.order_items (order_id, product_id, quantity, unit_price, line_total, product_snapshot)
  select v_order_id, p.id, 1, t.alloc, t.alloc, to_jsonb(p.*)
  from tmp_sourcing_alloc t
  join public.products p on p.id = t.product_id;

  update public.products p
  set status = 'sold-b2b', reserved_by_reseller_id = v_mission.reseller_id, reserved_by_order_id = v_order_id, reserved_at = now()
  from tmp_sourcing_alloc t
  where p.id = t.product_id;

  update public.b2b_sourcing_items
  set status = 'validated'
  where mission_id = p_mission_id and status <> 'cancelled';

  update public.b2b_sourcing_missions
  set status = 'completed', order_id = v_order_id
  where id = p_mission_id;

  return jsonb_build_object('order_id', v_order_id, 'order_number', (select order_number from public.orders where id = v_order_id), 'total_billed', v_total_billed);
end;
$function$
;

notify pgrst, 'reload schema';
