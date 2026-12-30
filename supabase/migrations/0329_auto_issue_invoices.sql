-- Factures émises automatiquement au paiement + rattrapage des commandes
-- payées restées sans facture.
--
-- Jusqu'ici, la facture d'une commande n'était créée que lorsque le client la
-- téléchargeait (ou qu'un admin la générait) : au 30/12/2026, 437 commandes
-- payées (B2B et site) n'avaient aucune facture, et l'« Export groupé des
-- factures » de Comptabilité n'en contenait donc qu'une partie (signalé par
-- le cabinet comptable).
--
-- 1. issue_order_invoice : le cœur de generate_invoice_for_order, sans le
--    contrôle d'accès (réservé au serveur : aucun droit pour anon /
--    authenticated). generate_invoice_for_order garde son contrôle d'accès
--    puis l'appelle : comportement inchangé pour l'espace pro et l'admin.
-- 2. orders_auto_issue_invoice : trigger DIFFÉRÉ (fin de transaction, une
--    fois le montant de la commande définitif) qui émet la facture dès que
--    la commande B2B / site passe payée. Ne bloque jamais un paiement : un
--    refus (statut juridique manquant, sourcing déjà facturé par la mission,
--    commande annulée…) est seulement noté ; la facture sera émise à la
--    demande comme avant.
-- 3. Rattrapage : factures émises pour toutes les commandes payées non
--    archivées qui n'en ont pas, dans l'ordre chronologique des commandes.
--    Date d'émission : aujourd'hui ; TVA : celle de la date de la commande
--    (invoices_stamp_vat_rate, 0281). Aucun email n'est envoyé.

create or replace function public.issue_order_invoice(p_order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_order record;
  v_profile public.profiles;
  v_existing_id uuid;
  v_advance record;
  v_year int;
  v_next_number int;
  v_invoice_number text;
  v_invoice_id uuid;
  v_invoice_type text;
begin
  select * into v_order from public.orders where id = p_order_id;
  if v_order is null then
    raise exception 'Commande introuvable';
  end if;

  select id into v_existing_id from public.invoices where order_id = p_order_id and kind = 'order';
  if v_existing_id is not null then
    return jsonb_build_object('already_generated', true, 'invoice_id', v_existing_id);
  end if;

  -- Mission de sourcing : TOUTES ses factures d'avance sont rattachées à la commande.
  select i.id, i.invoice_number into v_advance
  from public.invoices i
  join public.b2b_sourcing_missions m on m.id = i.sourcing_mission_id
  where m.order_id = p_order_id and i.kind = 'advance'
  order by i.issued_at
  limit 1;
  if found then
    update public.invoices i set order_id = p_order_id
    from public.b2b_sourcing_missions m
    where m.id = i.sourcing_mission_id and m.order_id = p_order_id and i.kind = 'advance';
    return jsonb_build_object('already_generated', true, 'invoice_id', v_advance.id, 'invoice_number', v_advance.invoice_number, 'advance', true);
  end if;

  if exists (select 1 from public.b2b_sourcing_missions where order_id = p_order_id and order_generated_by_admin) then
    raise exception 'Commande de sourcing sur mesure : la vente est déjà facturée par la mission (%), aucune facture séparée', v_order.order_number;
  end if;

  if v_order.status in ('cancelled', 'canceled') then
    raise exception 'Cette commande est annulée, aucune facture ne peut être générée';
  end if;

  if not (
    v_order.payment_status in ('paid', 'succeeded')
    or v_order.status in ('confirmed', 'shipped', 'delivered')
  ) then
    raise exception 'Cette commande n''est pas encore payée';
  end if;

  select * into v_profile from public.profiles where id = coalesce(v_order.placed_by_profile_id, (select id from public.profiles where email = v_order.email limit 1));
  if v_profile.id is null then
    raise exception 'Impossible de résoudre le profil client de cette commande';
  end if;
  if v_profile.legal_status is null then
    raise exception 'Statut juridique manquant : complétez le profil du client avant de générer sa facture';
  end if;

  v_invoice_type := case when v_profile.legal_status = 'individual' then 'b2c_retail' else 'b2b_facturx' end;

  v_year := extract(year from v_order.created_at)::int;

  insert into public.invoice_counters (year, last_number) values (v_year, 0)
    on conflict (year) do nothing;

  update public.invoice_counters
  set last_number = last_number + 1
  where year = v_year
  returning last_number into v_next_number;

  v_invoice_number := 'FAC-' || v_year || '-' || lpad(v_next_number::text, 5, '0');

  insert into public.invoices (order_id, profile_id, invoice_number, total_amount, legal_status, billing_details, issued_at, invoice_type, transmission_status)
  values (p_order_id, v_profile.id, v_invoice_number, v_order.total_amount, v_profile.legal_status, public.invoice_billing_details(v_profile), now(), v_invoice_type, 'not_applicable')
  returning id into v_invoice_id;

  return jsonb_build_object('already_generated', false, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'invoice_type', v_invoice_type);
end;
$function$;

revoke all on function public.issue_order_invoice(uuid) from public, anon, authenticated;

create or replace function public.generate_invoice_for_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_order record;
begin
  select * into v_order from public.orders where id = p_order_id;
  if v_order is null then
    raise exception 'Commande introuvable';
  end if;

  if not (
    public.is_admin()
    or v_order.placed_by_profile_id = auth.uid()
    or v_order.email = (select email from public.profiles where id = auth.uid())
  ) then
    raise exception 'Accès refusé à cette commande';
  end if;

  return public.issue_order_invoice(p_order_id);
end;
$function$;

create or replace function public.orders_auto_issue_invoice()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_order record;
begin
  -- État final de la commande (trigger différé : fin de transaction).
  select id, order_number, order_channel, payment_status, archived_at into v_order
  from public.orders where id = new.id;
  if v_order.id is null
     or v_order.payment_status not in ('paid', 'succeeded')
     or v_order.order_channel not in ('b2b', 'web')
     or v_order.archived_at is not null
     or exists (select 1 from public.invoices where order_id = v_order.id and kind = 'order') then
    return null;
  end if;
  begin
    perform public.issue_order_invoice(v_order.id);
  exception when others then
    raise notice 'Facture non émise automatiquement pour % : %', v_order.order_number, sqlerrm;
  end;
  return null;
end;
$function$;

revoke all on function public.orders_auto_issue_invoice() from public, anon, authenticated;

drop trigger if exists orders_auto_issue_invoice on public.orders;
create constraint trigger orders_auto_issue_invoice
  after insert or update of payment_status on public.orders
  deferrable initially deferred
  for each row
  when (new.payment_status in ('paid', 'succeeded'))
  execute function public.orders_auto_issue_invoice();

-- Rattrapage des commandes payées sans facture.
do $$
declare
  r record;
  v_ok int := 0;
  v_skipped int := 0;
begin
  for r in
    select o.id, o.order_number
    from public.orders o
    where o.payment_status in ('paid', 'succeeded')
      and o.order_channel in ('b2b', 'web')
      and o.archived_at is null
      and not exists (select 1 from public.invoices i where i.order_id = o.id and i.kind = 'order')
    order by o.created_at, o.order_number
  loop
    begin
      perform public.issue_order_invoice(r.id);
      v_ok := v_ok + 1;
    exception when others then
      v_skipped := v_skipped + 1;
      raise notice 'Sans facture : % (%)', r.order_number, sqlerrm;
    end;
  end loop;
  raise notice 'Rattrapage : % facture(s) émise(s), % commande(s) laissée(s) sans facture', v_ok, v_skipped;
end;
$$;

notify pgrst, 'reload schema';
