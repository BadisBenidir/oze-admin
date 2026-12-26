import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowUpCircle, CalendarClock, Check, CreditCard, Download, ExternalLink, FileText, Gavel, Lock, PackageSearch } from 'lucide-react';
import { Card, CardContent } from '../../ui/Card';
import { invokeEdgeFunction } from '../../../utils/invokeEdgeFunction';
import { supabase } from '../../../lib/supabase';
import type { ResellerProfile } from '../../../hooks/useResellerAuth';
import { PERIOD, PLANS, passPriceFor, formatPassPrice } from '../../landing/plans';

/**
 * Abonnements Club B2B (0167) côté abonné : écran « non inclus dans votre
 * pass » (enchères / sourcing en Pass Drops) et section « Mon abonnement »
 * du profil. Les actions passent par l'Edge Function b2b-subscription.
 */

const PLAN_NAME = { drops: 'Pass Drops', revendeur: 'Pass Revendeur' } as const;
const planPrice = (id: 'drops' | 'revendeur') => PLANS.find((p) => p.id === id)?.price || '';

const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : null;

type Action = 'upgrade' | 'downgrade' | 'cancel_downgrade' | 'cancel' | 'resume';

/** Portail client Stripe (changer de carte, régler une échéance en échec). */
const usePaymentPortal = () => {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setOpening(true);
    setError(null);
    const { data, error: err } = await invokeEdgeFunction<{ url: string }>('b2b-subscription', { action: 'portal' });
    if (data?.url) {
      window.location.href = data.url;
      return;
    }
    setError(err || 'Impossible d\'ouvrir la gestion du paiement, réessayez.');
    setOpening(false);
  };
  return { opening, error, open };
};

/** Pass programmé pour la prochaine échéance (0174), lu à part : sans la
 * colonne (migration pas encore appliquée), simplement rien n'est affiché. */
const usePendingPlan = (resellerId: string | null) => {
  const [pendingPlan, setPendingPlan] = useState<'drops' | 'revendeur' | null>(null);
  useEffect(() => {
    if (!resellerId) return;
    supabase
      .from('resellers')
      .select('subscription_pending_plan')
      .eq('id', resellerId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!error) setPendingPlan((data?.subscription_pending_plan as 'drops' | 'revendeur' | null) ?? null);
      });
  }, [resellerId]);
  return pendingPlan;
};

/** Appelle b2b-subscription puis recharge l'app : useResellerAuth n'est pas
 * partagé entre composants, un rechargement garantit que menu, écrans et
 * droits reflètent immédiatement le nouveau pass. */
const useSubscriptionAction = () => {
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: Action) => {
    setPending(action);
    setError(null);
    const { error: err } = await invokeEdgeFunction('b2b-subscription', { action });
    if (err) {
      setError(err);
      setPending(null);
      return;
    }
    window.location.reload();
  };
  return { pending, error, run };
};

/** Abonnement actuel (pass + prix payé), pour le prix d'un changement de pass. */
type CurrentSub = { plan: 'drops' | 'revendeur' | null; amount: number | null } | null;

const UpgradeButton: React.FC<{ className?: string; current?: CurrentSub }> = ({ className = '', current = null }) => {
  const { pending, error, run } = useSubscriptionAction();
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button
        onClick={() => setConfirming(true)}
        className={`inline-flex items-center justify-center gap-2 rounded-lg bg-gray-900 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-gray-800 ${className}`}
      >
        <ArrowUpCircle className="h-4 w-4" /> Passer au Pass Revendeur
      </button>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-4 text-left">
      <p className="text-sm text-gray-700">
        La différence entre vos deux pass est prélevée <strong>maintenant</strong>, au prorata des jours restants de votre
        mois, sur la carte de votre abonnement. Ensuite, {passPriceFor('revendeur', current)} {PERIOD}.
      </p>
      {error && (
        <p className="flex items-start gap-2 text-sm text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /> {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => run('upgrade')}
          disabled={pending !== null}
          className="inline-flex items-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
        >
          {pending ? 'Paiement en cours…' : 'Confirmer et payer la différence'}
        </button>
        <button
          onClick={() => setConfirming(false)}
          disabled={pending !== null}
          className="rounded-lg bg-white px-4 py-2 text-sm text-gray-700 ring-1 ring-gray-200 hover:bg-gray-100 disabled:opacity-50"
        >
          Annuler
        </button>
      </div>
    </div>
  );
};

/** Bandeau en tête de la page Enchères pour un abonné Pass Drops : les lots
 * et les prix sont visibles en direct (lecture seule), les enchères restent
 * réservées au Pass Revendeur (refusées côté serveur, triggers de 0167). */
export const AuctionsTeaserBanner: React.FC<{ community?: boolean; currentAmount?: number | null }> = ({ community, currentAmount = null }) => (
  <div className="mb-6 rounded-lg border border-gray-900 bg-gray-900 p-4 text-white sm:p-5">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-white/10">
          <Gavel className="h-5 w-5" />
        </span>
        <div>
          <p className="text-sm font-semibold">Les enchères ne sont pas incluses dans votre Pass Drops</p>
          <p className="mt-0.5 text-sm text-gray-300">
            Suivez les lots et les prix en direct. Pour enchérir, sur des lots dès 0 €,{' '}
            {community ? 'passez à l\'abonnement complet de votre communauté.' : 'passez au Pass Revendeur.'}
          </p>
        </div>
      </div>
      {!community && (
        <div className="flex-shrink-0 [&>button]:bg-white [&>button]:text-gray-900 [&>button:hover]:bg-gray-100 [&>div]:text-gray-900">
          <UpgradeButton current={{ plan: 'drops', amount: currentAmount }} />
        </div>
      )}
    </div>
  </div>
);

/** Écran affiché à la place des Enchères / du Sourcing pour un abonné Pass Drops. */
/** `community` : membre de communauté passé au Pass Drops (0216) — pas de
 * passage au Pass Revendeur du Club depuis cet écran. */
export const PlanLockedScreen: React.FC<{ feature: 'auctions' | 'sourcing'; community?: boolean; currentAmount?: number | null }> = ({ feature, community, currentAmount = null }) => {
  const Icon = feature === 'auctions' ? Gavel : PackageSearch;
  const title = feature === 'auctions' ? 'Enchères B2B' : 'Sourcing sur mesure';
  const fullOffer = community ? 'à l\'abonnement complet de votre communauté' : 'au Pass Revendeur';
  const text =
    feature === 'auctions'
      ? `Les sessions d'enchères privées, avec des lots dès 0 €, sont réservées ${fullOffer}.`
      : `Le sourcing sur mesure, avec un accompagnateur dédié qui sélectionne vos pièces avec vous, est réservé ${fullOffer}.`;

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-12">
      <Card>
        <CardContent className="p-8 text-center">
          <div className="relative mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-900 text-white">
            <Icon className="h-7 w-7" />
            <span className="absolute -bottom-1.5 -right-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-white ring-2 ring-gray-100">
              <Lock className="h-3.5 w-3.5 text-gray-700" />
            </span>
          </div>
          <h3 className="mt-5 text-lg font-semibold text-gray-900">{title} : non inclus dans votre Pass Drops</h3>
          <p className="mx-auto mt-2 max-w-md text-sm text-gray-600">{text}</p>
          {!community && (
            <>
              <ul className="mx-auto mt-6 max-w-xs space-y-2 text-left text-sm text-gray-700">
                {PLANS.find((p) => p.id === 'revendeur')?.features.map((f) => (
                  <li key={f.label} className="flex items-start gap-2">
                    <Check className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-900" /> {f.label}
                  </li>
                ))}
              </ul>
              <div className="mt-6 flex justify-center">
                <UpgradeButton current={{ plan: 'drops', amount: currentAmount }} />
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

interface SubscriptionInvoice {
  id: string;
  number: string | null;
  created: string;
  period_start: string | null;
  period_end: string | null;
  amount: number;
  currency: string;
  status: string;
  hosted_invoice_url: string | null;
  invoice_pdf: string | null;
}

const monthLabel = (iso: string) =>
  new Date(iso).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

/** Toutes les factures Stripe de l'abonnement (b2b-subscription, action "invoices"). */
const InvoicesList: React.FC<{ legalStatusMissing: boolean }> = ({ legalStatusMissing }) => {
  const [invoices, setInvoices] = useState<SubscriptionInvoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    invokeEdgeFunction<{ invoices: SubscriptionInvoice[] }>('b2b-subscription', { action: 'invoices' }).then(({ data, error: err }) => {
      if (cancelled) return;
      if (err) setError(err);
      setInvoices(data?.invoices ?? []);
    });
    return () => {
      cancelled = true;
    };
    // Rechargées une fois le statut juridique enregistré (liens débloqués).
  }, [legalStatusMissing]);

  return (
    <div className="border-t border-gray-100 pt-4">
      <h5 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-gray-900">
        <FileText className="h-4 w-4 text-gray-400" /> Mes factures
      </h5>
      {invoices === null ? (
        <div className="space-y-2">
          {[0, 1].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />)}
        </div>
      ) : error ? (
        <p className="text-sm text-red-700">Impossible de charger vos factures : {error}</p>
      ) : invoices.length === 0 ? (
        <p className="text-sm text-gray-500">Aucune facture pour l'instant.</p>
      ) : (
        <>
        {legalStatusMissing && (
          <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Complétez votre statut juridique ci-dessous pour télécharger vos factures : elles doivent porter vos informations légales.
          </p>
        )}
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-100">
          {invoices.map((inv) => (
            <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium capitalize text-gray-900">{monthLabel(inv.period_start || inv.created)}</p>
                <p className="text-xs text-gray-500">
                  {inv.number ? `N° ${inv.number} · ` : ''}
                  {new Date(inv.created).toLocaleDateString('fr-FR')}
                  {inv.status !== 'paid' && <span className="ml-1 font-medium text-amber-700">· en attente de paiement</span>}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold tabular-nums text-gray-900">
                  {inv.amount.toLocaleString('fr-FR', { style: 'currency', currency: inv.currency.toUpperCase() })}
                </span>
                {!legalStatusMissing && inv.invoice_pdf && (
                  <a
                    href={inv.invoice_pdf}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                  >
                    <Download className="h-3.5 w-3.5" /> PDF
                  </a>
                )}
                {!legalStatusMissing && inv.hosted_invoice_url && (
                  <a
                    href={inv.hosted_invoice_url}
                    target="_blank"
                    rel="noreferrer"
                    title="Voir la facture en ligne"
                    className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-50 hover:text-gray-700"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </li>
          ))}
        </ul>
        </>
      )}
    </div>
  );
};

/** Section « Mon abonnement » du profil (abonnés uniquement). */
export const SubscriptionSection: React.FC<{ profile: ResellerProfile }> = ({ profile }) => {
  const { pending, error, run } = useSubscriptionAction();
  const { opening: openingPortal, error: portalError, open: openPortal } = usePaymentPortal();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDowngrade, setConfirmDowngrade] = useState(false);
  const pendingPlan = usePendingPlan(profile.account_type === 'subscriber' ? profile.reseller_id : null);
  // Prochain prélèvement réel (remise comprise), chargé chez Stripe.
  const [nextAmount, setNextAmount] = useState<number | null>(null);
  const isSubscriber = profile.account_type === 'subscriber' && Boolean(profile.subscription_plan);
  useEffect(() => {
    if (!isSubscriber) return;
    let cancelled = false;
    invokeEdgeFunction<{ next_amount: number | null }>('b2b-subscription', { action: 'upcoming' }).then(({ data }) => {
      if (!cancelled) setNextAmount(data?.next_amount ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [isSubscriber, profile.subscription_plan]);
  const plan = profile.subscription_plan;
  if (profile.account_type !== 'subscriber' || !plan) return null;

  if (profile.subscription_ended) {
    const endedOn = formatDate(profile.subscription_current_period_end);
    return (
      <Card className="mb-6">
        <CardContent className="space-y-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h4 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
                <CreditCard className="h-4 w-4 text-gray-400" /> Mon abonnement
              </h4>
              <p className="mt-2 text-base font-semibold text-gray-900">{PLAN_NAME[plan]}</p>
              <p className="text-sm text-gray-500">{endedOn ? `Terminé le ${endedOn}` : 'Terminé'}</p>
            </div>
            <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-700 ring-1 ring-gray-200">Terminé</span>
          </div>
          <div className="border-t border-gray-100 pt-4">
            <a href="/reabonnement" className="inline-flex rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-gray-800">
              Me réabonner
            </a>
          </div>
          <InvoicesList legalStatusMissing={!profile.legal_status} />
        </CardContent>
      </Card>
    );
  }

  const endDate = formatDate(profile.subscription_current_period_end);
  const cancelling = profile.subscription_cancel_at_period_end;
  const pastDue = profile.subscription_status === 'past_due';
  const downgradeScheduled = pendingPlan === 'drops' && plan === 'revendeur';
  const currentSub: CurrentSub = { plan, amount: profile.subscription_amount };
  const listPrice = profile.subscription_amount ? formatPassPrice(profile.subscription_amount) : planPrice(plan);
  const discounted = nextAmount !== null && profile.subscription_amount != null && nextAmount < Number(profile.subscription_amount);

  return (
    <Card className="mb-6">
      <CardContent className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
              <CreditCard className="h-4 w-4 text-gray-400" /> Mon abonnement
            </h4>
            <p className="mt-2 text-base font-semibold text-gray-900">{PLAN_NAME[plan]}</p>
            <p className="text-sm text-gray-500">
              {discounted ? (
                <>
                  <span className="font-medium text-gray-900">{formatPassPrice(nextAmount!)}</span> {PERIOD}{' '}
                  <span className="line-through">{listPrice}</span> · sans engagement
                </>
              ) : (
                <>
                  {listPrice} {PERIOD} · sans engagement
                </>
              )}
            </p>
          </div>
          {pastDue ? (
            <span className="rounded-full bg-red-50 px-3 py-1 text-xs font-medium text-red-700 ring-1 ring-red-200">
              Paiement en échec
            </span>
          ) : cancelling ? (
            <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800 ring-1 ring-amber-200">
              Résiliation programmée
            </span>
          ) : (
            <span className="rounded-full bg-green-50 px-3 py-1 text-xs font-medium text-green-700 ring-1 ring-green-200">
              Actif
            </span>
          )}
        </div>

        {endDate && (
          <p className="flex items-center gap-2 text-sm text-gray-600">
            <CalendarClock className="h-4 w-4 text-gray-400" />
            {cancelling
              ? <>Votre accès reste ouvert jusqu'au <strong className="text-gray-900">{endDate}</strong>, puis sera coupé.</>
              : <>Prochain renouvellement le <strong className="text-gray-900">{endDate}</strong>.</>}
          </p>
        )}

        {pastDue && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4">
            <p className="text-sm text-red-800">
              Le dernier prélèvement de votre abonnement a été refusé. Mettez à jour votre carte pour éviter la suspension de votre accès :
              une nouvelle tentative est faite automatiquement.
            </p>
            <button
              onClick={openPortal}
              disabled={openingPortal}
              className="mt-3 inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
            >
              <CreditCard className="h-4 w-4" /> {openingPortal ? 'Ouverture…' : 'Mettre à jour ma carte'}
            </button>
          </div>
        )}

        {downgradeScheduled && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-gray-50 p-4">
            <p className="text-sm text-gray-700">
              Passage au <strong>Pass Drops</strong> ({passPriceFor('drops', currentSub)} {PERIOD}) programmé{endDate ? <> le <strong>{endDate}</strong></> : ' à la prochaine échéance'}.
              D'ici là, vous gardez l'accès complet.
            </p>
            <button
              onClick={() => run('cancel_downgrade')}
              disabled={pending !== null}
              className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-gray-800 ring-1 ring-gray-200 hover:bg-gray-100 disabled:opacity-50"
            >
              {pending === 'cancel_downgrade' ? 'Un instant…' : 'Garder le Pass Revendeur'}
            </button>
          </div>
        )}

        {(error || portalError) && (
          <p className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /> {error || portalError}
          </p>
        )}

        <div className="flex flex-wrap items-start gap-3 border-t border-gray-100 pt-4">
          {plan === 'drops' && !cancelling && <UpgradeButton current={currentSub} />}

          <button
            onClick={openPortal}
            disabled={openingPortal}
            className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2.5 text-sm font-medium text-gray-800 ring-1 ring-gray-200 hover:bg-gray-50 disabled:opacity-50"
          >
            <CreditCard className="h-4 w-4" /> {openingPortal ? 'Ouverture…' : 'Gérer mon moyen de paiement'}
          </button>

          {plan === 'revendeur' && !cancelling && !downgradeScheduled && (
            confirmDowngrade ? (
              <div className="w-full space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-4">
                <p className="text-sm text-gray-700">
                  Vous passerez au Pass Drops ({passPriceFor('drops', currentSub)} {PERIOD}) à votre prochain renouvellement
                  {endDate ? <> le <strong>{endDate}</strong></> : ''}. Jusque-là, vous gardez les enchères et le sourcing sur mesure ;
                  ensuite, seuls le catalogue et les drops restent inclus.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => run('downgrade')}
                    disabled={pending !== null}
                    className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                  >
                    {pending === 'downgrade' ? 'Un instant…' : 'Confirmer le passage au Pass Drops'}
                  </button>
                  <button
                    onClick={() => setConfirmDowngrade(false)}
                    disabled={pending !== null}
                    className="rounded-lg bg-white px-4 py-2 text-sm text-gray-700 ring-1 ring-gray-200 hover:bg-gray-100"
                  >
                    Annuler
                  </button>
                </div>
              </div>
            ) : (
              <button
                onClick={() => setConfirmDowngrade(true)}
                className="rounded-lg px-4 py-2.5 text-sm text-gray-600 underline-offset-2 hover:text-gray-900 hover:underline"
              >
                Passer au Pass Drops
              </button>
            )
          )}

          {cancelling ? (
            <button
              onClick={() => run('resume')}
              disabled={pending !== null}
              className="rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
            >
              {pending === 'resume' ? 'Un instant…' : 'Annuler la résiliation'}
            </button>
          ) : confirmCancel ? (
            <div className="w-full space-y-3 rounded-lg border border-red-100 bg-red-50/50 p-4">
              <p className="text-sm text-gray-700">
                Votre abonnement ne sera pas renouvelé. Vous gardez l'accès jusqu'au {endDate || 'terme de la période payée'},
                puis votre compte sera désactivé.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => run('cancel')}
                  disabled={pending !== null}
                  className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {pending === 'cancel' ? 'Résiliation…' : 'Confirmer la résiliation'}
                </button>
                <button
                  onClick={() => setConfirmCancel(false)}
                  disabled={pending !== null}
                  className="rounded-lg bg-white px-4 py-2 text-sm text-gray-700 ring-1 ring-gray-200 hover:bg-gray-100"
                >
                  Garder mon abonnement
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setConfirmCancel(true)}
              className="rounded-lg px-4 py-2.5 text-sm text-gray-500 underline-offset-2 hover:text-red-600 hover:underline"
            >
              Résilier mon abonnement
            </button>
          )}
        </div>

        <InvoicesList legalStatusMissing={!profile.legal_status} />
      </CardContent>
    </Card>
  );
};

/** Abonnement terminé (0255) : mêmes accès qu'une résiliation par OZË, plus
 * le réabonnement (/reabonnement, voir ResellerApp). */
export const SubscriptionEndedScreen: React.FC<{ onGoToOrders: () => void }> = ({ onGoToOrders }) => (
  <div className="mx-auto w-full max-w-xl px-4 py-12">
    <Card>
      <CardContent className="p-8 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-900 text-white">
          <Lock className="h-7 w-7" />
        </div>
        <h3 className="mt-5 text-lg font-semibold text-gray-900">Votre abonnement est terminé</h3>
        <p className="mx-auto mt-2 max-w-md text-sm text-gray-600">
          Le catalogue, les drops, les enchères et le sourcing sont réservés aux membres du Club. Vous gardez l'accès à vos
          commandes, vous pouvez toujours demander la livraison de vos pièces, et consulter vos factures et votre portefeuille.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <a href="/reabonnement" className="rounded-lg bg-gray-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-gray-800">
            Me réabonner
          </a>
          <button
            type="button"
            onClick={onGoToOrders}
            className="rounded-lg bg-white px-5 py-2.5 text-sm font-medium text-gray-800 ring-1 ring-gray-200 hover:bg-gray-50"
          >
            Voir mes commandes
          </button>
        </div>
      </CardContent>
    </Card>
  </div>
);

/** Abonnement résilié par OZË Paris (0237) : catalogue, drops, enchères et
 * sourcing fermés, l'espace reste ouvert en consultation. */
export const AccessRevokedScreen: React.FC<{ onGoToOrders: () => void }> = ({ onGoToOrders }) => (
  <div className="mx-auto w-full max-w-xl px-4 py-12">
    <Card>
      <CardContent className="p-8 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-900 text-white">
          <Lock className="h-7 w-7" />
        </div>
        <h3 className="mt-5 text-lg font-semibold text-gray-900">Votre abonnement a été résilié</h3>
        <p className="mx-auto mt-2 max-w-md text-sm text-gray-600">
          Le catalogue, les drops, les enchères et le sourcing ne sont plus accessibles. Vous gardez l'accès à vos commandes, vos factures et votre portefeuille.
        </p>
        <button
          type="button"
          onClick={onGoToOrders}
          className="mt-6 rounded-lg bg-gray-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-gray-800"
        >
          Voir mes commandes
        </button>
      </CardContent>
    </Card>
  </div>
);
