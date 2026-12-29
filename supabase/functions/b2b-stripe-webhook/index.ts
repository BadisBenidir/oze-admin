// Edge Function : b2b-stripe-webhook
//
// Reçoit les événements Stripe pour le paiement B2B. C'est le SEUL endroit
// où une commande B2B payée est effectivement créée (via confirm_b2b_payment,
// réservée au rôle service_role) — jamais côté client, jamais avant
// confirmation réelle du paiement.
//
// À configurer manuellement dans le dashboard Stripe :
//   Endpoint URL : https://<project-ref>.supabase.co/functions/v1/b2b-stripe-webhook
//   Événement    : checkout.session.completed
//                  (+ customer.subscription.updated / .deleted,
//                  invoice.paid, invoice.payment_failed et checkout.session.expired pour les
//                  abonnements Club B2B, voir subscriptions.ts)
//   → copier le "Signing secret" dans le secret Supabase STRIPE_WEBHOOK_SECRET
//
// Déploiement : `supabase functions deploy b2b-stripe-webhook --no-verify-jwt`
// (--no-verify-jwt est nécessaire : Stripe n'envoie pas de JWT Supabase, la
// sécurité vient de la vérification de signature ci-dessous, pas de l'auth JWT)
//
// Logs : Supabase Dashboard → Edge Functions → b2b-stripe-webhook → Logs.
// Chaque étape clé logue explicitement en cas d'échec (voir LOG_PREFIX).

import { createClient } from 'npm:@supabase/supabase-js@2';
import Stripe from 'https://esm.sh/stripe@17.7.0?target=deno';
import {
  handleAbandonedSubscriptionCheckout,
  handleSubscriptionChange,
  handleSubscriptionCheckout,
  handleSubscriptionInvoicePaid,
  handleSubscriptionPaymentFailed,
  customerLang,
} from './subscriptions.ts';
import { recordSubscriptionInvoice } from '../_shared/subscriptionPayments.ts';
import { joinMetadata } from '../_shared/stripeMetadata.ts';
import { handleCommunityCheckout, handleCommunitySubscriptionChange, isCommunitySubscription, recordCommunityInvoice } from './community.ts';

const LOG_PREFIX = '[b2b-stripe-webhook]';

Deno.serve(async (req: Request) => {
  const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY');
  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  if (!stripeSecretKey || !webhookSecret) {
    console.error(`${LOG_PREFIX} Configuration manquante — STRIPE_SECRET_KEY: ${!!stripeSecretKey}, STRIPE_WEBHOOK_SECRET: ${!!webhookSecret}`);
    return new Response('Configuration serveur manquante', { status: 500 });
  }

  const stripe = new Stripe(stripeSecretKey, { apiVersion: '2024-06-20' });
  const signature = req.headers.get('Stripe-Signature');
  const body = await req.text();

  let event: Stripe.Event;
  try {
    // constructEventAsync + SubtleCryptoProvider : Deno n'a pas l'API crypto
    // synchrone que Stripe utilise par défaut côté Node.
    event = await stripe.webhooks.constructEventAsync(
      body,
      signature!,
      webhookSecret,
      undefined,
      Stripe.createSubtleCryptoProvider()
    );
  } catch (err) {
    console.error(`${LOG_PREFIX} Signature Stripe invalide:`, (err as Error).message);
    return new Response('Signature invalide', { status: 400 });
  }

  console.log(`${LOG_PREFIX} Événement reçu: ${event.type} (${event.id})`);

  // Session jamais payée (fermée par le client, ou expirée après 24h) : si
  // un paiement mixte avait débité une part du solde par avance pour cette
  // session, on la recrédite — sinon l'argent resterait perdu pour rien.
  // À activer manuellement dans le dashboard Stripe (Webhooks → cet endpoint
  // → + Select events → checkout.session.expired), comme pour
  // checkout.session.completed.
  if (event.type === 'checkout.session.expired') {
    const expiredSession = event.data.object as Stripe.Checkout.Session;
    // Inscription Club B2B abandonnée au paiement : relance par email (subscriptions.ts).
    if (expiredSession.mode === 'subscription' && expiredSession.metadata?.type === 'b2b_subscription') {
      try {
        return await handleAbandonedSubscriptionCheckout(expiredSession, supabaseUrl, serviceRoleKey);
      } catch (err) {
        console.error(`${LOG_PREFIX} Erreur relance inscription (${expiredSession.id}):`, err instanceof Error ? err.message : err);
        return new Response(JSON.stringify({ received: true }), { status: 200 });
      }
    }
    try {
      const adminClient = createClient(supabaseUrl, serviceRoleKey);
      const { data: refundResult, error: refundError } = await adminClient.rpc('refund_pending_wallet_debit', {
        p_stripe_session_id: expiredSession.id,
      });
      if (refundError) {
        console.error(`${LOG_PREFIX} ÉCHEC refund_pending_wallet_debit pour la session expirée ${expiredSession.id}: ${refundError.message}`);
        return new Response(JSON.stringify({ error: refundError.message }), { status: 500 });
      }
      if (refundResult?.found) {
        console.log(`${LOG_PREFIX} Session expirée ${expiredSession.id} — solde recrédité (${refundResult.amount}€)`);
      }
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur non gérée session expirée (${expiredSession.id}):`, err instanceof Error ? err.stack || err.message : err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur inconnue' }), { status: 500 });
    }
  }

  // Abonnements Club B2B (voir subscriptions.ts) : suivi du pass, de
  // l'échéance, de la résiliation et coupure de l'accès en fin d'abonnement.
  if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
    try {
      // Abonnement d'un membre de communauté partenaire (community.ts, 0214).
      const changed = event.data.object as Stripe.Subscription;
      if (isCommunitySubscription(changed.metadata)) {
        return await handleCommunitySubscriptionChange(changed, event.type === 'customer.subscription.deleted', supabaseUrl, serviceRoleKey);
      }
      return await handleSubscriptionChange(
        event.data.object as Stripe.Subscription,
        event.type === 'customer.subscription.deleted',
        supabaseUrl,
        serviceRoleKey,
      );
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur non gérée abonnement (${event.id}):`, err instanceof Error ? err.stack || err.message : err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur inconnue' }), { status: 500 });
    }
  }

  // Factures : le payload suit la version d'API du endpoint (2025-05-28.basil :
  // plus de invoice.subscription ni de lines[].price), alors que tout le
  // traitement lit l'ancienne forme. La facture est donc relue avec le client
  // Stripe ci-dessus (version d'API fixée) avant tout traitement.
  const loadInvoice = async (): Promise<Stripe.Invoice> => {
    const raw = event.data.object as Stripe.Invoice;
    try {
      return await stripe.invoices.retrieve(raw.id);
    } catch (err) {
      console.error(`${LOG_PREFIX} Relecture de la facture ${raw.id}:`, err instanceof Error ? err.message : err);
      return raw;
    }
  };

  // Échéance d'abonnement refusée : email à l'abonné (premier échec et dernier essai).
  if (event.type === 'invoice.payment_failed') {
    try {
      const failedInvoice = await loadInvoice();
      return await handleSubscriptionPaymentFailed(failedInvoice, supabaseUrl, serviceRoleKey, await customerLang(stripe, failedInvoice.customer));
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur échec de paiement (${event.id}):`, err instanceof Error ? err.message : err);
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    }
  }

  // Échéance d'abonnement payée : facture envoyée par email à l'abonné.
  if (event.type === 'invoice.paid') {
    // CA des abonnements (0185) : chaque facture de pass payée est enregistrée,
    // y compris la première (souscription). Jamais bloquant pour l'email.
    const invoice = await loadInvoice();
    try {
      await recordSubscriptionInvoice(createClient(supabaseUrl, serviceRoleKey), invoice, stripe);
    } catch (err) {
      console.error(`${LOG_PREFIX} Enregistrement paiement d'abonnement (${event.id}):`, err instanceof Error ? err.message : err);
    }
    // Abonnement d'un membre de communauté (0217) : CA attribué à l'entreprise partenaire.
    try {
      if (await recordCommunityInvoice(invoice, stripe, supabaseUrl, serviceRoleKey)) {
        return new Response(JSON.stringify({ received: true }), { status: 200 });
      }
    } catch (err) {
      console.error(`${LOG_PREFIX} Enregistrement paiement membre (${event.id}):`, err instanceof Error ? err.message : err);
    }
    try {
      return await handleSubscriptionInvoicePaid(invoice, supabaseUrl, serviceRoleKey, await customerLang(stripe, invoice.customer));
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur facture payée (${event.id}):`, err instanceof Error ? err.message : err);
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    }
  }

  if (event.type !== 'checkout.session.completed') {
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }

  const session = event.data.object as Stripe.Checkout.Session;
  const metadata = session.metadata || {};

  // Souscription d'un pass depuis la landing (Payment Link) : aucune
  // commande à confirmer, création du compte abonné.
  if (session.mode === 'subscription') {
    try {
      // Abonnement d'un membre de communauté partenaire (community.ts, 0214).
      if (isCommunitySubscription(metadata)) {
        return await handleCommunityCheckout(session, stripe, supabaseUrl, serviceRoleKey);
      }
      return await handleSubscriptionCheckout(session, stripe, supabaseUrl, serviceRoleKey);
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur non gérée souscription (session ${session.id}):`, err instanceof Error ? err.stack || err.message : err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur inconnue' }), { status: 500 });
    }
  }

  // Recharge de portefeuille : chemin totalement distinct de la confirmation
  // de commande ci-dessous — pas de produits, pas de commande, juste un
  // crédit de solde. Identifié par metadata.type posé par wallet-topup.
  if (metadata.type === 'wallet_topup') {
    console.log(`${LOG_PREFIX} Session ${session.id} — recharge portefeuille, profile_id: ${metadata.profile_id}, montant: ${metadata.amount}`);
    try {
      const adminClient = createClient(supabaseUrl, serviceRoleKey);
      const { data, error } = await adminClient.rpc('credit_wallet_topup', {
        p_profile_id: metadata.profile_id,
        p_reseller_id: metadata.reseller_id,
        p_amount: Number(metadata.amount || 0),
        p_stripe_session_id: session.id,
      });

      if (error) {
        console.error(`${LOG_PREFIX} ÉCHEC credit_wallet_topup pour la session ${session.id}: ${error.message} (code ${error.code ?? 'n/a'})`);
        return new Response(JSON.stringify({ error: error.message }), { status: 500 });
      }

      console.log(`${LOG_PREFIX} Recharge créditée pour la session ${session.id} (already_processed: ${!!data?.already_processed})`);
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur non gérée recharge portefeuille (session ${session.id}):`, err instanceof Error ? err.stack || err.message : err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur inconnue' }), { status: 500 });
    }
  }

  // Frais de livraison B2B (demande de livraison payante, voir
  // b2b-request-delivery-checkout) : chemin distinct lui aussi — pas de
  // produits/commande, juste la création du shipment + bascule des articles
  // en delivery_requested, une fois le paiement carte confirmé.
  if (metadata.type === 'b2b_delivery_request') {
    console.log(`${LOG_PREFIX} Session ${session.id} — demande de livraison B2B, reseller_id: ${metadata.reseller_id}`);
    try {
      const adminClient = createClient(supabaseUrl, serviceRoleKey);
      const itemIds = JSON.parse(joinMetadata(metadata, 'item_ids') || '[]');
      const parcelPointRaw = joinMetadata(metadata, 'parcel_point');
      const parcelPoint = parcelPointRaw ? JSON.parse(parcelPointRaw) : null;

      const { data, error } = await adminClient.rpc('finalize_b2b_delivery_request', {
        p_item_ids: itemIds,
        p_reseller_id: metadata.reseller_id,
        p_profile_id: metadata.placed_by_profile_id,
        p_delivery_type: metadata.delivery_type,
        p_parcel_point: parcelPoint,
        p_instructions: joinMetadata(metadata, 'instructions') || null,
        p_shipping_cost: Number(metadata.shipping_cost || 0),
        p_stripe_session_id: session.id,
      });

      if (error) {
        console.error(`${LOG_PREFIX} ÉCHEC finalize_b2b_delivery_request pour la session ${session.id}: ${error.message} (code ${error.code ?? 'n/a'})`);
        return new Response(JSON.stringify({ error: error.message }), { status: 500 });
      }

      console.log(`${LOG_PREFIX} Shipment ${data?.shipment_id} finalisé pour la session ${session.id} (already_processed: ${!!data?.already_processed})`);
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur non gérée demande de livraison B2B (session ${session.id}):`, err instanceof Error ? err.stack || err.message : err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur inconnue' }), { status: 500 });
    }
  }

  // Ajout post-achat du certificat Entrupy (voir b2b-request-entrupy-
  // certificate) : chemin distinct — pas de nouvelle commande, juste le
  // marquage des order_items concernés une fois le paiement carte confirmé.
  if (metadata.type === 'entrupy_certificate_request') {
    console.log(`${LOG_PREFIX} Session ${session.id} — certificat Entrupy, reseller_id: ${metadata.reseller_id}`);
    try {
      const adminClient = createClient(supabaseUrl, serviceRoleKey);
      const itemIds = JSON.parse(joinMetadata(metadata, 'item_ids') || '[]');

      const { data, error } = await adminClient.rpc('finalize_entrupy_certificate_request', {
        p_item_ids: itemIds,
        p_reseller_id: metadata.reseller_id,
        p_stripe_session_id: session.id,
      });

      if (error) {
        console.error(`${LOG_PREFIX} ÉCHEC finalize_entrupy_certificate_request pour la session ${session.id}: ${error.message} (code ${error.code ?? 'n/a'})`);
        return new Response(JSON.stringify({ error: error.message }), { status: 500 });
      }

      console.log(`${LOG_PREFIX} ${data?.item_count ?? 0} article(s) certifié(s) pour la session ${session.id} (already_processed: ${!!data?.already_processed})`);
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur non gérée certificat Entrupy (session ${session.id}):`, err instanceof Error ? err.stack || err.message : err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur inconnue' }), { status: 500 });
    }
  }

  // Paiement d'un lot d'enchère adjugé (voir auction-order-payment) :
  // commande déjà créée par admin_generate_order_from_auction_item/
  // admin_close_auction_session, payment_status='pending' — on la finalise
  // ici, jamais de nouvelle commande créée depuis ce chemin.
  if (metadata.type === 'auction_payment') {
    console.log(`${LOG_PREFIX} Session ${session.id} — paiement enchère, order_id: ${metadata.order_id}`);
    try {
      const adminClient = createClient(supabaseUrl, serviceRoleKey);
      const { data, error } = await adminClient.rpc('confirm_auction_order_payment', {
        p_order_id: metadata.order_id,
        p_stripe_session_id: session.id,
        p_stripe_payment_intent_id: typeof session.payment_intent === 'string' ? session.payment_intent : null,
      });

      if (error) {
        console.error(`${LOG_PREFIX} ÉCHEC confirm_auction_order_payment pour la session ${session.id}: ${error.message} (code ${error.code ?? 'n/a'})`);
        return new Response(JSON.stringify({ error: error.message }), { status: 500 });
      }

      // Paiement mixte (0145) : rattache la part solde débitée par avance
      // (auction-order-payment) à la commande — total_amount n'est PAS
      // recalculé ici (contrairement à finalize_wallet_order_debit côté
      // panier classique), la commande d'enchère a déjà son total définitif
      // depuis sa création à l'adjudication.
      if (!data?.already_processed && Number(metadata.wallet_amount_used || 0) > 0) {
        const { data: walletFinalize, error: walletFinalizeError } = await adminClient.rpc('finalize_auction_wallet_debit', {
          p_stripe_session_id: session.id,
          p_order_id: metadata.order_id,
        });
        if (walletFinalizeError || !walletFinalize?.found) {
          console.error(`${LOG_PREFIX} finalize_auction_wallet_debit n'a rien trouvé/échoué pour la session ${session.id}:`, walletFinalizeError?.message);
        } else {
          console.log(`${LOG_PREFIX} Part solde (${walletFinalize.amount}€) rattachée à la commande d'enchère ${metadata.order_id}`);
        }
      }

      console.log(`${LOG_PREFIX} Commande d'enchère ${data?.order_id} confirmée pour la session ${session.id} (already_processed: ${!!data?.already_processed})`);
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    } catch (err) {
      console.error(`${LOG_PREFIX} Erreur non gérée paiement enchère (session ${session.id}):`, err instanceof Error ? err.stack || err.message : err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur inconnue' }), { status: 500 });
    }
  }

  console.log(`${LOG_PREFIX} Session ${session.id} — reseller_id: ${metadata.reseller_id}, product_ids bruts: ${metadata.product_ids}`);

  try {
    let productIds: string[];
    let shippingAddress: Record<string, unknown>;
    let billingAddress: Record<string, unknown>;
    let insuredProductIds: string[];
    let entrupyProductIds: string[];
    try {
      productIds = JSON.parse(metadata.product_ids || '[]');
      shippingAddress = JSON.parse(metadata.shipping_address || '{}');
      billingAddress = JSON.parse(metadata.billing_address || '{}');
      insuredProductIds = JSON.parse(metadata.insured_product_ids || '[]');
      entrupyProductIds = JSON.parse(metadata.entrupy_product_ids || '[]');
    } catch (parseErr) {
      console.error(`${LOG_PREFIX} Échec de parsing des metadata Stripe:`, (parseErr as Error).message, '— metadata brutes:', JSON.stringify(metadata));
      return new Response(JSON.stringify({ error: 'Metadata Stripe invalides' }), { status: 400 });
    }

    if (!Array.isArray(productIds) || productIds.length === 0) {
      console.error(`${LOG_PREFIX} product_ids vide ou invalide après parsing:`, metadata.product_ids);
      return new Response(JSON.stringify({ error: 'product_ids invalide' }), { status: 400 });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    const rpcParams = {
      p_reseller_id: metadata.reseller_id,
      p_product_ids: productIds,
      p_shipping_address: shippingAddress,
      p_billing_address: billingAddress,
      p_stripe_session_id: session.id,
      p_stripe_payment_intent_id: typeof session.payment_intent === 'string' ? session.payment_intent : null,
      p_email: metadata.email || session.customer_email || '',
      p_placed_by_profile_id: metadata.placed_by_profile_id || null,
      p_shipping_cost: metadata.shipping_cost ? Number(metadata.shipping_cost) : 0,
      p_insured_product_ids: insuredProductIds,
      p_insurance_cost: metadata.insurance_cost ? Number(metadata.insurance_cost) : 0,
      p_grouped_with_order_id: metadata.grouped_with_order_id || null,
      p_insured_value: metadata.insured_value ? Number(metadata.insured_value) : 0,
      p_discount_rate: metadata.discount_rate ? Number(metadata.discount_rate) : 0,
      p_discount_amount: metadata.discount_amount ? Number(metadata.discount_amount) : 0,
      p_entrupy_product_ids: entrupyProductIds,
      p_entrupy_cost: metadata.entrupy_cost ? Number(metadata.entrupy_cost) : 0,
    };
    console.log(`${LOG_PREFIX} Appel confirm_b2b_payment pour la session ${session.id}, ${productIds.length} article(s)`);

    const { data, error } = await adminClient.rpc('confirm_b2b_payment', rpcParams);

    if (error) {
      // Logué en détail : un message générique ("[object Object]") ne dit
      // rien sur la vraie cause (fonction introuvable, mauvaise signature,
      // contrainte violée...). code/details/hint viennent directement de
      // Postgres/PostgREST et sont la partie utile du diagnostic.
      console.error(`${LOG_PREFIX} ÉCHEC confirm_b2b_payment pour la session ${session.id}`);
      console.error(`${LOG_PREFIX}   message: ${error.message}`);
      console.error(`${LOG_PREFIX}   code: ${error.code ?? 'n/a'}`);
      console.error(`${LOG_PREFIX}   details: ${error.details ?? 'n/a'}`);
      console.error(`${LOG_PREFIX}   hint: ${error.hint ?? 'n/a'}`);
      console.error(`${LOG_PREFIX}   params envoyés:`, JSON.stringify(rpcParams));
      return new Response(JSON.stringify({ error: error.message, code: error.code }), { status: 500 });
    }

    if (!data?.order_id && !data?.already_processed) {
      console.error(`${LOG_PREFIX} confirm_b2b_payment n'a renvoyé aucun order_id pour la session ${session.id} — réponse:`, JSON.stringify(data));
    } else {
      console.log(`${LOG_PREFIX} Commande ${data.order_id} confirmée pour la session ${session.id} (already_processed: ${!!data.already_processed})`);
    }

    // Code promo B2B : confirm_b2b_payment ignore encore le code promo (pour
    // ne pas rouvrir sa signature déjà stabilisée, voir 0027_..._consolidated),
    // donc l'application effective + l'incrément du compteur se font ICI,
    // après coup, via record_promo_code_use — jamais si la session avait déjà
    // été traitée (webhook Stripe potentiellement livré plusieurs fois).
    if (!data?.already_processed && data?.order_id && metadata.promo_code_id) {
      const promoDiscountAmount = Number(metadata.promo_discount_amount || 0);
      console.log(`${LOG_PREFIX} Application du code promo ${metadata.promo_code} (${promoDiscountAmount}€) sur la commande ${data.order_id}`);

      const { data: promoResult, error: promoRpcError } = await adminClient.rpc('record_promo_code_use', {
        p_promo_code_id: metadata.promo_code_id,
        p_order_id: data.order_id,
        p_reseller_id: metadata.reseller_id,
        p_profile_id: metadata.placed_by_profile_id || null,
        p_discount_amount: promoDiscountAmount,
      });

      if (promoRpcError || !promoResult?.applied) {
        // Le client a déjà payé le montant remisé (line items Stripe déjà
        // réduits en conséquence côté b2b-checkout) mais le code s'est avéré
        // invalide entre-temps (épuisé/désactivé/déjà utilisé par une
        // commande concurrente) : on rembourse la remise plutôt que de
        // garder l'argent sans l'avoir honorée, même logique que le
        // remboursement des articles indisponibles ci-dessous.
        console.error(`${LOG_PREFIX} Code promo non appliqué (${promoRpcError?.message || promoResult?.reason}), remboursement de ${promoDiscountAmount}€`);
        if (promoDiscountAmount > 0 && typeof session.payment_intent === 'string') {
          try {
            await stripe.refunds.create({
              payment_intent: session.payment_intent,
              amount: Math.round(promoDiscountAmount * 100),
            });
          } catch (refundErr) {
            console.error(`${LOG_PREFIX} Échec du remboursement du code promo:`, (refundErr as Error).message);
          }
        }
      }
    }

    // Paiement mixte (solde + carte) : le solde a déjà été débité de façon
    // eager côté b2b-checkout, lié à ce session.id — on rattache maintenant
    // cette transaction 'pending' à la commande fraîchement créée et on
    // corrige total_amount (confirm_b2b_payment ne connaissait que la part
    // carte). Rien à faire si ce n'était pas un paiement mixte.
    if (!data?.already_processed && data?.order_id && Number(metadata.wallet_amount_used || 0) > 0) {
      const { data: walletFinalize, error: walletFinalizeError } = await adminClient.rpc('finalize_wallet_order_debit', {
        p_stripe_session_id: session.id,
        p_order_id: data.order_id,
      });
      if (walletFinalizeError || !walletFinalize?.found) {
        console.error(`${LOG_PREFIX} finalize_wallet_order_debit n'a rien trouvé/échoué pour la session ${session.id}:`, walletFinalizeError?.message);
      } else {
        console.log(`${LOG_PREFIX} Part solde (${walletFinalize.amount}€) rattachée à la commande ${data.order_id}`);
      }
    }

    // Programme fidélité : inclut automatiquement le cadeau en attente (s'il
    // y en a un) dans le récapitulatif de cette commande — sans effet si le
    // revendeur n'a aucun cadeau non encore livré.
    if (!data?.already_processed && data?.order_id) {
      const { data: giftResult, error: giftError } = await adminClient.rpc('attach_pending_loyalty_gift', {
        p_order_id: data.order_id,
        p_reseller_id: metadata.reseller_id,
      });
      if (giftError) {
        console.error(`${LOG_PREFIX} attach_pending_loyalty_gift a échoué pour la commande ${data.order_id}:`, giftError.message);
      } else if (giftResult?.attached) {
        console.log(`${LOG_PREFIX} Cadeau fidélité "${giftResult.product_name}" inclus dans la commande ${data.order_id}`);
      }
    }

    const unavailableIds: string[] = data?.unavailable_ids || [];

    // Si certains articles facturés n'ont finalement pas pu être honorés
    // (vendus entre-temps), on rembourse la différence au lieu de garder
    // l'argent pour rien.
    if (unavailableIds.length > 0 && session.amount_total) {
      console.log(`${LOG_PREFIX} ${unavailableIds.length} article(s) devenus indisponibles, remboursement partiel en cours:`, unavailableIds);
      const { data: unavailableProducts, error: productsError } = await adminClient
        .from('products')
        .select('id, sale_price')
        .in('id', unavailableIds);

      if (productsError) {
        console.error(`${LOG_PREFIX} Échec de lecture des produits indisponibles pour remboursement:`, productsError.message);
      }

      const refundAmount = (unavailableProducts || []).reduce(
        (sum, p) => sum + Math.round(Number(p.sale_price) * 100),
        0
      );

      if (refundAmount > 0 && typeof session.payment_intent === 'string') {
        try {
          await stripe.refunds.create({
            payment_intent: session.payment_intent,
            amount: refundAmount,
          });
          console.log(`${LOG_PREFIX} Remboursement de ${refundAmount / 100}€ effectué sur ${session.payment_intent}`);
        } catch (refundErr) {
          console.error(`${LOG_PREFIX} Échec du remboursement Stripe:`, (refundErr as Error).message);
        }
      }
    }

    return new Response(JSON.stringify({ received: true, order_id: data?.order_id }), { status: 200 });
  } catch (err) {
    console.error(`${LOG_PREFIX} Erreur non gérée dans le traitement du webhook (session ${session.id}):`, err instanceof Error ? err.stack || err.message : err);
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur inconnue' }), {
      status: 500,
    });
  }
});
