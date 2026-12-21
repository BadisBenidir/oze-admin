-- ============================================================================
-- Sourcing sur mesure : bouton « Mélanger » (ordre aléatoire des pièces).
-- sort_position : ordre d'affichage (admin + portail revendeur). NULL = pièce
-- ajoutée après le dernier mélange → affichée en premier (plus récentes d'abord).
-- ============================================================================

alter table public.b2b_sourcing_items add column if not exists sort_position integer;

create or replace function public.admin_shuffle_sourcing_items(p_mission_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if not public.is_admin() then
    raise exception 'Accès refusé : réservé aux administrateurs';
  end if;

  with ranked as (
    select id, row_number() over (order by random()) as rn
    from public.b2b_sourcing_items
    where mission_id = p_mission_id
  )
  update public.b2b_sourcing_items i
  set sort_position = r.rn
  from ranked r
  where r.id = i.id;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.admin_shuffle_sourcing_items(uuid) from public, anon;
grant execute on function public.admin_shuffle_sourcing_items(uuid) to authenticated;

-- Vue revendeur : expose sort_position (ajoutée en dernière colonne).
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
    when i.cost_price is not null
      then floor(i.cost_price * (1 + public.sourcing_mission_margin_rate(m.advance_amount, m.allocated_cost_budget)))
    else null
  end as unit_price,
  i.sort_position
from public.b2b_sourcing_items i
join public.b2b_sourcing_missions m on m.id = i.mission_id
left join public.products p on p.id = i.product_id
left join public.categories c on c.id = p.category_id
where m.is_published_to_reseller = true
  and i.status != 'cancelled'
  and m.user_id = auth.uid();

grant select on public.reseller_sourcing_items to authenticated;

notify pgrst, 'reload schema';
