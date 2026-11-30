import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Loader2, Truck, Undo2, Wallet, X } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { invokeEdgeFunction } from '../../../utils/invokeEdgeFunction';
import type { SavAdminTicket } from '../../../hooks/useSavAdmin';

type Method = 'wallet' | 'stripe';

interface ShipmentRow {
  id: string;
  requested_at: string;
  delivery_type: string | null;
  status: string;
  shipping_cost: number;
  shipping_refunded_amount: number;
  stripe_session_id: string | null;
  items: number;
  parcels: number;
}

const eur = (n: number) => `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const day = (d: string) => new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
const DELIVERY: Record<string, string> = { point_relais: 'Point relais', domicile: 'Domicile', home: 'Domicile', pickup: 'Retrait' };

/**
 * Ticket SAV : demandes de livraison payées du client, avec remboursement
 * (partiel) des frais de port en crédit OZË ou sur la carte (0315,
 * fonction refund-shipping). Ne touche à aucun article.
 */
export const SavShippingRefunds: React.FC<{
  ticket: SavAdminTicket;
  canDecide: boolean;
  walletBalance: number | null;
  onDone: () => void;
}> = ({ ticket, canDecide, walletBalance, onDone }) => {
  const [rows, setRows] = useState<ShipmentRow[]>([]);
  const [open, setOpen] = useState<ShipmentRow | null>(null);

  const load = useCallback(async () => {
    if (!ticket.reseller_id) return;
    const { data } = await supabase
      .from('shipments')
      .select('id, requested_at, delivery_type, status, shipping_cost, shipping_refunded_amount, stripe_session_id, order_items!order_items_shipment_id_fkey(count), shipment_parcels(count)')
      .eq('reseller_id', ticket.reseller_id)
      .gt('shipping_cost', 0)
      .neq('status', 'cancelled')
      .order('requested_at', { ascending: false })
      .limit(8);
    type Raw = Omit<ShipmentRow, 'items' | 'parcels'> & { order_items: { count: number }[]; shipment_parcels: { count: number }[] };
    setRows(
      ((data || []) as unknown as Raw[]).map((s) => ({
        ...s,
        shipping_cost: Number(s.shipping_cost) || 0,
        shipping_refunded_amount: Number(s.shipping_refunded_amount) || 0,
        items: s.order_items?.[0]?.count ?? 0,
        parcels: s.shipment_parcels?.[0]?.count ?? 0,
      }))
    );
  }, [ticket.reseller_id]);

  useEffect(() => {
    load();
  }, [load]);

  if (rows.length === 0) return <p className="text-sm text-gray-400">Aucune livraison payée.</p>;
  return (
    <>
      <ul className="space-y-2">
        {rows.map((s) => {
          const remaining = Math.round((s.shipping_cost - s.shipping_refunded_amount) * 100) / 100;
          return (
            <li key={s.id} className="flex items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-gray-900">
                  <Truck className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                  <span>{day(s.requested_at)} · {DELIVERY[s.delivery_type || ''] || s.delivery_type || 'Livraison'}</span>
                </div>
                <div className="text-xs text-gray-500">
                  {s.items} article{s.items > 1 ? 's' : ''} · {s.parcels} colis · port {eur(s.shipping_cost)}
                  {s.shipping_refunded_amount > 0 && <span className="text-green-700"> · remboursé {eur(s.shipping_refunded_amount)}</span>}
                </div>
              </div>
              {canDecide && remaining > 0 && (
                <button
                  onClick={() => setOpen(s)}
                  title="Rembourser tout ou partie des frais de port"
                  className="shrink-0 rounded-lg border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                >
                  <Undo2 className="inline h-3.5 w-3.5" /> Port
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {open && (
        <ShippingRefundModal
          ticket={ticket}
          shipment={open}
          walletBalance={walletBalance}
          onClose={() => setOpen(null)}
          onDone={() => {
            load();
            onDone();
          }}
        />
      )}
    </>
  );
};

const message = (amount: number, method: Method) =>
  `Bonjour,\n\nVous avez raison, merci de nous l'avoir signalé. Nous vous remboursons ${eur(amount)} sur vos frais de port${
    method === 'stripe'
      ? ' sur votre moyen de paiement d\'origine : le remboursement apparaîtra sous 5 à 10 jours ouvrés selon votre banque.'
      : ' en crédit sur votre portefeuille OZË : il est disponible immédiatement pour vos prochains achats.'
  }\n\nBelle journée,\nL'équipe OZË Paris`;

const ShippingRefundModal: React.FC<{
  ticket: SavAdminTicket;
  shipment: ShipmentRow;
  walletBalance: number | null;
  onClose: () => void;
  onDone: () => void;
}> = ({ ticket, shipment, walletBalance, onClose, onDone }) => {
  const remaining = Math.round((shipment.shipping_cost - shipment.shipping_refunded_amount) * 100) / 100;
  const [amountText, setAmountText] = useState(String(remaining).replace('.', ','));
  const [method, setMethod] = useState<Method>('wallet');
  const [reason, setReason] = useState(`SAV ${ticket.number} : frais de port trop élevés`);
  const [notify, setNotify] = useState(true);
  const amount = Math.round(Number(amountText.replace(/\s/g, '').replace(',', '.')) * 100) / 100;
  const [text, setText] = useState(message(remaining, 'wallet'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = amount > 0 && amount <= remaining;

  useEffect(() => {
    if (valid) setText(message(amount, method));
  }, [amount, method, valid]);

  const confirm = async () => {
    if (!valid) return setError(`Montant entre 0,01 et ${eur(remaining)}.`);
    setBusy(true);
    setError(null);
    const { error: fnError } = await invokeEdgeFunction('refund-shipping', { shipment_id: shipment.id, amount, method, reason: reason.trim() });
    if (fnError) {
      setBusy(false);
      return setError(fnError);
    }
    if (notify && text.trim()) {
      await supabase.rpc('sav_admin_reply', { p_ticket_id: ticket.id, p_content: text.trim(), p_internal: false, p_attachments: [], p_new_status: 'resolved' });
    } else {
      await supabase.rpc('sav_admin_reply', {
        p_ticket_id: ticket.id,
        p_content: `Frais de port remboursés : ${eur(amount)} (${method === 'stripe' ? 'carte' : 'crédit portefeuille'}).`,
        p_internal: true,
        p_attachments: [],
        p_new_status: null,
      });
    }
    setBusy(false);
    onDone();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="fixed inset-0 bg-black/40" onClick={() => !busy && onClose()} />
      <div className="flex min-h-full items-center justify-center p-4">
        <div className="relative w-full max-w-lg rounded-2xl bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-gray-100 p-5">
            <h2 className="text-lg font-semibold text-gray-900">Rembourser les frais de port</h2>
            <button onClick={onClose} disabled={busy} className="rounded-lg p-1 text-gray-400 hover:text-gray-600">
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="space-y-4 p-5">
            <p className="text-sm text-gray-600">
              Demande du {day(shipment.requested_at)} : {shipment.items} article{shipment.items > 1 ? 's' : ''}, {shipment.parcels} colis, port payé{' '}
              <strong>{eur(shipment.shipping_cost)}</strong>
              {shipment.shipping_refunded_amount > 0 && <> (déjà remboursé {eur(shipment.shipping_refunded_amount)})</>}.
            </p>

            <label className="block text-sm font-medium text-gray-700">
              Montant à rembourser (max {eur(remaining)})
              <input
                inputMode="decimal"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-gray-200 px-2.5 text-sm font-normal"
              />
            </label>

            <div>
              <p className="mb-2 text-sm font-medium text-gray-700">Mode de remboursement</p>
              <div className="space-y-2 text-sm">
                <label className="flex items-center gap-2 text-gray-700">
                  <input type="radio" checked={method === 'wallet'} onChange={() => setMethod('wallet')} className="h-4 w-4 accent-gray-900" />
                  En crédit OZË (portefeuille, immédiat)
                </label>
                <label className={`flex items-center gap-2 ${shipment.stripe_session_id ? 'text-gray-700' : 'text-gray-400'}`}>
                  <input type="radio" checked={method === 'stripe'} disabled={!shipment.stripe_session_id} onChange={() => setMethod('stripe')} className="h-4 w-4 accent-gray-900" />
                  Sur la carte (paiement des frais de port, 5 à 10 jours)
                  {!shipment.stripe_session_id && <span className="text-xs">: port non payé par carte</span>}
                </label>
              </div>
            </div>

            {walletBalance != null && method === 'wallet' && valid && (
              <div className="flex items-start gap-2 rounded-lg bg-gray-50 p-3 text-sm text-gray-700">
                <Wallet className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                <div>
                  Portefeuille : <strong>{eur(walletBalance)}</strong> → <strong>{eur(walletBalance + amount)}</strong>
                </div>
              </div>
            )}

            <label className="block text-sm font-medium text-gray-700">
              Raison (interne)
              <input value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-gray-200 px-2.5 text-sm font-normal" />
            </label>

            <div>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="h-4 w-4 accent-gray-900" />
                Prévenir le client et passer le ticket en « Résolu »
              </label>
              {notify && (
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  rows={6}
                  maxLength={5000}
                  className="mt-2 w-full rounded-lg border border-gray-200 p-3 text-sm text-gray-800 focus:border-gray-400 focus:outline-none"
                />
              )}
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button onClick={onClose} disabled={busy} className="rounded-lg px-4 py-2 text-sm text-gray-600 hover:bg-gray-100">
                Retour
              </button>
              <button
                onClick={confirm}
                disabled={busy || !valid}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Rembourser {valid ? eur(amount) : ''}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
