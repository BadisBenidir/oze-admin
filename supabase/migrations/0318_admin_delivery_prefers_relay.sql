-- Demandes de livraison créées par l'équipe (admin_request_delivery_for_item) :
-- toujours en POINT RELAIS quand on en connaît un. Avant, la destination
-- reprenait la dernière demande puis default_delivery_type du profil, qui
-- vaut souvent « domicile » même quand le membre a enregistré un point relais
-- favori (cas réel : Antoine Pirard, Eupen, demande créée à domicile, et
-- Sendcloud n'a aucune option domicile pour la Belgique).
-- Ordre : point relais favori du profil, puis point relais de la dernière
-- demande, et seulement à défaut le domicile.
-- Corrige aussi les demandes en attente (sans bordereau) créées à domicile
-- alors que le membre a un point relais favori.

create or replace function public.admin_request_delivery_for_item(p_item_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_item record;
  v_last record;
  v_profile record;
  v_pending uuid;
  v_shipment_id uuid;
  v_delivery_type text;
  v_parcel_point jsonb;
  v_instructions text;
  v_new_status text;
begin
  if not public.is_admin() then
    raise exception 'Accès refusé : réservé aux administrateurs';
  end if;

  select oi.*, o.reseller_id, o.order_channel, o.placed_by_profile_id into v_item
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  where oi.id = p_item_id
  for update of oi;
  if not found then
    raise exception 'Article introuvable';
  end if;
  if v_item.status <> 'active' or v_item.order_channel <> 'b2b' then
    raise exception 'Article annulé ou hors B2B';
  end if;
  if v_item.shipment_id is not null then
    raise exception 'Cet article fait déjà partie d''une demande de livraison';
  end if;
  if v_item.fulfillment_status not in ('ordered', 'received', 'ready_to_ship') then
    raise exception 'Cet article est déjà en cours d''expédition';
  end if;
  if v_item.placed_by_profile_id is null then
    raise exception 'Acheteur introuvable pour cet article';
  end if;

  -- Demande en attente de ce même acheteur, sans bordereau : on y ajoute l'article.
  select s.id into v_pending
  from public.shipments s
  where s.requested_by_profile_id = v_item.placed_by_profile_id
    and s.reseller_id = v_item.reseller_id
    and s.status = 'requested'
    and not exists (
      select 1 from public.shipment_parcels sp
      where sp.shipment_id = s.id and sp.status in ('label_created', 'shipped', 'delivered')
    )
  order by s.created_at desc
  limit 1;

  if v_pending is not null then
    v_shipment_id := v_pending;
  else
    -- Destination : toujours en point relais quand on en connaît un.
    select default_relay_point, delivery_instructions into v_profile
    from public.profiles where id = v_item.placed_by_profile_id;

    select delivery_type, parcel_point, delivery_instructions into v_last
    from public.shipments
    where requested_by_profile_id = v_item.placed_by_profile_id and cancelled_at is null
    order by created_at desc
    limit 1;

    if v_profile.default_relay_point is not null
       and coalesce(to_jsonb(v_profile.default_relay_point)->>'address', '') <> '' then
      v_delivery_type := 'point_relais';
      v_parcel_point := to_jsonb(v_profile.default_relay_point);
    elsif v_last.delivery_type = 'point_relais' and v_last.parcel_point is not null then
      v_delivery_type := 'point_relais';
      v_parcel_point := v_last.parcel_point;
    else
      v_delivery_type := 'domicile';
      v_parcel_point := null;
    end if;
    v_instructions := coalesce(v_last.delivery_instructions, v_profile.delivery_instructions);

    insert into public.shipments (reseller_id, requested_by_profile_id, delivery_type, parcel_point, delivery_instructions, shipping_cost)
    values (v_item.reseller_id, v_item.placed_by_profile_id, v_delivery_type, v_parcel_point, v_instructions, 0)
    returning id into v_shipment_id;
  end if;

  update public.order_items
  set shipment_id = v_shipment_id,
      received_at = coalesce(received_at, now()),
      ready_to_ship_at = coalesce(ready_to_ship_at, now()),
      delivery_requested_at = now(),
      fulfillment_status = 'delivery_requested'
  where id = p_item_id;

  v_new_status := public.recompute_shipment_status(v_shipment_id);

  return jsonb_build_object(
    'shipment_id', v_shipment_id,
    'added_to_existing', v_pending is not null,
    'delivery_type', coalesce(v_delivery_type, (select delivery_type from public.shipments where id = v_shipment_id)),
    'shipment_status', v_new_status
  );
end;
$function$;

-- Demandes en attente, sans aucun bordereau, à domicile alors que le membre
-- a un point relais favori : basculées sur ce point relais.
update public.shipments s
set delivery_type = 'point_relais', parcel_point = to_jsonb(p.default_relay_point)
from public.profiles p
where p.id = s.requested_by_profile_id
  and s.status = 'requested'
  and s.delivery_type = 'domicile'
  and coalesce(s.shipping_cost, 0) = 0 -- jamais un envoi à domicile payé
  and p.default_relay_point is not null
  and coalesce(to_jsonb(p.default_relay_point)->>'address', '') <> ''
  and not exists (
    select 1 from public.shipment_parcels sp
    where sp.shipment_id = s.id and sp.status in ('label_created', 'shipped', 'delivered')
  );
