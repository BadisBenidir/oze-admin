import React, { useEffect, useState } from 'react';
import { Gift, Loader2, Undo2, X } from 'lucide-react';
import { invokeEdgeFunction } from '../../../utils/invokeEdgeFunction';

interface Props {
  resellerId: string;
  ticketId?: string;
  onDone: () => void;
}

/**
 * « Offrir un mois d'abonnement » (geste commercial SAV), voir l'edge
 * function admin-gift-subscription-month : prochaine échéance à 0 € pour un
 * abonné en cours, ou mois offert sans engagement pour un abonné résilié.
 */
export const SavSubscriptionGift: React.FC<Props> = ({ resellerId, ticketId, onDone }) => {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [revocable, setRevocable] = useState(false);
  const [canGift, setCanGift] = useState(true);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setRevocable(false);
    setCanGift(true);
    setError(null);
    setDone(null);
    setLoading(true);
    invokeEdgeFunction<{ summary: string; revocable?: boolean; can_gift?: boolean }>('admin-gift-subscription-month', { action: 'preview', resellerId }).then(({ data, error: e }) => {
      setLoading(false);
      if (e) return setError(e);
      setPreview(data?.summary || null);
      setRevocable(!!data?.revocable);
      setCanGift(data?.can_gift !== false);
    });
  }, [open, resellerId]);

  const run = async (action: 'gift' | 'revoke') => {
    if (action === 'revoke' && !window.confirm("Annuler le mois offert ? S'il s'agit d'un abonnement offert à un ancien abonné, il est arrêté tout de suite et le compte est de nouveau suspendu.")) return;
    setBusy(true);
    setError(null);
    const { data, error: e } = await invokeEdgeFunction<{ summary: string }>('admin-gift-subscription-month', { action, resellerId, ticketId });
    setBusy(false);
    if (e) return setError(e);
    setDone(data?.summary || 'Mois offert.');
    onDone();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs font-medium text-violet-800 hover:bg-violet-100"
      >
        <Gift className="h-3.5 w-3.5" /> Offrir un mois d'abonnement
      </button>
      {open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => !busy && setOpen(false)}>
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-semibold text-gray-900">
                <Gift className="h-4 w-4 text-violet-600" /> Offrir un mois d'abonnement
              </h3>
              <button onClick={() => setOpen(false)} disabled={busy} className="rounded-lg p-1 text-gray-400 hover:text-gray-600">
                <X className="h-5 w-5" />
              </button>
            </div>
            {loading && (
              <p className="flex items-center gap-2 text-sm text-gray-500">
                <Loader2 className="h-4 w-4 animate-spin" /> Vérification de l'abonnement…
              </p>
            )}
            {done ? (
              <p className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">✅ {done}</p>
            ) : (
              preview && <p className="rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-900">{preview}</p>
            )}
            {error && <p className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
            <p className="mt-3 text-xs text-gray-500">Noté dans le journal du ticket. Pensez à prévenir le client dans votre réponse.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setOpen(false)} disabled={busy} className="rounded-lg bg-gray-100 px-4 py-2 text-sm text-gray-700 hover:bg-gray-200">
                {done ? 'Fermer' : 'Annuler'}
              </button>
              {!done && revocable && (
                <button
                  onClick={() => run('revoke')}
                  disabled={busy || loading}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  <Undo2 className="h-4 w-4" /> Annuler le mois offert
                </button>
              )}
              {!done && canGift && (
                <button
                  onClick={() => run('gift')}
                  disabled={busy || loading || !preview}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-700 px-4 py-2 text-sm font-medium text-white hover:bg-violet-800 disabled:opacity-50"
                >
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />} Confirmer
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
