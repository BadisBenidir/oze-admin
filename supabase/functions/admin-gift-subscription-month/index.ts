// Edge Function : admin-gift-subscription-month
//
// Geste commercial (SAV) : un mois de pass Club offert à un abonné.
//   - abonnement en cours (active / past_due) : coupon Stripe 100 % « once »
//     ajouté aux remises existantes → la PROCHAINE échéance est à 0 €, les
//     suivantes reprennent normalement ;
//   - mois offert déjà en cours (trialing) : essai prolongé d'un mois ;
//   - abonnement résilié / terminé : nouvel abonnement Stripe au même pass,
//     en période d'essai d'un mois et résilié d'office à la fin (sans
//     engagement, aucun prélèvement). Le compte est réactivé tout de suite ;
//     le webhook (customer.subscription.deleted) le suspend à la fin du mois
//     si l'abonné n'a pas repris son abonnement.
//
// Body : { resellerId, ticketId? } (ticketId : trace dans le journal du ticket SAV).
// Action "preview" ({ action: 'preview', resellerId }) : ce qui sera fait, sans rien changer.
// Réservé à l'équipe avec le droit « accounts ».
//
// Secrets : STRIPE_SECRET_KEY, STRIPE_PRICE_DROPS / STRIPE_PRICE_REVENDEUR.

import { createClient } from 'npm:@supabase/supabase-js@2';
import Stripe from 'https://esm.sh/stripe@17.7.0?target=deno';
import { hasAdminAccess } from '../_shared/adminAccess.ts';
import { currentPriceId, planFromPriceId, type ClubPlan } from '../_shared/clubPlans.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const GIFT_COUPON = 'admin_gift_month_100_once';
const ACTIVE = ['active', 'past_due'];

/** Même jour le mois suivant (31/01 → 28/02 ou 29/02). */
const plusOneMonth = (from: Date) => {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
};

const periodEnd = (sub: Stripe.Subscription): number | null =>
  (sub as unknown as { current_period_end?: number }).current_period_end ??
  (sub.items.data[0] as unknown as { current_period_end?: number } | undefined)?.current_period_end ??
  null;

const frDate = (d: Date) => d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY');
    if (!stripeSecretKey) return json({ error: 'STRIPE_SECRET_KEY manquant côté serveur' }, 500);

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Non authentifié' }, 401);
    const callerClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await callerClient.auth.getUser();
    if (!user) return json({ error: 'Non authentifié' }, 401);
    if (!(await hasAdminAccess(callerClient, user.id, 'accounts'))) return json({ error: 'Action réservée aux administrateurs (droit « comptes »)' }, 403);

    const { action = 'gift', resellerId, ticketId } = await req.json();
    if (!resellerId || !['preview', 'gift', 'revoke'].includes(action)) return json({ error: 'Requête invalide' }, 400);

    const admin = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: reseller } = await admin
      .from('resellers')
      .select('id, account_type, status, stripe_customer_id, stripe_subscription_id, subscription_plan')
      .eq('id', resellerId)
      .maybeSingle();
    if (!reseller) return json({ error: 'Abonné introuvable' }, 404);
    if (reseller.account_type !== 'subscriber') return json({ error: "Ce compte n'est pas un abonné du Club" }, 400);

    const stripe = new Stripe(stripeSecretKey, { apiVersion: '2024-06-20' });
    const sub = reseller.stripe_subscription_id
      ? await stripe.subscriptions.retrieve(reseller.stripe_subscription_id).catch(() => null)
      : null;

    // Journal du ticket SAV (facultatif, jamais bloquant).
    const logTicket = async (text: string) => {
      if (!ticketId) return;
      const { error } = await admin.from('sav_ticket_events').insert({ ticket_id: ticketId, actor_id: user.id, action: 'subscription_gift', new_value: text });
      if (error) console.warn('[admin-gift-subscription-month] journal SAV :', error.message);
    };

    // Mois offert annulable ? (abonnement créé par un mois offert, ou coupon
    // « mois offert » en attente sur un abonnement en cours).
    const isGiftSub = !!sub && sub.metadata?.gift === 'sav_free_month' && ['trialing', 'active', 'past_due'].includes(sub.status);
    let giftDiscountId: string | null = null;
    if (sub && !isGiftSub && ACTIVE.includes(sub.status)) {
      const exp = await stripe.subscriptions.retrieve(sub.id, { expand: ['discounts'] });
      const d = ((exp.discounts || []) as (string | Stripe.Discount)[]).find((x) => typeof x === 'object' && x.coupon?.id === GIFT_COUPON);
      giftDiscountId = d && typeof d === 'object' ? d.id : null;
    }

    if (action === 'revoke') {
      if (isGiftSub) {
        await stripe.subscriptions.cancel(sub!.id);
        await admin
          .from('resellers')
          .update({ status: 'suspended', subscription_status: 'canceled', subscription_cancel_at_period_end: false, subscription_current_period_end: new Date().toISOString() })
          .eq('id', reseller.id);
        await logTicket('↩️ Mois d\'abonnement offert annulé : abonnement offert arrêté, compte suspendu.');
        return json({ success: true, summary: 'Mois offert annulé : abonnement offert arrêté, compte de nouveau suspendu.' });
      }
      if (giftDiscountId) {
        const exp = await stripe.subscriptions.retrieve(sub!.id, { expand: ['discounts'] });
        const keep = ((exp.discounts || []) as (string | Stripe.Discount)[])
          .map((x) => (typeof x === 'string' ? x : x.id))
          .filter((id) => id !== giftDiscountId);
        await stripe.subscriptions.update(sub!.id, { discounts: keep.map((id) => ({ discount: id })) });
        await logTicket('↩️ Mois d\'abonnement offert annulé : la prochaine échéance sera facturée normalement.');
        return json({ success: true, summary: 'Mois offert annulé : la prochaine échéance sera facturée normalement.' });
      }
      return json({ error: 'Aucun mois offert en cours à annuler pour cet abonné' }, 400);
    }
    const revocable = isGiftSub || !!giftDiscountId;

    // 1. Abonnement en cours : prochaine échéance offerte.
    if (sub && ACTIVE.includes(sub.status)) {
      // Remises en place (ex. prix fixé à vie) : conservées, le mois offert s'y ajoute.
      const expanded = await stripe.subscriptions.retrieve(sub.id, { expand: ['discounts'] });
      const current = ((expanded.discounts || []) as (string | Stripe.Discount)[]).map((d) => (typeof d === 'string' ? d : d.id));
      const already = ((expanded.discounts || []) as (string | Stripe.Discount)[]).some(
        (d) => typeof d === 'object' && d.coupon?.id === GIFT_COUPON,
      );
      const end = periodEnd(sub);
      const nextDate = end ? new Date(end * 1000) : null;
      if (already) {
        const msg = `Un mois offert est déjà programmé (échéance du ${nextDate ? frDate(nextDate) : '—'})`;
        return action === 'preview' ? json({ mode: 'already', summary: msg, revocable, can_gift: false }) : json({ error: msg }, 400);
      }
      const summary = `Prochaine échéance${nextDate ? ` du ${frDate(nextDate)}` : ''} offerte (0 €), les suivantes reprennent normalement.`;
      if (action === 'preview') return json({ mode: 'next_invoice', summary, cancel_at_period_end: sub.cancel_at_period_end, revocable });
      if (sub.cancel_at_period_end) {
        return json({ error: "L'abonné a programmé sa résiliation : il n'y aura pas d'échéance suivante à offrir. Attendez la fin de son abonnement pour lui offrir un mois." }, 400);
      }

      try {
        await stripe.coupons.retrieve(GIFT_COUPON);
      } catch {
        await stripe.coupons.create({ id: GIFT_COUPON, name: 'Mois offert (geste commercial)', percent_off: 100, duration: 'once' });
      }
      await stripe.subscriptions.update(sub.id, {
        discounts: [...current.map((id) => ({ discount: id })), { coupon: GIFT_COUPON }],
      });
      await logTicket(`🎁 Mois d'abonnement offert : ${summary}`);
      return json({ success: true, mode: 'next_invoice', summary });
    }

    // 2. Mois offert déjà en cours : prolongé d'un mois.
    if (sub && sub.status === 'trialing' && sub.trial_end) {
      const newEnd = plusOneMonth(new Date(sub.trial_end * 1000));
      const summary = `Mois offert prolongé jusqu'au ${frDate(newEnd)}.`;
      if (action === 'preview') return json({ mode: 'extend_trial', summary, revocable });
      await stripe.subscriptions.update(sub.id, { trial_end: Math.floor(newEnd.getTime() / 1000), proration_behavior: 'none' });
      await admin.from('resellers').update({ subscription_current_period_end: newEnd.toISOString() }).eq('id', reseller.id);
      await logTicket(`🎁 Mois d'abonnement offert : ${summary}`);
      return json({ success: true, mode: 'extend_trial', summary });
    }

    // 3. Abonnement terminé : nouvel abonnement d'un mois, sans prélèvement.
    const oldPrice = sub?.items.data[0]?.price;
    const plan: ClubPlan =
      planFromPriceId(oldPrice?.id, oldPrice?.metadata) ?? (reseller.subscription_plan === 'drops' ? 'drops' : 'revendeur');
    let priceId = oldPrice?.active ? oldPrice.id : undefined;
    if (!priceId) priceId = currentPriceId(plan);
    if (!priceId) return json({ error: 'Prix du pass introuvable côté serveur' }, 500);
    const customerId = reseller.stripe_customer_id || (typeof sub?.customer === 'string' ? sub.customer : sub?.customer?.id);
    if (!customerId) return json({ error: 'Client Stripe introuvable pour cet abonné' }, 400);

    const end = plusOneMonth(new Date());
    const planLabel = plan === 'drops' ? 'Pass Drops' : 'Pass Revendeur';
    const summary = `${planLabel} offert jusqu'au ${frDate(end)}, sans engagement : compte réactivé tout de suite, aucun prélèvement, l'abonnement s'arrête seul à la fin.`;
    if (action === 'preview') return json({ mode: 'new_trial', summary, revocable });

    const created = await stripe.subscriptions.create({
      customer: customerId,
      items: [{ price: priceId }],
      trial_end: Math.floor(end.getTime() / 1000),
      cancel_at_period_end: true,
      trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
      metadata: { type: 'b2b_subscription', reseller_id: reseller.id, plan, gift: 'sav_free_month' },
    });

    const { error: updError } = await admin
      .from('resellers')
      .update({
        status: reseller.status === 'suspended' ? 'active' : reseller.status,
        stripe_subscription_id: created.id,
        subscription_plan: plan,
        subscription_status: created.status,
        subscription_current_period_end: end.toISOString(),
        subscription_cancel_at_period_end: true,
        subscription_amount: (created.items.data[0]?.price?.unit_amount ?? 0) / 100 || null,
      })
      .eq('id', reseller.id);
    if (updError) {
      // Pas de compte réactivé : on n'a pas à laisser un abonnement orphelin.
      await stripe.subscriptions.cancel(created.id).catch(() => null);
      return json({ error: updError.message }, 500);
    }
    await logTicket(`🎁 Mois d'abonnement offert : ${summary}`);
    return json({ success: true, mode: 'new_trial', summary });
  } catch (err) {
    console.error('[admin-gift-subscription-month]', err instanceof Error ? err.stack || err.message : err);
    return json({ error: err instanceof Error ? err.message : 'Erreur inconnue' }, 500);
  }
});
