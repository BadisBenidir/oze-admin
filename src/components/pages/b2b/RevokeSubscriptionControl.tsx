import React, { useState } from 'react';
import { Ban, RotateCcw } from 'lucide-react';
import { Modal } from '../../ui/Modal';
import { supabase } from '../../../lib/supabase';
import { invokeEdgeFunction } from '../../../utils/invokeEdgeFunction';

interface Preview {
  club: boolean;
  subscription_status: string;
  amount_paid: number;
  period_start: string | null;
  period_end: string | null;
  days_used: number | null;
  days_total: number | null;
  refund: number;
  refund_full: number;
  success?: boolean;
  refund_error?: string | null;
}

const eur = (n: number) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('fr-FR') : '—');

/**
 * Résiliation immédiate d'un abonnement (abonné Club ou membre de communauté,
 * 0237, admin-cancel-subscription) : aperçu du remboursement au prorata puis
 * confirmation. Accès retiré : « Rétablir l'accès ».
 */
export const RevokeSubscriptionControl: React.FC<{
  contactId: string;
  name: string;
  revokedAt: string | null;
  onChanged: () => void;
  compact?: boolean;
  /** Petit bouton texte (liste « À surveiller » des abonnés). */
  label?: string;
}> = ({ contactId, name, revokedAt, onChanged, compact, label }) => {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'prorata' | 'full' | 'custom' | 'none'>('prorata');
  const [customAmount, setCustomAmount] = useState('');
  const chosenRefund = (p: Preview) =>
    mode === 'full' ? p.refund_full : mode === 'none' ? 0 : mode === 'custom' ? Number(customAmount.replace(',', '.')) || 0 : p.refund;

  const start = async () => {
    setOpen(true);
    setPreview(null);
    setError(null);
    setMode('prorata');
    setCustomAmount('');
    setLoading(true);
    const { data, error: e } = await invokeEdgeFunction<Preview>('admin-cancel-subscription', { contactId, action: 'preview' });
    setLoading(false);
    if (e || !data) return setError(e || 'Lecture de l\'abonnement impossible');
    setPreview(data);
  };

  const confirm = async () => {
    setLoading(true);
    setError(null);
    const { data, error: e } = await invokeEdgeFunction<Preview>('admin-cancel-subscription', {
      contactId,
      action: 'confirm',
      refundMode: mode,
      refundAmount: mode === 'custom' ? Number(customAmount.replace(',', '.')) : undefined,
    });
    setLoading(false);
    if (e || !data?.success) return setError(e || 'Résiliation impossible');
    setOpen(false);
    alert(
      data.refund_error
        ? `Abonnement résilié et accès retiré, mais le remboursement a échoué : ${data.refund_error}`
        : `Abonnement résilié et accès retiré.${data.refund ? ` ${eur(data.refund)} remboursés sur sa carte.` : ' Aucun remboursement.'}`
    );
    onChanged();
  };

  const restore = async () => {
    if (!window.confirm(`Rendre l'accès à ${name} ? ${'\n'}Il devra se réabonner pour acheter à nouveau.`)) return;
    const { error: e } = await supabase.rpc('admin_restore_access', { p_contact_id: contactId });
    if (e) return alert(e.message);
    onChanged();
  };

  if (revokedAt) {
    return (
      <span className="inline-flex items-center gap-2">
        <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">Accès retiré le {day(revokedAt)}</span>
        <button type="button" onClick={restore} title="Rétablir l'accès" className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 underline hover:text-gray-900">
          <RotateCcw className="h-3.5 w-3.5" /> Rétablir
        </button>
      </span>
    );
  }

  return (
    <>
      {label ? (
        <button
          type="button"
          onClick={start}
          title="Résilier son abonnement tout de suite (plus aucun prélèvement)"
          className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
        >
          <Ban className="h-3 w-3" /> {label}
        </button>
      ) : compact ? (
        <button
          type="button"
          onClick={start}
          className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
          title="Résilier son abonnement immédiatement (remboursé au prorata)"
        >
          <Ban className="h-4 w-4" />
        </button>
      ) : (
        <button
          type="button"
          onClick={start}
          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
        >
          <Ban className="h-3.5 w-3.5" /> Résilier immédiatement
        </button>
      )}

      <Modal isOpen={open} onClose={() => !loading && setOpen(false)} title={`Résilier l'abonnement de ${name}`}>
        <div className="space-y-4 text-sm">
          {loading && !preview && <p className="text-gray-500">Lecture de l'abonnement chez Stripe…</p>}
          {preview && (
            <>
              <div className="rounded-lg bg-gray-50 p-3 space-y-1">
                <p>Dernier paiement : <strong>{eur(preview.amount_paid)}</strong> pour la période du {day(preview.period_start)} au {day(preview.period_end)}</p>
                {preview.days_total ? <p>Utilisé : {preview.days_used} jour{(preview.days_used || 0) > 1 ? 's' : ''} sur {preview.days_total}</p> : null}
              </div>
              {preview.refund_full > 0 && (
                <div className="space-y-1.5">
                  <p className="font-medium text-gray-900">Remboursement sur sa carte</p>
                  {([
                    ['prorata', `Au prorata du temps restant : ${eur(preview.refund)}`],
                    ['full', `Tout rembourser : ${eur(preview.refund_full)}`],
                    ['custom', 'Autre montant'],
                    ['none', 'Ne rien rembourser'],
                  ] as const).map(([value, label]) => (
                    <label key={value} className="flex cursor-pointer items-center gap-2">
                      <input type="radio" name="refund-mode" checked={mode === value} onChange={() => setMode(value)} className="text-red-600 focus:ring-red-500" />
                      <span>{label}</span>
                      {value === 'custom' && mode === 'custom' && (
                        <input
                          value={customAmount}
                          onChange={(e) => setCustomAmount(e.target.value)}
                          inputMode="decimal"
                          placeholder={`max ${preview.refund_full.toFixed(2).replace('.', ',')}`}
                          className="w-28 rounded-md border border-gray-300 px-2 py-1 text-sm focus:border-gray-500 focus:outline-none"
                          autoFocus
                        />
                      )}
                    </label>
                  ))}
                </div>
              )}
              <ul className="list-disc space-y-1 pl-5 text-gray-600">
                <li>L'abonnement Stripe est arrêté tout de suite, plus aucun prélèvement.</li>
                {['past_due', 'unpaid'].includes(preview.subscription_status) && (
                  <li>Le paiement en échec est abandonné : la facture impayée est annulée chez Stripe, plus aucune relance.</li>
                )}
                <li>Il n'a plus accès au catalogue, aux drops, aux enchères ni au sourcing.</li>
                <li>Il garde son espace pour voir ses commandes, ses factures et son portefeuille.</li>
                <li>Le remboursement est déduit du CA des abonnements.</li>
              </ul>
            </>
          )}
          {error && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-700">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} disabled={loading} className="rounded-lg px-3 py-2 text-gray-600 hover:bg-gray-100">
              Annuler
            </button>
            <button
              type="button"
              onClick={confirm}
              disabled={loading || !preview || (mode === 'custom' && !(Number(customAmount.replace(',', '.')) >= 0 && Number(customAmount.replace(',', '.')) <= (preview?.refund_full || 0)))}
              className="rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50"
            >
              {loading && preview ? 'Résiliation…' : `Résilier${preview && chosenRefund(preview) > 0 ? ` et rembourser ${eur(chosenRefund(preview))}` : ''}`}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
};
