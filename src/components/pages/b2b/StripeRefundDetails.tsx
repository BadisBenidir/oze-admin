import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { invokeEdgeFunction } from '../../../utils/invokeEdgeFunction';

interface StripeRefund {
  id: string;
  amount?: number;
  status?: string;
  created?: string;
  charge_amount?: number | null;
  charge_created?: string | null;
  card_last4?: string | null;
  card_brand?: string | null;
  error?: string;
}

const STATUS: Record<string, string> = {
  succeeded: 'effectué',
  pending: 'en cours',
  requires_action: 'action requise',
  failed: 'échoué',
  canceled: 'annulé',
};

const eur = (n: number) => `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const day = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('fr-FR') : '—');

/**
 * « Détail Stripe » d'un article remboursé par carte : montant, date, statut
 * et carte de chaque remboursement (un remboursement peut être réparti sur
 * plusieurs paiements carte du membre). Lecture via convert-item-refund-to-card
 * (action refund_details, réservée au droit « remboursements »).
 */
export const StripeRefundDetails: React.FC<{ orderItemId: string }> = ({ orderItemId }) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refunds, setRefunds] = useState<StripeRefund[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    if (open) return setOpen(false);
    setOpen(true);
    if (refunds) return;
    setLoading(true);
    setError(null);
    const { data, error: e } = await invokeEdgeFunction<{ refunds: StripeRefund[] }>('convert-item-refund-to-card', {
      action: 'refund_details',
      order_item_id: orderItemId,
    });
    setLoading(false);
    if (e) setError(e);
    else setRefunds(data?.refunds || []);
  };

  const total = (refunds || []).reduce((s, r) => s + (r.status !== 'failed' && r.status !== 'canceled' ? r.amount || 0 : 0), 0);

  return (
    <div className="w-full">
      <button type="button" onClick={toggle} className="text-xs font-medium text-gray-700 underline hover:text-gray-900">
        {open ? 'Masquer le détail Stripe' : 'Détail Stripe'}
      </button>
      {open && (
        <div className="mt-1.5 rounded-lg border border-gray-200 bg-gray-50 p-2 text-xs text-gray-700">
          {loading && (
            <p className="flex items-center gap-1.5 text-gray-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Lecture Stripe…
            </p>
          )}
          {error && <p className="text-red-600">{error}</p>}
          {refunds && refunds.length === 0 && <p className="text-gray-500">Aucun remboursement carte enregistré pour cet article.</p>}
          {refunds && refunds.length > 0 && (
            <ul className="space-y-1">
              {refunds.map((r) => (
                <li key={r.id}>
                  {r.error ? (
                    <span className="text-red-600">
                      <span className="font-mono">{r.id}</span> : {r.error}
                    </span>
                  ) : (
                    <>
                      <span className="font-semibold">{eur(r.amount || 0)}</span> le {day(r.created)} ({STATUS[r.status || ''] || r.status})
                      {r.charge_amount != null && (
                        <span className="text-gray-500">
                          {' '}
                          · sur le paiement de {eur(r.charge_amount)} du {day(r.charge_created)}
                        </span>
                      )}
                      {r.card_last4 && <span className="text-gray-500"> · carte {r.card_brand ? `${r.card_brand} ` : ''}•••• {r.card_last4}</span>}
                      <span className="ml-1 font-mono text-[10px] text-gray-400">{r.id}</span>
                    </>
                  )}
                </li>
              ))}
              {refunds.length > 1 && <li className="border-t border-gray-200 pt-1 font-semibold">Total remboursé par carte : {eur(total)}</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
