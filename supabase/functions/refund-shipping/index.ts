// Remboursement (partiel) des frais de port d'une demande de livraison, sans
// annuler d'article — ex. SAV « 2 colis annoncés, 1 seul reçu » (0315).
//
// 1. admin_reserve_shipping_refund : verrou + plafond (port payé − déjà
//    remboursé), le montant est compté tout de suite ;
// 2. remboursement : crédit portefeuille du demandeur, ou carte (Stripe,
//    paiement des frais de port de la demande) ;
// 3. échec : la réservation est annulée (montant négatif).
import { createClient } from 'npm:@supabase/supabase-js@2';
import Stripe from 'https://esm.sh/stripe@17.7.0?target=deno';
import { hasAdminAccess } from '../_shared/adminAccess.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Non authentifié' }, 401);
    const callerClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: userError } = await callerClient.auth.getUser();
    if (userError || !user) return json({ error: 'Non authentifié' }, 401);
    if (!(await hasAdminAccess(callerClient, user.id, 'refunds'))) {
      return json({ error: 'Action réservée aux administrateurs' }, 403);
    }

    const { shipment_id, amount: rawAmount, method, reason } = await req.json();
    const amount = Math.round(Number(rawAmount) * 100) / 100;
    if (!shipment_id) return json({ error: 'shipment_id requis' }, 400);
    if (!['wallet', 'stripe'].includes(method)) return json({ error: 'Mode de remboursement invalide' }, 400);
    if (!(amount > 0)) return json({ error: 'Montant invalide' }, 400);

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const { data: reserved, error: reserveError } = await adminClient.rpc('admin_reserve_shipping_refund', {
      p_shipment_id: shipment_id,
      p_amount: amount,
      p_method: method,
    });
    if (reserveError) return json({ error: reserveError.message }, 400);

    let refundError: string | null = null;
    let stripeRefundId: string | null = null;
    const note = `Remboursement frais de port${reason ? ` (${String(reason).slice(0, 200)})` : ''} — demande ${shipment_id}`;
    if (method === 'stripe') {
      const key = Deno.env.get('STRIPE_SECRET_KEY');
      if (!key) refundError = 'STRIPE_SECRET_KEY manquant côté serveur';
      else {
        try {
          const stripe = new Stripe(key, { apiVersion: '2024-06-20' });
          const session = await stripe.checkout.sessions.retrieve(reserved.stripe_session_id);
          const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
          if (!pi) refundError = 'Paiement Stripe des frais de port introuvable';
          else {
            const refund = await stripe.refunds.create({ payment_intent: pi, amount: Math.round(amount * 100), metadata: { shipment_id, reason: String(reason || '').slice(0, 400) } });
            stripeRefundId = refund.id;
          }
        } catch (err) {
          refundError = `Stripe : ${err instanceof Error ? err.message : 'erreur inconnue'}`;
        }
      }
    } else {
      const { error: walletError } = await adminClient.rpc('credit_order_item_refund_to_wallet', {
        p_profile_id: reserved.profile_id,
        p_reseller_id: reserved.reseller_id,
        p_amount: amount,
        p_order_id: null,
        p_note: note,
      });
      if (walletError) refundError = `Crédit portefeuille : ${walletError.message}`;
    }

    if (refundError) {
      await adminClient.rpc('admin_reserve_shipping_refund', { p_shipment_id: shipment_id, p_amount: -amount, p_method: method });
      await adminClient.from('shipments').update({ shipping_refund_error: refundError }).eq('id', shipment_id);
      return json({ error: refundError }, 502);
    }
    await adminClient.from('shipments').update({ shipping_refund_error: null }).eq('id', shipment_id);

    return json({ success: true, refunded: amount, refunded_total: reserved.refunded_total, shipping_cost: reserved.shipping_cost, stripe_refund_id: stripeRefundId });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Erreur inconnue' }, 500);
  }
});
