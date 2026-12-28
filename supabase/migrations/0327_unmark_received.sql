-- Onglet « Prêt à la livraison » : annuler une réception pointée trop tôt
-- (ex. deux colis fournisseurs pointés reçus alors qu'un seul est arrivé).
--   - ligne reçue / prête (pas encore demandée) : repasse « en acheminement »
--     (le revendeur ne peut plus en demander la livraison) ;
--   - ligne dont la livraison est déjà demandée (pas encore d'étiquette) :
--     reste dans sa demande, seule la date de réception est effacée — la
--     demande apparaît alors « incomplète » dans Demandes de livraison ;
--   - produit (vendu ou non) : products.received_at effacé, sinon une
--     nouvelle vente naîtrait « prête » (order_items_inherit_product_received).
-- Aucune notification revendeur. Étiquette créée / expédié : jamais touché.
create or replace function public.admin_unmark_received(p_item_ids uuid[], p_product_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_back_to_transit int := 0;
  v_requested int := 0;
  v_products int := 0;
begin
  if not public.is_admin() then
    raise exception 'Accès refusé';
  end if;

  update public.order_items oi
  set fulfillment_status = 'ordered', received_at = null, ready_to_ship_at = null
  from public.orders o
  where oi.order_id = o.id
    and oi.id = any(coalesce(p_item_ids, '{}'))
    and oi.status = 'active'
    and oi.fulfillment_status in ('received', 'ready_to_ship')
    and oi.shipment_id is null
    and o.order_channel = 'b2b';
  get diagnostics v_back_to_transit = row_count;

  update public.order_items
  set received_at = null
  where id = any(coalesce(p_item_ids, '{}'))
    and status = 'active'
    and fulfillment_status = 'delivery_requested'
    and received_at is not null;
  get diagnostics v_requested = row_count;

  update public.products
  set received_at = null
  where received_at is not null
    and (id = any(coalesce(p_product_ids, '{}'))
         or id in (select product_id from public.order_items
                   where id = any(coalesce(p_item_ids, '{}'))
                     and product_id is not null
                     and fulfillment_status in ('ordered', 'delivery_requested')));
  get diagnostics v_products = row_count;

  return jsonb_build_object('back_to_transit', v_back_to_transit, 'requested_unreceived', v_requested, 'updated_products', v_products);
end;
$$;
revoke all on function public.admin_unmark_received(uuid[], uuid[]) from public, anon;
grant execute on function public.admin_unmark_received(uuid[], uuid[]) to authenticated;

notify pgrst, 'reload schema';
