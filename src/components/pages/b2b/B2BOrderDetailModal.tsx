import React, { useCallback, useEffect, useState } from 'react';
import { X, Package, Trash2, AlertCircle, AlertTriangle, MapPin, Ban, BadgeCheck, RefreshCw, Gift } from 'lucide-react';
import { Badge } from '../../ui/Badge';
import { B2BOrder, B2BOrderItem, B2BOrderComputedStatus, getRequesterDisplayName } from '../../../hooks/useB2BOrders';
import { cancelOrderItem, cancelOrder, cancelEntrupyCertificate } from '../../../hooks/useCancelOrderItem';
import { useSendcloudSync } from '../../../hooks/useSendcloudSync';
import { supabase } from '../../../lib/supabase';
import { invokeEdgeFunction } from '../../../utils/invokeEdgeFunction';
import { AdminAuctionItem, AuctionRestockAction, CancelAuctionItemResult } from '../../../hooks/useAdminAuctionItems';
import { CancelAuctionItemModal } from './auctions/CancelAuctionItemModal';
import { ProductDetail } from '../ProductDetail';
import { useOrderCreditNotes, downloadCreditNote } from '../../../hooks/useInvoices';
import { StripeRefundDetails } from './StripeRefundDetails';

// `orders.shipping_address` est stocké dans la forme assemblée par
// b2b-checkout (address/postcode/city/country/pickup_point_*/delivery_type/
// instructions — voir deliveryAddress dans l'edge function), pas dans la
// forme brute envoyée par le client (line1/postal_code, qui finit elle dans
// `billing_address`).
const formatShippingAddress = (address: Record<string, unknown> | null | undefined) => {
  const isPointRelais = address?.delivery_type === 'point_relais';
  return {
    isPointRelais,
    street: (address?.address as string) || '',
    city: (address?.city as string) || '',
    postalCode: (address?.postcode as string) || '',
    country: (address?.country as string) || '',
    phone: (address?.phone as string) || '',
    instructions: (address?.instructions as string) || '',
    pickupPointName: (address?.pickup_point_name as string) || '',
    pickupPointNetwork: (address?.pickup_point_network as string) || '',
    pickupPointAddress: (address?.pickup_point_address as string) || '',
  };
};

/**
 * Résout le VRAI lieu de livraison à afficher. Priorité au point relais
 * choisi lors d'une demande de livraison faite APRÈS le checkout
 * (shipments.parcel_point via order_items.shipment_id, voir 0062/0065) sur
 * l'adresse saisie au checkout initial (order.shipping_address) : les deux
 * peuvent différer quand le revendeur change de point relais depuis "Prêts
 * à être expédiés" — c'est ce choix-là qui sert réellement à générer
 * l'étiquette (generate-b2b-shipment-labels), pas l'adresse de checkout.
 */
const resolveDeliveryDisplay = (order: B2BOrder): ReturnType<typeof formatShippingAddress> => {
  const withRelayShipment = order.order_items.find(
    (i) => i.status === 'active' && i.shipment?.delivery_type === 'point_relais' && i.shipment.parcel_point
  );
  const pp = withRelayShipment?.shipment?.parcel_point;
  if (pp) {
    return {
      isPointRelais: true,
      street: '',
      city: pp.city || '',
      postalCode: pp.zipCode || '',
      country: pp.country || '',
      phone: '',
      instructions: '',
      pickupPointName: pp.name || 'Point Relais',
      pickupPointNetwork: pp.network || '',
      pickupPointAddress: pp.address || '',
    };
  }
  return formatShippingAddress(order.shipping_address);
};

const CANCEL_REASONS = [
  'Rupture de stock / Article introuvable',
  'Défaut majeur découvert avant envoi',
  'Demande du client',
] as const;
const OTHER_REASON = '__other__';

/** Raison d'annulation : liste, ou « Autre raison » saisie, plus une explication facultative. */
const useCancelReason = () => {
  const [choice, setChoice] = useState<string>(CANCEL_REASONS[0]);
  const [other, setOther] = useState('');
  const [details, setDetails] = useState('');
  const base = choice === OTHER_REASON ? other.trim() : choice;
  const reason = [base, details.trim()].filter(Boolean).join(' — ');
  const field = (id: string) => (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-medium text-gray-700">
        Raison de l'annulation
      </label>
      <select
        id={id}
        value={choice}
        onChange={(e) => setChoice(e.target.value)}
        className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-gray-400 text-sm bg-white"
      >
        {CANCEL_REASONS.map((r) => (
          <option key={r} value={r}>{r}</option>
        ))}
        <option value={OTHER_REASON}>Autre raison…</option>
      </select>
      {choice === OTHER_REASON && (
        <input
          value={other}
          onChange={(e) => setOther(e.target.value)}
          placeholder="Raison de l'annulation"
          className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-gray-400 text-sm"
          autoFocus
        />
      )}
      <textarea
        value={details}
        onChange={(e) => setDetails(e.target.value)}
        rows={3}
        placeholder="Explication (facultatif)"
        className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-gray-400 text-sm resize-y"
      />
    </div>
  );
  return { reason, valid: base.length > 0, field };
};

const RESTOCK_OPTIONS: { value: 'draft' | 'for-sale-b2b' | 'archived'; label: string }[] = [
  { value: 'draft', label: 'Remettre en brouillon' },
  { value: 'for-sale-b2b', label: 'Remettre au catalogue B2B' },
  { value: 'archived', label: "Archiver l'article" },
];

// Déduit de l'état réel des articles (computeB2BOrderStatus), pas de la
// colonne statique orders.status figée à 'confirmed' depuis le paiement.
const orderStatusBadge = (status: B2BOrderComputedStatus) => {
  switch (status) {
    case 'delivered':
      return <Badge variant="successStrong">Livrée</Badge>;
    case 'shipped':
      return <Badge variant="info">Expédiée</Badge>;
    case 'preparing':
      return <Badge variant="warning">En préparation</Badge>;
    case 'in_stock':
      return <Badge variant="default">En stock</Badge>;
    case 'cancelled':
      return <Badge variant="danger">Annulée</Badge>;
    default:
      return <Badge variant="success">Confirmée</Badge>;
  }
};

const refundMethodLabel = (method?: string | null) =>
  method === 'wallet' ? 'crédit portefeuille' : method === 'stripe' ? 'Stripe' : '';

const fulfillmentBadge = (status: B2BOrderItem['fulfillment_status']) => {
  switch (status) {
    case 'received':
      return <Badge variant="warning">Reçu</Badge>;
    case 'ready_to_ship':
      return <Badge variant="info">Prêt à expédier</Badge>;
    case 'delivery_requested':
      return <Badge variant="info">Livraison demandée</Badge>;
    case 'label_created':
      return <Badge variant="warning">En préparation</Badge>;
    case 'shipped':
      return <Badge variant="info">Expédié / En transit</Badge>;
    case 'delivered':
      return <Badge variant="success">Livré</Badge>;
    default:
      return null;
  }
};

// Choix du mode de remboursement, partagé entre l'annulation d'un article et
// celle de la commande entière — l'option Stripe n'est proposée que si la
// commande a réellement été payée (au moins en partie) par carte.
const RefundMethodChoice: React.FC<{
  value: 'wallet' | 'stripe';
  onChange: (v: 'wallet' | 'stripe') => void;
  hasStripePayment: boolean;
}> = ({ value, onChange, hasStripePayment }) => (
  <div>
    <label className="block text-sm font-medium text-gray-700 mb-2">Mode de remboursement</label>
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm text-gray-700">
        <input
          type="radio"
          name="refund-method"
          checked={value === 'wallet'}
          onChange={() => onChange('wallet')}
          className="h-4 w-4 text-gray-900 focus:ring-gray-900"
        />
        💳 Rembourser en crédit portefeuille (Solde B2B)
      </label>
      <label className={`flex items-center gap-2 text-sm ${hasStripePayment ? 'text-gray-700' : 'text-gray-400'}`}>
        <input
          type="radio"
          name="refund-method"
          checked={value === 'stripe'}
          disabled={!hasStripePayment}
          onChange={() => onChange('stripe')}
          className="h-4 w-4 text-gray-900 focus:ring-gray-900 disabled:opacity-50"
        />
        🏦 Rembourser via Stripe (paiement d'origine)
      </label>
      {!hasStripePayment && (
        <p className="text-xs text-gray-400 pl-6">Aucun paiement Stripe sur cette commande — seul le portefeuille est disponible.</p>
      )}
    </div>
  </div>
);

interface CancelItemPanelProps {
  item: B2BOrderItem;
  isPaid: boolean;
  hasStripePayment: boolean;
  onCancel: () => void;
  onConfirmed: (result: { new_total_amount?: number; order_status?: string; refund_status?: string; refund_method?: string | null; refund_error?: string }) => void;
}

const CancelItemPanel: React.FC<CancelItemPanelProps> = ({ item, isPaid, hasStripePayment, onCancel, onConfirmed }) => {
  const refundAmount = item.line_total + (item.insured ? item.insurance_cost : 0);
  const { reason, valid: reasonValid, field: reasonField } = useCancelReason();
  const [restockAction, setRestockAction] = useState<'draft' | 'for-sale-b2b' | 'archived'>('draft');
  const [refundMethod, setRefundMethod] = useState<'wallet' | 'stripe'>('wallet');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleConfirm = async () => {
    if (!reasonValid) return setError("Indique la raison de l'annulation");
    setSubmitting(true);
    setError('');
    const result = await cancelOrderItem(item.id, reason, restockAction, isPaid ? refundMethod : undefined);
    setSubmitting(false);

    if (!result.success) {
      setError(result.error || "Impossible d'annuler cet article");
      return;
    }
    onConfirmed(result);
  };

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto">
      <div className="fixed inset-0 bg-black bg-opacity-50" onClick={onCancel} />
      <div className="flex min-h-full items-center justify-center p-4">
        <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between p-5 border-b border-gray-100">
            <h3 className="text-base font-semibold text-gray-900">Annuler cet article</h3>
            <button onClick={onCancel} className="p-1 text-gray-400 hover:text-gray-600 rounded-lg transition-colors">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="bg-gray-50 rounded-lg p-3 flex items-center gap-3">
              <div className="h-10 w-10 bg-white rounded-lg flex items-center justify-center flex-shrink-0 overflow-hidden border border-gray-100">
                {item.product_snapshot?.images?.[0] ? (
                  <img src={item.product_snapshot.images[0]} alt="" className="h-full w-full object-cover" />
                ) : (
                  <Package className="h-4 w-4 text-gray-300" />
                )}
              </div>
              <div>
                <p className="text-sm font-medium text-gray-900">{item.product_snapshot?.name || 'Produit'}</p>
                <p className="text-xs text-gray-500">
                  {item.line_total.toFixed(0)} €{item.insured ? ` + ${item.insurance_cost.toFixed(2)} € d'assurance` : ''}
                </p>
                {isPaid && (
                  <p className="text-xs font-medium text-gray-700 mt-0.5">À rembourser : {refundAmount.toFixed(2)} €</p>
                )}
              </div>
            </div>

            {reasonField('cancel-reason')}

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Que faire de l'article ?</label>
              <div className="space-y-2">
                {RESTOCK_OPTIONS.map((opt) => (
                  <label key={opt.value} className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="radio"
                      name="restock-action"
                      value={opt.value}
                      checked={restockAction === opt.value}
                      onChange={() => setRestockAction(opt.value)}
                      className="h-4 w-4 text-gray-900 focus:ring-gray-900"
                    />
                    {opt.label}
                  </label>
                ))}
              </div>
            </div>

            {isPaid && (
              <RefundMethodChoice value={refundMethod} onChange={setRefundMethod} hasStripePayment={hasStripePayment} />
            )}

            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2">
                <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                <p className="text-sm text-red-700">{error}</p>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-3 p-5 pt-0">
            <button
              onClick={onCancel}
              disabled={submitting}
              className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors text-sm disabled:opacity-50"
            >
              Retour
            </button>
            <button
              onClick={handleConfirm}
              disabled={submitting}
              className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors text-sm font-medium disabled:opacity-50"
            >
              {submitting ? 'Annulation...' : "Confirmer l'annulation"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface CancelOrderPanelProps {
  order: B2BOrder;
  isPaid: boolean;
  hasStripePayment: boolean;
  onCancel: () => void;
  onConfirmed: (result: { total_refund?: number; refund_status?: string; refund_method?: string | null; refund_error?: string }) => void;
}

const CancelOrderPanel: React.FC<CancelOrderPanelProps> = ({ order, isPaid, hasStripePayment, onCancel, onConfirmed }) => {
  const activeItems = order.order_items.filter((i) => i.status === 'active');
  const totalToRefund = activeItems.reduce((sum, i) => sum + i.line_total + (i.insured ? i.insurance_cost : 0), 0);

  const { reason, valid: reasonValid, field: reasonField } = useCancelReason();
  const [restockAction, setRestockAction] = useState<'draft' | 'for-sale-b2b' | 'archived'>('draft');
  const [refundMethod, setRefundMethod] = useState<'wallet' | 'stripe'>('wallet');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleConfirm = async () => {
    if (!reasonValid) return setError("Indique la raison de l'annulation");
    setSubmitting(true);
    setError('');
    const result = await cancelOrder(order.id, reason, restockAction, isPaid ? refundMethod : undefined);
    setSubmitting(false);

    if (!result.success) {
      setError(result.error || "Impossible d'annuler cette commande");
      return;
    }
    onConfirmed(result);
  };

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto">
      <div className="fixed inset-0 bg-black bg-opacity-50" onClick={onCancel} />
      <div className="flex min-h-full items-center justify-center p-4">
        <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between p-5 border-b border-gray-100">
            <h3 className="text-base font-semibold text-gray-900">Annuler toute la commande</h3>
            <button onClick={onCancel} className="p-1 text-gray-400 hover:text-gray-600 rounded-lg transition-colors">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="bg-gray-50 rounded-lg p-3">
              <p className="text-sm text-gray-700">
                {activeItems.length} article{activeItems.length > 1 ? 's' : ''} de la commande #{order.order_number}
              </p>
              <p className="text-sm font-semibold text-gray-900 mt-1">Total à rembourser : {totalToRefund.toFixed(0)} €</p>
            </div>

            {reasonField('cancel-order-reason')}

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Que faire des articles ?</label>
              <div className="space-y-2">
                {RESTOCK_OPTIONS.map((opt) => (
                  <label key={opt.value} className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="radio"
                      name="restock-action-order"
                      value={opt.value}
                      checked={restockAction === opt.value}
                      onChange={() => setRestockAction(opt.value)}
                      className="h-4 w-4 text-gray-900 focus:ring-gray-900"
                    />
                    {opt.label}
                  </label>
                ))}
              </div>
            </div>

            {isPaid && (
              <RefundMethodChoice value={refundMethod} onChange={setRefundMethod} hasStripePayment={hasStripePayment} />
            )}

            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2">
                <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                <p className="text-sm text-red-700">{error}</p>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-3 p-5 pt-0">
            <button
              onClick={onCancel}
              disabled={submitting}
              className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors text-sm disabled:opacity-50"
            >
              Retour
            </button>
            <button
              onClick={handleConfirm}
              disabled={submitting}
              className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors text-sm font-medium disabled:opacity-50"
            >
              {submitting ? 'Annulation...' : 'Confirmer l\'annulation de la commande'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface B2BOrderDetailModalProps {
  order: B2BOrder | null;
  onClose: () => void;
  /** Rafraîchit la liste des commandes du parent après une annulation d'article. */
  onOrderUpdated: () => void;
}

export const B2BOrderDetailModal: React.FC<B2BOrderDetailModalProps> = ({ order, onClose, onOrderUpdated }) => {
  const [cancellingItem, setCancellingItem] = useState<B2BOrderItem | null>(null);
  const [cancellingOrder, setCancellingOrder] = useState(false);
  const [cancellingAuctionItem, setCancellingAuctionItem] = useState<AdminAuctionItem | null>(null);
  const [auctionCancelError, setAuctionCancelError] = useState<string | null>(null);
  const [refundNotice, setRefundNotice] = useState<string | null>(null);
  const { sync: syncSendcloud } = useSendcloudSync();
  const [syncingShipmentId, setSyncingShipmentId] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [pendingGifts, setPendingGifts] = useState<{ id: string; quantity: number }[]>([]);
  const [deferringGiftId, setDeferringGiftId] = useState<string | null>(null);
  const [cancellingEntrupyId, setCancellingEntrupyId] = useState<string | null>(null);
  // Article remboursé en crédit : remboursement par carte à la place (convert-item-refund-to-card).
  const [convertingItemId, setConvertingItemId] = useState<string | null>(null);
  // Avoirs (0232) : rechargés quand un remboursement change.
  const { creditNotes, refresh: refreshCreditNotes } = useOrderCreditNotes(order?.id);
  const refundKey = (order?.order_items || []).map((i) => `${i.id}:${i.refund_status}`).join(',');
  useEffect(() => { refreshCreditNotes(); }, [refundKey, refreshCreditNotes]);
  // Certificat Entrupy annulé et recrédité, pas encore remboursé par carte
  // (même calcul que convert-item-refund-to-card, action entrupy_convert).
  const [entrupyCredit, setEntrupyCredit] = useState(0);
  const [convertingEntrupy, setConvertingEntrupy] = useState(false);
  const entrupyKey = (order?.order_items || []).map((i) => `${i.id}:${i.entrupy_requested ? 1 : 0}`).join(',');
  const loadEntrupyCredit = useCallback(async () => {
    if (!order) return setEntrupyCredit(0);
    const { data } = await supabase.from('wallet_transactions').select('amount, type, note').eq('order_id', order.id).eq('status', 'success');
    const rows = (data || []) as { amount: number; type: string; note: string | null }[];
    const sum = (list: typeof rows) => list.reduce((s, r) => s + Number(r.amount || 0), 0);
    const credits = rows.filter((r) => r.type === 'remboursement');
    const entrupy = sum(credits.filter((r) => /entrupy/i.test(r.note || '')));
    const converted = -sum(rows.filter((r) => r.type === 'ajustement_admin' && (r.note || '').startsWith('Remboursement par carte (au lieu du crédit)')));
    setEntrupyCredit(Math.round(Math.max(0, Math.min(entrupy, sum(credits) - converted)) * 100) / 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id]);
  useEffect(() => { loadEntrupyCredit(); }, [loadEntrupyCredit, entrupyKey, refundKey]);
  const handleEntrupyToCard = async () => {
    if (!order) return;
    if (!window.confirm(`Rembourser ${entrupyCredit.toFixed(2)} € par carte (Stripe) pour le certificat Entrupy annulé, et retirer ${entrupyCredit.toFixed(2)} € de son portefeuille ?`)) return;
    setConvertingEntrupy(true);
    const { data, error } = await invokeEdgeFunction<{ refunded_amount: number; wallet_recredited: number }>('convert-item-refund-to-card', {
      action: 'entrupy_convert',
      order_id: order.id,
      amount: entrupyCredit,
    });
    setConvertingEntrupy(false);
    if (error || !data) {
      alert(error || 'Remboursement impossible');
      return;
    }
    setRefundNotice(
      data.wallet_recredited > 0
        ? `${data.refunded_amount.toFixed(2)} € remboursés par carte ; ${data.wallet_recredited.toFixed(2)} € n'ont pas pu l'être et restent en crédit portefeuille.`
        : `Certificat Entrupy : ${data.refunded_amount.toFixed(2)} € remboursés par carte et retirés du portefeuille du membre.`
    );
    await loadEntrupyCredit();
    onOrderUpdated();
  };
  // Article prêt à expédier sans demande : remis en « livraison demandée » (0226).
  const [requestingDeliveryId, setRequestingDeliveryId] = useState<string | null>(null);
  // Facture commune avec d'autres commandes du même acheteur (0227).
  const [sharedInvoice, setSharedInvoice] = useState<{ number: string; orders: string[] } | null>(null);
  const [linkCandidates, setLinkCandidates] = useState<{ id: string; order_number: string; created_at: string; total_amount: number }[] | null>(null);
  const [linkTarget, setLinkTarget] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  // Fiche article ouverte par-dessus la commande (clic sur la photo ou le nom).
  const [viewingProductId, setViewingProductId] = useState<string | null>(null);
  const loadSharedInvoiceInfo = useCallback(async () => {
    setSharedInvoice(null);
    if (!order) return;
    const { data: inv } = await supabase
      .from('invoices')
      .select('id, merged_into_invoice_id')
      .eq('order_id', order.id)
      .eq('kind', 'order')
      .maybeSingle();
    if (!inv) return;
    const primaryId = inv.merged_into_invoice_id || inv.id;
    const { data: group } = await supabase
      .from('invoices')
      .select('id, invoice_number, order:orders(order_number)')
      .or(`id.eq.${primaryId},merged_into_invoice_id.eq.${primaryId}`);
    if (!group || group.length < 2) return;
    const primary = group.find((g) => g.id === primaryId);
    setSharedInvoice({
      number: primary?.invoice_number || '',
      orders: group.map((g) => {
        const o = Array.isArray(g.order) ? g.order[0] : g.order;
        return (o as { order_number?: string } | null)?.order_number || '';
      }).filter(Boolean),
    });
  }, [order]);
  useEffect(() => {
    loadSharedInvoiceInfo();
    setLinkCandidates(null);
    setLinkTarget('');
  }, [loadSharedInvoiceInfo]);
  const pendingGiftQuantity = pendingGifts.reduce((sum, g) => sum + g.quantity, 0);

  // Rappel visuel "n'oublie pas le portefeuille offert" — voir
  // 0101_b2b_gift_rewards.sql. Uniquement les cadeaux RÉELLEMENT assignés à
  // CETTE commande (assign_pending_gift_rewards, 0102) — jamais un cadeau
  // encore 'pending' du même revendeur, qui n'a pas forcément vocation à
  // partir dans cette commande précise (il attend son tour sur une
  // commande éligible future).
  const fetchPendingGifts = useCallback(() => {
    if (!order) {
      setPendingGifts([]);
      return;
    }
    supabase
      .from('b2b_gift_rewards')
      .select('id, quantity')
      .eq('assigned_order_id', order.id)
      .neq('status', 'shipped')
      .then(({ data, error: fetchError }) => {
        if (fetchError) return;
        setPendingGifts(data || []);
      });
  }, [order]);

  useEffect(() => {
    fetchPendingGifts();
  }, [fetchPendingGifts]);

  const handleDeferGift = async (giftId: string) => {
    setDeferringGiftId(giftId);
    await supabase.rpc('defer_gift_reward_to_next_shipment', { p_gift_id: giftId });
    setDeferringGiftId(null);
    fetchPendingGifts();
  };

  const handleCancelEntrupy = async (orderItemId: string) => {
    if (!window.confirm("Annuler le certificat Entrupy de cet article ? 19,99 € seront recrédités sur le portefeuille du revendeur — l'article lui-même reste dans la commande.")) {
      return;
    }
    setCancellingEntrupyId(orderItemId);
    const result = await cancelEntrupyCertificate(orderItemId);
    setCancellingEntrupyId(null);
    if (!result.success) {
      setRefundNotice(`Erreur lors de l'annulation du certificat : ${result.error}`);
      return;
    }
    if (result.refund_status === 'succeeded') {
      setRefundNotice('Certificat Entrupy annulé — 19,99 € remboursés sur le portefeuille du revendeur.');
    } else if (result.refund_status === 'failed') {
      setRefundNotice(`Certificat annulé, mais le remboursement a échoué (${result.refund_error || 'erreur inconnue'}) — à traiter manuellement.`);
    } else {
      setRefundNotice('Certificat Entrupy annulé.');
    }
    onOrderUpdated();
  };

  if (!order) return null;

  const isPaid = order.payment_status === 'paid';
  const hasStripePayment = Boolean(order.stripe_payment_intent_id);
  const hasActiveItems = order.order_items.some((i) => i.status === 'active');

  const handleSyncSendcloud = async (shipmentId: string) => {
    setSyncError(null);
    setSyncingShipmentId(shipmentId);
    const result = await syncSendcloud(shipmentId);
    setSyncingShipmentId(null);
    if (!result.success) {
      setSyncError(result.error || 'Impossible de contacter Sendcloud');
      return;
    }
    onOrderUpdated();
  };

  // Article remboursé en crédit : remboursement par carte à la place (convert-item-refund-to-card).
  const handleConvertToCard = async (itemId: string) => {
    setConvertingItemId(itemId);
    const { data: preview, error: previewError } = await invokeEdgeFunction<{ suggested_amount: number; wallet_balance: number }>(
      'convert-item-refund-to-card',
      { action: 'preview', order_item_id: itemId }
    );
    if (previewError || !preview) {
      setConvertingItemId(null);
      alert(previewError || 'Impossible de préparer le remboursement');
      return;
    }
    const answer = window.prompt(
      `Montant à rembourser par carte et à retirer du portefeuille du membre (solde actuel : ${preview.wallet_balance.toFixed(2)} €) :`,
      preview.suggested_amount.toFixed(2)
    );
    const amount = answer ? Number(answer.replace(',', '.')) : NaN;
    if (!answer || !amount || amount <= 0) {
      setConvertingItemId(null);
      return;
    }
    if (!window.confirm(`Rembourser ${amount.toFixed(2)} € par carte (Stripe) et retirer ${amount.toFixed(2)} € de son portefeuille ?`)) {
      setConvertingItemId(null);
      return;
    }
    const { data, error } = await invokeEdgeFunction<{ refunded_amount: number; wallet_recredited: number }>('convert-item-refund-to-card', {
      action: 'convert',
      order_item_id: itemId,
      amount,
    });
    setConvertingItemId(null);
    if (error || !data) {
      alert(error || 'Remboursement impossible');
      return;
    }
    setRefundNotice(
      data.wallet_recredited > 0
        ? `${data.refunded_amount.toFixed(2)} € remboursés par carte ; ${data.wallet_recredited.toFixed(2)} € n'ont pas pu l'être et restent en crédit portefeuille.`
        : `${data.refunded_amount.toFixed(2)} € remboursés par carte et retirés du portefeuille du membre.`
    );
    onOrderUpdated();
  };

  // Remboursement en échec (ex. paiement mixte carte + portefeuille) : carte
  // pour la part payée par carte, le reste recrédité sur le portefeuille.
  const handleRetryRefund = async (itemId: string) => {
    if (!window.confirm('Relancer le remboursement ? La part payée par carte est remboursée sur la carte, la part payée avec le portefeuille est recréditée sur le portefeuille.')) return;
    setConvertingItemId(itemId);
    const { data, error } = await invokeEdgeFunction<{ refunded_amount: number; wallet_recredited: number }>('convert-item-refund-to-card', {
      action: 'retry',
      order_item_id: itemId,
    });
    setConvertingItemId(null);
    if (error || !data) {
      alert(error || 'Remboursement impossible');
      return;
    }
    setRefundNotice(
      [
        data.refunded_amount > 0 ? `${data.refunded_amount.toFixed(2)} € remboursés par carte` : null,
        data.wallet_recredited > 0 ? `${data.wallet_recredited.toFixed(2)} € recrédités sur le portefeuille` : null,
      ].filter(Boolean).join(' ; ') + '.'
    );
    onOrderUpdated();
  };

  const handleRequestDelivery = async (itemId: string) => {
    if (!window.confirm("Remettre cet article en « Livraison demandée » ? Une demande de livraison est créée pour l'acheteur, vers la même destination que sa dernière demande (frais de port 0 €), ou l'article est ajouté à sa demande déjà en attente.")) return;
    setRequestingDeliveryId(itemId);
    const { data, error } = await supabase.rpc('admin_request_delivery_for_item', { p_item_id: itemId });
    setRequestingDeliveryId(null);
    if (error) {
      alert(error.message);
      return;
    }
    const result = data as { added_to_existing?: boolean; delivery_type?: string } | null;
    setRefundNotice(
      result?.added_to_existing
        ? "Article ajouté à la demande de livraison déjà en attente de l'acheteur."
        : `Demande de livraison créée (${result?.delivery_type === 'point_relais' ? 'point relais' : 'domicile'}) : elle apparaît dans Demandes de livraison › En attente.`
    );
    onOrderUpdated();
  };

  const openLinkCandidates = async () => {
    if (!order?.placed_by_profile_id) {
      alert("Acheteur inconnu pour cette commande : impossible de la lier à une autre.");
      return;
    }
    const { data } = await supabase
      .from('orders')
      .select('id, order_number, created_at, total_amount, status')
      .eq('placed_by_profile_id', order.placed_by_profile_id)
      .eq('order_channel', 'b2b')
      .neq('id', order.id)
      .neq('status', 'cancelled')
      .order('created_at', { ascending: false });
    setLinkCandidates(((data || []) as { id: string; order_number: string; created_at: string; total_amount: number }[]));
  };

  const handleLinkInvoice = async () => {
    if (!order || !linkTarget) return;
    setLinkBusy(true);
    const { data, error } = await supabase.rpc('admin_link_order_invoices', { p_order_ids: [order.id, linkTarget] });
    setLinkBusy(false);
    if (error) {
      alert(error.message);
      return;
    }
    setLinkCandidates(null);
    setLinkTarget('');
    setRefundNotice(`Facture commune : ${(data as { primary_invoice_number?: string } | null)?.primary_invoice_number || ''} reprend désormais les articles des commandes liées.`);
    loadSharedInvoiceInfo();
  };

  const handleUnlinkInvoice = async () => {
    if (!order || !window.confirm('Retirer cette commande de la facture commune ? Elle retrouvera sa propre facture.')) return;
    setLinkBusy(true);
    const { error } = await supabase.rpc('admin_unlink_order_invoice', { p_order_id: order.id });
    setLinkBusy(false);
    if (error) {
      alert(error.message);
      return;
    }
    loadSharedInvoiceInfo();
  };

  const handleItemConfirmed = (result: { refund_status?: string; refund_method?: string | null; refund_error?: string }) => {
    setCancellingItem(null);
    if (result.refund_status === 'succeeded') {
      setRefundNotice(result.refund_error ? `Article annulé : ${result.refund_error}.` : `Article annulé et remboursement effectué avec succès (${refundMethodLabel(result.refund_method)}).`);
    } else if (result.refund_status === 'failed') {
      setRefundNotice(`Article annulé, mais le remboursement a échoué (${result.refund_error || 'erreur inconnue'}) — à traiter manuellement.`);
    } else {
      setRefundNotice(null);
    }
    onOrderUpdated();
  };

  // Commande d'enchère (AUC-) : jamais annulable par les chemins génériques
  // (0146) — on annule le LOT via cancel-auction-item (0156), comme depuis
  // Enchères B2B, ce qui annule aussi la commande et rembourse si payé.
  const isAuctionOrder = Boolean(order.order_number?.startsWith('AUC-'));
  const openAuctionCancel = async () => {
    setAuctionCancelError(null);
    const { data, error } = await supabase
      .from('auction_items')
      .select('id, title, images, current_price, product_id')
      .eq('order_id', order.id)
      .neq('status', 'cancelled')
      .maybeSingle();
    if (error || !data) {
      setAuctionCancelError(error?.message || 'Lot d’enchère introuvable pour cette commande');
      return;
    }
    setCancellingAuctionItem({
      ...(data as Pick<AdminAuctionItem, 'id' | 'title' | 'images' | 'current_price' | 'product_id'>),
      current_price: Number(data.current_price),
      winner_name: getRequesterDisplayName(order) || order.reseller?.company_name || null,
      winner_email: order.email,
      order_payment_status: isPaid ? 'paid' : 'pending',
      order_has_stripe_payment: hasStripePayment,
    } as AdminAuctionItem);
  };
  const handleAuctionCancel = async (
    reason: string,
    restockAction: AuctionRestockAction,
    refundMethod?: 'wallet' | 'stripe'
  ): Promise<CancelAuctionItemResult> => {
    if (!cancellingAuctionItem) return { success: false };
    const { data, error } = await invokeEdgeFunction<CancelAuctionItemResult>('cancel-auction-item', {
      item_id: cancellingAuctionItem.id,
      reason,
      restock_action: restockAction,
      refund_method: refundMethod,
    });
    if (error) return { success: false, error };
    setCancellingAuctionItem(null);
    handleOrderConfirmed({
      total_refund: (data?.wallet_refunded || 0) + (data?.stripe_refunded || 0),
      refund_status: data?.refund_status,
      refund_method: data?.refund_method,
      refund_error: data?.refund_error,
    });
    return { success: true, ...(data || {}) };
  };

  const toggleLateFeeWaived = async () => {
    const waive = !order.late_fee_waived;
    if (!confirm(waive ? 'Annuler la pénalité de retard de ce lot ? Le membre ne paiera que le prix du lot.' : 'Rétablir la pénalité de retard de ce lot ?')) return;
    const { error } = await supabase.rpc('admin_set_auction_late_fee_waived', { p_order_id: order.id, p_waived: waive });
    if (error) {
      setRefundNotice(`Impossible de modifier la pénalité : ${error.message}`);
      return;
    }
    setRefundNotice(waive ? 'Pénalité de retard annulée pour ce lot.' : 'Pénalité de retard rétablie.');
    onOrderUpdated();
  };

  const handleOrderConfirmed = (result: { total_refund?: number; refund_status?: string; refund_method?: string | null; refund_error?: string }) => {
    setCancellingOrder(false);
    if (result.refund_status === 'succeeded') {
      setRefundNotice(result.refund_error ? `Commande annulée : ${result.refund_error}.` : `Commande annulée et ${(result.total_refund || 0).toFixed(0)} € remboursés avec succès (${refundMethodLabel(result.refund_method)}).`);
    } else if (result.refund_status === 'failed') {
      setRefundNotice(`Commande annulée, mais le remboursement a échoué (${result.refund_error || 'erreur inconnue'}) — à traiter manuellement.`);
    } else {
      setRefundNotice('Commande annulée.');
    }
    onOrderUpdated();
  };

  return (
    <>
      <div className="fixed inset-0 z-50 overflow-y-auto">
        <div className="flex min-h-full items-center justify-center p-4">
          <div className="fixed inset-0 bg-black bg-opacity-25" onClick={onClose} />

          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between p-6 border-b border-gray-100">
              <div>
                <h3 className="text-lg font-semibold text-gray-900">#{order.order_number}</h3>
                <p className="text-sm text-gray-500 mt-1">
                  {new Date(order.created_at).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })}
                </p>
                {(() => {
                  const requesterName = getRequesterDisplayName(order);
                  return requesterName ? (
                    <p className="text-sm mt-1">
                      <span className="font-medium text-gray-900">{requesterName}</span>
                      {order.placed_by_is_primary && <span className="text-xs text-gray-400 ml-1.5">(Principal)</span>}
                      <span className="text-xs text-gray-400 ml-1.5">{order.reseller?.company_name || '—'}</span>
                    </p>
                  ) : order.reseller?.company_name ? (
                    <p className="text-sm text-gray-500 mt-1">{order.reseller.company_name}</p>
                  ) : null;
                })()}
              </div>
              <div className="flex items-center gap-3">
                {orderStatusBadge(order.computedStatus)}
                <button onClick={onClose} className="p-2 text-gray-400 hover:text-gray-600 rounded-lg transition-colors">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-6">
              {auctionCancelError && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                  <p className="text-sm text-red-700">{auctionCancelError}</p>
                </div>
              )}
              {refundNotice && (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 text-blue-600 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-blue-800">{refundNotice}</p>
                </div>
              )}
              {entrupyCredit > 0 && (
                <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-purple-900 flex items-center gap-1.5">
                    <BadgeCheck className="h-4 w-4 text-purple-600 flex-shrink-0" />
                    Certificat Entrupy annulé : {entrupyCredit.toFixed(2)} € remboursés en crédit portefeuille.
                  </p>
                  <button
                    onClick={handleEntrupyToCard}
                    disabled={convertingEntrupy}
                    className="px-3 py-1.5 text-xs font-medium text-purple-800 bg-white border border-purple-300 rounded-lg hover:bg-purple-100 disabled:opacity-50"
                  >
                    {convertingEntrupy ? 'Remboursement…' : 'Rembourser par carte à la place'}
                  </button>
                </div>
              )}

              {syncError && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                  <p className="text-sm text-red-700">{syncError}</p>
                </div>
              )}

              {(() => {
                const a = resolveDeliveryDisplay(order);
                return (
                  <div>
                    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                      {a.isPointRelais ? 'Livraison en point relais' : 'Livraison'}
                    </p>
                    <div className="bg-gray-50 rounded-lg p-4 flex items-start gap-2">
                      {a.isPointRelais ? (
                        <Package className="h-4 w-4 text-gray-400 flex-shrink-0 mt-0.5" />
                      ) : (
                        <MapPin className="h-4 w-4 text-gray-400 flex-shrink-0 mt-0.5" />
                      )}
                      <div className="text-sm text-gray-900">
                        {a.isPointRelais ? (
                          <>
                            <p className="font-medium">{a.pickupPointName || 'Point Relais'}</p>
                            {a.pickupPointAddress && <p>{a.pickupPointAddress}</p>}
                            <p>{a.postalCode} {a.city}</p>
                            {a.pickupPointNetwork && <p className="text-xs text-gray-500 mt-1">{a.pickupPointNetwork}</p>}
                          </>
                        ) : (
                          <>
                            <p>{a.street}</p>
                            <p>{a.postalCode} {a.city}</p>
                            <p>{a.country}</p>
                            {a.instructions && (
                              <p className="text-xs text-amber-700 mt-1 italic">Consignes : {a.instructions}</p>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Articles</p>
                  {/* Expédiée / livrée : retour du client — annulation + remboursement (portefeuille ou carte). */}
                  {hasActiveItems && !order.order_number?.startsWith('AUC-') && order.computedStatus !== 'cancelled' && (
                    <button
                      onClick={() => setCancellingOrder(true)}
                      className="flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-800 transition-colors"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      {['shipped', 'delivered'].includes(order.computedStatus) ? 'Retour : annuler et rembourser la commande' : 'Annuler toute la commande'}
                    </button>
                  )}
                  {isAuctionOrder && hasActiveItems && order.computedStatus !== 'cancelled' && (
                    <button
                      onClick={openAuctionCancel}
                      title="Annule le lot d'enchère (et cette commande), rembourse s'il a été payé"
                      className="flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-800 transition-colors"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      Annuler ce lot
                    </button>
                  )}
                </div>
                <div className="border border-gray-100 rounded-lg overflow-hidden">
                  <table className="w-full">
                    <thead>
                      <tr className="bg-gray-50 border-b border-gray-100">
                        <th className="text-left py-2.5 px-4 font-medium text-gray-500 text-xs">Produit</th>
                        <th className="text-right py-2.5 px-4 font-medium text-gray-500 text-xs">Total</th>
                        <th className="text-right py-2.5 px-4 font-medium text-gray-500 text-xs">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.order_items.map((item) => {
                        const isCancelled = item.status === 'cancelled';
                        const image = item.product_snapshot?.images?.[item.product_snapshot?.main_image_index ?? 0] || item.product_snapshot?.images?.[0];
                        return (
                          <tr key={item.id} className="border-b border-gray-50 last:border-b-0">
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-3">
                                <div
                                  onClick={item.product_id ? () => setViewingProductId(item.product_id) : undefined}
                                  title={item.product_id ? "Ouvrir la fiche de l'article" : undefined}
                                  className={`h-10 w-10 bg-gray-100 rounded-lg flex items-center justify-center overflow-hidden flex-shrink-0 ${isCancelled ? 'opacity-40' : ''} ${item.product_id ? 'cursor-pointer hover:ring-2 hover:ring-gray-300' : ''}`}
                                >
                                  {image ? (
                                    <img src={image} alt={item.product_snapshot?.name} className="h-full w-full object-cover" />
                                  ) : (
                                    <Package className="h-4 w-4 text-gray-300" />
                                  )}
                                </div>
                                <div>
                                  {item.product_id ? (
                                    <button
                                      type="button"
                                      onClick={() => setViewingProductId(item.product_id)}
                                      title="Ouvrir la fiche de l'article"
                                      className={`text-left text-sm font-medium hover:underline ${isCancelled ? 'text-gray-400 line-through' : 'text-gray-900'}`}
                                    >
                                      {item.product_snapshot?.name || 'Produit'}
                                    </button>
                                  ) : (
                                    <span className={`text-sm font-medium ${isCancelled ? 'text-gray-400 line-through' : 'text-gray-900'}`}>
                                      {item.product_snapshot?.name || 'Produit'}
                                    </span>
                                  )}
                                  {item.is_loyalty_gift && (
                                    <div className="mt-1">
                                      <Badge variant="warning">🎁 Cadeau Fidélité — 0 €</Badge>
                                    </div>
                                  )}
                                  {!isCancelled && item.insured && (
                                    <div className="mt-1">
                                      <Badge variant="info">Assuré · {Number(item.insurance_cost).toFixed(2)} €</Badge>
                                    </div>
                                  )}
                                  {!isCancelled && item.entrupy_requested && (
                                    <div className="mt-1 flex items-center gap-1.5">
                                      {item.entrupy_status === 'completed' && item.entrupy_cert_url ? (
                                        <a href={item.entrupy_cert_url} target="_blank" rel="noopener noreferrer" title="Ouvrir le certificat">
                                          <Badge variant="success">
                                            <BadgeCheck className="h-3 w-3 mr-1" /> Certificat Entrupy fait
                                          </Badge>
                                        </a>
                                      ) : (
                                        <Badge variant="danger">
                                          <BadgeCheck className="h-3 w-3 mr-1" /> Certificat Entrupy payé — à faire
                                        </Badge>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => handleCancelEntrupy(item.id)}
                                        disabled={cancellingEntrupyId === item.id}
                                        title="Annuler uniquement le certificat Entrupy (rembourse 19,99 € sur le portefeuille, garde l'article)"
                                        className="p-0.5 text-gray-400 hover:text-red-600 disabled:opacity-50"
                                      >
                                        <X className="h-3 w-3" />
                                      </button>
                                    </div>
                                  )}
                                  {!isCancelled && fulfillmentBadge(item.fulfillment_status) && (
                                    <div className="mt-1 flex items-center gap-2 flex-wrap">
                                      {fulfillmentBadge(item.fulfillment_status)}
                                      {!item.shipment_id && ['ordered', 'received', 'ready_to_ship'].includes(item.fulfillment_status) && (
                                        <button
                                          type="button"
                                          onClick={() => handleRequestDelivery(item.id)}
                                          disabled={requestingDeliveryId !== null}
                                          className="text-xs font-medium text-gray-700 underline hover:text-gray-900 disabled:opacity-50"
                                        >
                                          {requestingDeliveryId === item.id ? 'Un instant…' : 'Demander la livraison'}
                                        </button>
                                      )}
                                      {item.shipment_id && ['label_created', 'shipped'].includes(item.fulfillment_status) && (
                                        <button
                                          type="button"
                                          onClick={() => handleSyncSendcloud(item.shipment_id!)}
                                          disabled={syncingShipmentId === item.shipment_id}
                                          title="Interroge Sendcloud pour rafraîchir le statut réel de ce colis"
                                          className="p-0.5 text-gray-400 hover:text-gray-700 disabled:opacity-50"
                                        >
                                          <RefreshCw className={`h-3 w-3 ${syncingShipmentId === item.shipment_id ? 'animate-spin' : ''}`} />
                                        </button>
                                      )}
                                      {item.shipment_parcel?.tracking_number && (
                                        <span className="text-xs text-gray-500">
                                          Suivi : {item.shipment_parcel.tracking_number}
                                          {item.shipment_parcel.tracking_url && (
                                            <a
                                              href={item.shipment_parcel.tracking_url}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="ml-1 text-blue-600 underline"
                                            >
                                              suivre
                                            </a>
                                          )}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  {isCancelled && (
                                    <div className="mt-1 flex items-center gap-2 flex-wrap">
                                      <Badge variant="danger">Article annulé</Badge>
                                      {item.cancellation_reason && (
                                        <span className="text-xs text-gray-400">{item.cancellation_reason}</span>
                                      )}
                                      {item.refund_status === 'succeeded' && (
                                        <span className="text-xs text-green-600">Remboursé ({refundMethodLabel(item.refund_method)})</span>
                                      )}
                                      {item.refund_status === 'succeeded' && item.refund_method === 'wallet' && (
                                        <button
                                          type="button"
                                          onClick={() => handleConvertToCard(item.id)}
                                          disabled={convertingItemId !== null}
                                          className="text-xs font-medium text-gray-700 underline hover:text-gray-900 disabled:opacity-50"
                                        >
                                          {convertingItemId === item.id ? 'Remboursement…' : 'Rembourser par carte à la place'}
                                        </button>
                                      )}
                                      {creditNotes.filter((cn) => cn.order_item_id === item.id).map((cn) => (
                                        <button
                                          key={cn.id}
                                          type="button"
                                          onClick={() => downloadCreditNote(cn)}
                                          className="text-xs font-medium text-blue-600 underline hover:text-blue-800"
                                        >
                                          Avoir {cn.credit_note_number}
                                        </button>
                                      ))}
                                      {item.refund_status === 'succeeded' && item.refund_error && (
                                        <span className="text-xs text-gray-500">{item.refund_error}</span>
                                      )}
                                      {item.refund_status === 'succeeded' && (item.refund_method === 'stripe' || !!item.refund_error) && (
                                        <StripeRefundDetails orderItemId={item.id} />
                                      )}
                                      {item.refund_status === 'failed' && (
                                        <>
                                          <span className="text-xs text-red-600" title={item.refund_error || undefined}>Échec du remboursement</span>
                                          <button
                                            type="button"
                                            onClick={() => handleRetryRefund(item.id)}
                                            disabled={convertingItemId !== null}
                                            className="text-xs font-medium text-gray-700 underline hover:text-gray-900 disabled:opacity-50"
                                          >
                                            {convertingItemId === item.id ? 'Remboursement…' : 'Relancer le remboursement'}
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className={`py-3 px-4 text-right text-sm font-semibold ${isCancelled ? 'text-gray-400 line-through' : item.is_loyalty_gift ? 'text-amber-600' : 'text-gray-900'}`}>
                              {item.is_loyalty_gift ? 'Offert' : `${item.line_total.toFixed(0)} €`}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {!isCancelled && !order.order_number?.startsWith('AUC-') && (
                                <button
                                  onClick={() => setCancellingItem(item)}
                                  className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                  title={['shipped', 'delivered'].includes(item.fulfillment_status) ? 'Retour : annuler et rembourser cet article' : 'Annuler cet article'}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {pendingGiftQuantity > 0 && !['shipped', 'delivered', 'cancelled'].includes(order.computedStatus) && (
                        <tr className="bg-amber-50/60">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              <div className="h-10 w-10 bg-amber-100 rounded-lg flex items-center justify-center flex-shrink-0">
                                <Gift className="h-5 w-5 text-amber-600" />
                              </div>
                              <div>
                                <Badge variant="warning">🎁 Portefeuille offert (Rechargement ≥ 1 000 €)</Badge>
                                <p className="text-xs font-medium text-amber-700 mt-1">
                                  Ne pas oublier d'insérer le{pendingGiftQuantity > 1 ? 's' : ''} portefeuille{pendingGiftQuantity > 1 ? 's' : ''} offert{pendingGiftQuantity > 1 ? 's' : ''} dans le colis !
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right text-sm font-semibold text-amber-700">
                            x{pendingGiftQuantity} · 0,00 € (OFFERT)
                          </td>
                          <td className="py-3 px-4 text-right">
                            {pendingGifts.map((g) => (
                              <button
                                key={g.id}
                                type="button"
                                onClick={() => handleDeferGift(g.id)}
                                disabled={deferringGiftId === g.id}
                                title="Retard d'acheminement : détache ce portefeuille de cette commande, il attendra la prochaine"
                                className="block ml-auto text-xs font-medium text-amber-700 hover:text-amber-900 underline disabled:opacity-50"
                              >
                                {deferringGiftId === g.id ? 'Report...' : 'Renvoyer à la prochaine livraison'}
                              </button>
                            ))}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="mb-4 rounded-lg border border-gray-200 p-3 text-sm">
                {sharedInvoice ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-gray-700">
                      Facture commune <strong>{sharedInvoice.number}</strong> avec : {sharedInvoice.orders.filter((n) => n !== order.order_number).join(', ')}
                    </p>
                    <button type="button" onClick={handleUnlinkInvoice} disabled={linkBusy} className="text-xs text-gray-500 underline hover:text-red-600 disabled:opacity-50">
                      Délier
                    </button>
                  </div>
                ) : linkCandidates ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-gray-700">Facture commune avec</span>
                    <select
                      value={linkTarget}
                      onChange={(e) => setLinkTarget(e.target.value)}
                      className="rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm focus:outline-none"
                    >
                      <option value="">Choisir une commande du même acheteur…</option>
                      {linkCandidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.order_number} — {new Date(c.created_at).toLocaleDateString('fr-FR')} — {Number(c.total_amount).toFixed(2)} €
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={handleLinkInvoice}
                      disabled={!linkTarget || linkBusy}
                      className="rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                    >
                      {linkBusy ? 'Un instant…' : 'Lier'}
                    </button>
                    <button type="button" onClick={() => setLinkCandidates(null)} className="text-xs text-gray-500 hover:text-gray-800">
                      Annuler
                    </button>
                    {linkCandidates.length === 0 && <span className="text-xs text-gray-400">Aucune autre commande de cet acheteur.</span>}
                  </div>
                ) : (
                  <button type="button" onClick={openLinkCandidates} className="text-xs font-medium text-gray-700 underline hover:text-gray-900">
                    Facture commune avec une autre commande (même colis)
                  </button>
                )}
              </div>

              <div className="flex justify-end">
                <div className="w-full sm:w-64 space-y-2">
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500">Sous-total</span>
                    <span className="text-gray-900">{order.subtotal.toFixed(0)} €</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500">Livraison</span>
                    <span className="text-gray-900">{order.shipping_cost.toFixed(0)} €</span>
                  </div>
                  {Number(order.insurance_cost) > 0 && (
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-500">Assurance</span>
                      <span className="text-gray-900">{Number(order.insurance_cost).toFixed(2)} €</span>
                    </div>
                  )}
                  {Number(order.entrupy_cost) > 0 && (
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-500">Certificat Entrupy</span>
                      <span className="text-gray-900">{Number(order.entrupy_cost).toFixed(2)} €</span>
                    </div>
                  )}
                  {Number(order.discount_amount) + Number(order.promo_discount_amount) > 0 && (
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-500">Remise</span>
                      <span className="text-gray-900">-{(Number(order.discount_amount) + Number(order.promo_discount_amount)).toFixed(2)} €</span>
                    </div>
                  )}
                  {isAuctionOrder && (Number(order.late_fee_amount) > 0 || order.late_fee_waived) && (
                    <div className="flex justify-between gap-2 text-sm">
                      <span className="text-red-600">
                        Pénalité de retard{Number(order.late_fee_amount) > 0 ? ` (${order.late_fee_days} j × 5 %)` : ''}
                        {order.late_fee_waived && <span className="ml-1 text-xs text-gray-500">— annulée</span>}
                      </span>
                      <span className="text-red-600">{Number(order.late_fee_amount).toFixed(2)} €</span>
                    </div>
                  )}
                  {isAuctionOrder && order.payment_status !== 'paid' && (
                    <button
                      type="button"
                      onClick={toggleLateFeeWaived}
                      className="text-xs text-gray-500 underline hover:text-gray-800"
                      title="La pénalité de retard (5 % du prix du lot par jour au-delà de 24 h) est calculée au moment du paiement"
                    >
                      {order.late_fee_waived ? 'Rétablir la pénalité de retard' : 'Annuler la pénalité de retard pour ce lot'}
                    </button>
                  )}
                  <div className="flex justify-between text-base font-semibold border-t border-gray-100 pt-2">
                    <span className="text-gray-900">Total net</span>
                    <span className="text-gray-900">{order.total_amount.toFixed(0)} €</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {cancellingItem && (
        <CancelItemPanel
          item={cancellingItem}
          isPaid={isPaid}
          hasStripePayment={hasStripePayment}
          onCancel={() => setCancellingItem(null)}
          onConfirmed={handleItemConfirmed}
        />
      )}

      {cancellingAuctionItem && (
        <CancelAuctionItemModal
          item={cancellingAuctionItem}
          onClose={() => setCancellingAuctionItem(null)}
          onConfirm={handleAuctionCancel}
        />
      )}

      {cancellingOrder && (
        <CancelOrderPanel
          order={order}
          isPaid={isPaid}
          hasStripePayment={hasStripePayment}
          onCancel={() => setCancellingOrder(false)}
          onConfirmed={handleOrderConfirmed}
        />
      )}

      {viewingProductId && (
        <div className="fixed inset-0 z-[80] bg-white overflow-y-auto">
          <ProductDetail productId={viewingProductId} onBack={() => setViewingProductId(null)} />
        </div>
      )}
    </>
  );
};
