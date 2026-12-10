-- Fin du programme « 1 portefeuille offert tous les 1 000 € rechargés ».
-- Les recharges (carte : credit_wallet_topup, virement : credit_wallet_transfer)
-- ne créent plus de portefeuille offert. Corps identiques par ailleurs.
-- Les portefeuilles déjà gagnés (b2b_gift_rewards pending / assigned) restent
-- dus et suivis dans l'admin (Espace B2B → Portefeuilles offerts).

CREATE OR REPLACE FUNCTION public.credit_wallet_topup(p_profile_id uuid, p_reseller_id uuid, p_amount numeric, p_stripe_session_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_existing_id uuid;
  v_total numeric;
begin
  select id into v_existing_id from public.wallet_transactions where stripe_session_id = p_stripe_session_id;
  if v_existing_id is not null then
    return jsonb_build_object('already_processed', true, 'transaction_id', v_existing_id);
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Montant de recharge invalide';
  end if;

  v_total := p_amount;

  update public.profiles set wallet_balance = wallet_balance + v_total where id = p_profile_id;

  insert into public.wallet_transactions (profile_id, reseller_id, amount, type, status, stripe_session_id, note, paid_amount)
  values (p_profile_id, p_reseller_id, v_total, 'rechargement', 'success', p_stripe_session_id, null, p_amount)
  returning id into v_existing_id;

  return jsonb_build_object(
    'already_processed', false, 'transaction_id', v_existing_id,
    'amount_paid', p_amount, 'bonus', 0, 'total_credited', v_total,
    'gifts_assigned', 0
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.credit_wallet_transfer(p_bank_transaction_id uuid, p_profile_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tx public.bank_transactions;
  v_profile public.profiles;
  v_existing uuid;
  v_bonus numeric;
  v_total numeric;
  v_wt uuid;
  v_reseller uuid;
begin
  -- Serveur (qonto-sync : auth.uid() nul) ou admin.
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Accès refusé : réservé aux administrateurs';
  end if;

  select * into v_tx from public.bank_transactions where id = p_bank_transaction_id for update;
  if not found then raise exception 'Transaction Qonto introuvable'; end if;
  if v_tx.side <> 'credit' or coalesce(v_tx.qonto_status, 'completed') <> 'completed' or v_tx.amount <= 0 then
    raise exception 'Seul un virement entrant reçu peut recharger un portefeuille';
  end if;

  -- Anti-doublon : une transaction Qonto = un seul crédit.
  select id into v_existing from public.wallet_transactions where bank_transaction_id = p_bank_transaction_id;
  if v_existing is not null then
    return jsonb_build_object('already_processed', true, 'transaction_id', v_existing);
  end if;

  select * into v_profile from public.profiles where id = p_profile_id for update;
  if not found then raise exception 'Membre introuvable'; end if;

  select rc.reseller_id into v_reseller from public.reseller_contacts rc where rc.profile_id = p_profile_id limit 1;
  if v_reseller is null then raise exception 'Ce membre n''est rattaché à aucun revendeur'; end if;

  v_bonus := public.wallet_transfer_bonus(v_tx.amount);
  v_total := v_tx.amount + v_bonus;

  update public.profiles
  set wallet_balance = wallet_balance + v_total,
      wallet_bonus_balance = wallet_bonus_balance + v_bonus
  where id = p_profile_id;

  insert into public.wallet_transactions (profile_id, reseller_id, amount, type, status, note, paid_amount, bonus_amount, bank_transaction_id)
  values (p_profile_id, v_reseller, v_total, 'rechargement', 'success',
          'Recharge par virement (+' || to_char(v_tx.amount, 'FM999999990.00') || ' €)'
            || case when v_bonus > 0 then ' + Bonus virement (+' || to_char(v_bonus, 'FM999999990.00') || ' €)' else '' end,
          v_tx.amount, v_bonus, p_bank_transaction_id)
  returning id into v_wt;

  update public.bank_transactions
  set reconciliation_status = 'matched', matched_type = 'wallet_topup',
      note = 'Recharge portefeuille ' || coalesce(v_profile.wallet_transfer_reference, '') || ' — '
             || trim(coalesce(v_profile.first_name, '') || ' ' || coalesce(v_profile.last_name, '')),
      updated_at = now()
  where id = p_bank_transaction_id;

  return jsonb_build_object('already_processed', false, 'transaction_id', v_wt, 'amount_paid', v_tx.amount,
                            'bonus', v_bonus, 'total_credited', v_total, 'profile_id', p_profile_id);
end;
$function$;
