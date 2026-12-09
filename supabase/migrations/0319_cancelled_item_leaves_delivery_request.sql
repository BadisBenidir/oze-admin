-- Article annulé alors qu'il attendait dans une demande de livraison (pas
-- encore de bordereau) : il restait affiché dans la demande et pouvait partir
-- dans le colis (cas réel : Key Pole 50 de Gaylord Zandrini, annulé en
-- « Rupture de stock » mais toujours dans sa demande).
-- Désormais, quel que soit le chemin d'annulation (article, commande, membre),
-- l'article annulé sort de la demande. Une demande gratuite qui se retrouve
-- vide est annulée ; une demande au port payé vide reste en place (le
-- remboursement du port se décide à la main).

create or replace function public.order_item_cancel_leaves_shipment()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled'
     and new.shipment_id is not null and new.parcel_id is null
     and new.fulfillment_status = 'delivery_requested' then
    new.shipment_id := null;
  end if;
  return new;
end;
$$;

drop trigger if exists order_item_cancel_leaves_shipment on public.order_items;
create trigger order_item_cancel_leaves_shipment
  before update of status on public.order_items
  for each row execute function public.order_item_cancel_leaves_shipment();

create or replace function public.order_item_cancel_close_empty_shipment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.shipment_id is not null and new.shipment_id is null and new.status = 'cancelled' then
    if not exists (select 1 from public.order_items where shipment_id = old.shipment_id)
       and not exists (select 1 from public.shipment_parcels where shipment_id = old.shipment_id and status in ('label_created', 'shipped', 'delivered')) then
      update public.shipments
      set status = 'cancelled', cancelled_at = coalesce(cancelled_at, now()), updated_at = now()
      where id = old.shipment_id and status = 'requested' and coalesce(shipping_cost, 0) = 0;
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists order_item_cancel_close_empty_shipment on public.order_items;
create trigger order_item_cancel_close_empty_shipment
  after update on public.order_items
  for each row
  when (old.shipment_id is not null and new.shipment_id is null and new.status = 'cancelled')
  execute function public.order_item_cancel_close_empty_shipment();

-- Rattrapage : articles déjà annulés encore dans une demande sans bordereau.
update public.order_items
set shipment_id = null
where status = 'cancelled'
  and shipment_id is not null
  and parcel_id is null
  and fulfillment_status = 'delivery_requested'
  and shipment_id in (select id from public.shipments where status <> 'cancelled');
