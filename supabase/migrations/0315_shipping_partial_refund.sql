-- Remboursement (partiel) des frais de port d'une demande de livraison,
-- depuis le SAV, en crédit portefeuille ou sur la carte.
--
-- shipments.shipping_refunded_amount : total déjà remboursé (plusieurs
-- remboursements partiels possibles, jamais plus que shipping_cost).
-- Rempli pour l'existant à partir de shipping_refund_status='succeeded'
-- (remboursement du port entier, seul cas possible jusqu'ici dans la compta).
--
-- Annulation :
--   drop function if exists public.admin_reserve_shipping_refund(uuid, numeric, text);
--   alter table public.shipments drop column if exists shipping_refunded_amount;

alter table public.shipments
  add column if not exists shipping_refunded_amount numeric(10,2) not null default 0;

update public.shipments
set shipping_refunded_amount = coalesce(shipping_cost, 0)
where shipping_refund_status = 'succeeded' and shipping_refunded_amount = 0;

-- Réserve le montant (verrou + plafond) avant de rembourser ; un montant
-- négatif annule une réservation dont le remboursement a échoué.
create or replace function public.admin_reserve_shipping_refund(
  p_shipment_id uuid,
  p_amount numeric,
  p_method text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s public.shipments%rowtype;
  v_new numeric;
begin
  if p_method not in ('wallet', 'stripe') then
    raise exception 'Mode de remboursement invalide : %', p_method;
  end if;
  select * into v_s from public.shipments where id = p_shipment_id for update;
  if not found then
    raise exception 'Demande de livraison introuvable';
  end if;
  v_new := round(coalesce(v_s.shipping_refunded_amount, 0) + p_amount, 2);
  if p_amount = 0 or v_new < 0 or v_new > coalesce(v_s.shipping_cost, 0) then
    raise exception 'Montant invalide : reste remboursable % €', coalesce(v_s.shipping_cost, 0) - coalesce(v_s.shipping_refunded_amount, 0);
  end if;
  if p_amount > 0 and p_method = 'stripe' and v_s.stripe_session_id is null then
    raise exception 'Aucun paiement par carte des frais de port sur cette demande : choisissez le crédit';
  end if;
  update public.shipments
  set shipping_refunded_amount = v_new,
      shipping_refund_method = p_method,
      shipping_refund_status = case when v_new > 0 then 'succeeded' else 'failed' end,
      updated_at = now()
  where id = p_shipment_id;
  return jsonb_build_object(
    'refunded_total', v_new,
    'shipping_cost', v_s.shipping_cost,
    'stripe_session_id', v_s.stripe_session_id,
    'reseller_id', v_s.reseller_id,
    'profile_id', v_s.requested_by_profile_id
  );
end;
$$;

revoke all on function public.admin_reserve_shipping_refund(uuid, numeric, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
