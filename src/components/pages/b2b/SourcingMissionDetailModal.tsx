import React, { useEffect, useState } from 'react';
import { X, AlertCircle, Plus, Package, CheckCircle2, Pencil, Trash2, Eye, EyeOff, Link2, Undo2, Send, FileText, Truck, Crop, Shuffle } from 'lucide-react';
import { Badge } from '../../ui/Badge';
import { Toast } from '../../ui/Toast';
import { SourcingMission, SourcingMissionInput } from '../../../hooks/useSourcingMissions';
import { useSourcingItems, SourcingItem } from '../../../hooks/useSourcingItems';
import { useInvoices, useOrderInvoiceBadges, useAdvanceInvoices, resendAdvanceInvoiceEmail } from '../../../hooks/useInvoices';
import { AddSourcingItemModal } from './AddSourcingItemModal';
import { CreateSourcingMissionModal } from './CreateSourcingMissionModal';
import { LinkSourcingProductModal } from './LinkSourcingProductModal';
import { ProductDetail } from '../ProductDetail';
import { FULFILLMENT_LABELS, ProductFulfillmentStatus } from '../../../hooks/useProductFulfillment';
import { supabase } from '../../../lib/supabase';
import { invokeEdgeFunction } from '../../../utils/invokeEdgeFunction';
import { useHideFigures } from '../../../hooks/useHideFigures';
import { sourcingMarginPercent } from '../../../utils/sourcingPricing';
import { cropSourcingItemsPhotos, isAlreadyCropped } from '../../../utils/cropAucnetPhoto';

interface SourcingMissionDetailModalProps {
  mission: SourcingMission | null;
  onClose: () => void;
  onStatusChange: (status: 'active' | 'completed' | 'cancelled') => Promise<{ success: boolean; error?: string }>;
  onUpdateMission: (input: SourcingMissionInput) => Promise<{ success: boolean; error?: string }>;
  onPublishChange: (published: boolean) => Promise<{ success: boolean; error?: string }>;
  /** Bascule l'affichage du prix unitaire calculé par pièce côté revendeur (voir 0151). */
  onShowUnitPricesChange: (show: boolean) => Promise<{ success: boolean; error?: string }>;
  /** Annule la validation revendeur (RPC transactionnelle, voir 0098) : commande annulée, produits repassés en brouillon, mission réactivée. */
  onCancelValidation: () => Promise<{ success: boolean; error?: string }>;
  /** Supprime définitivement la mission (RPC transactionnelle, voir 0100).
   * En cas de succès, le parent doit vider `mission` (ce qui démonte cette
   * modale) et afficher son propre toast de confirmation. */
  onDelete: () => Promise<{ success: boolean; error?: string }>;
  /** Rafraîchit la liste des missions (montants consommés) après ajout d'une pièce. */
  onItemsChanged: () => void;
}

const itemStatusBadge = (status: SourcingItem['status']) => {
  switch (status) {
    case 'validated':
      return <Badge variant="info">Validée</Badge>;
    case 'shipped':
      return <Badge variant="success">Expédiée</Badge>;
    case 'cancelled':
      return <Badge variant="danger">Annulée</Badge>;
    default:
      return <Badge variant="warning">Sourcée</Badge>;
  }
};

/** Détail d'une mission de sourcing : cartouche avance/budget/marge, pièces
 * affectées à l'enveloppe d'achat, ajout d'une pièce, édition et clôture —
 * voir SourcingMissionsTab.tsx et 0091_b2b_sourcing_mission_budget_split.sql. */
export const SourcingMissionDetailModal: React.FC<SourcingMissionDetailModalProps> = ({ mission, onClose, onStatusChange, onUpdateMission, onPublishChange, onShowUnitPricesChange, onCancelValidation, onDelete, onItemsChanged }) => {
  const { show: showFigure } = useHideFigures();
  const { items, loading, error, refresh: refreshItems, addItem, addItems, setItemStatus, removeItem, linkProduct, setCustomPrice, shuffleItems } = useSourcingItems(mission?.id || null);
  // Lignes de la commande de la mission (validation du membre ou génération
  // à la clôture) : étape de réception / livraison et case « dans le
  // carton » (0202) de chaque pièce, demande de livraison (0205).
  const [orderLines, setOrderLines] = useState<Record<string, { id: string; fulfillment: ProductFulfillmentStatus; packed: boolean; shipmentId: string | null }>>({});
  const [linesVersion, setLinesVersion] = useState(0);
  const [creatingDelivery, setCreatingDelivery] = useState(false);
  useEffect(() => {
    const orderId = mission?.order_id;
    if (!orderId) {
      setOrderLines({});
      return;
    }
    let cancelled = false;
    (async () => {
      const primary = await supabase
        .from('order_items')
        .select('id, product_id, fulfillment_status, shipment_id, packed_at')
        .eq('order_id', orderId)
        .eq('status', 'active');
      let data: unknown[] | null = primary.data;
      let linesError = primary.error;
      // Avant la migration 0202 (packed_at absente) : sans la case carton.
      if (linesError) {
        const fallback = await supabase
          .from('order_items')
          .select('id, product_id, fulfillment_status, shipment_id')
          .eq('order_id', orderId)
          .eq('status', 'active');
        data = fallback.data;
        linesError = fallback.error;
      }
      if (cancelled || linesError) return;
      const next: typeof orderLines = {};
      for (const row of (data || []) as { id: string; product_id: string | null; fulfillment_status: ProductFulfillmentStatus; shipment_id: string | null; packed_at?: string | null }[]) {
        if (row.product_id) next[row.product_id] = { id: row.id, fulfillment: row.fulfillment_status, packed: Boolean(row.packed_at), shipmentId: row.shipment_id };
      }
      setOrderLines(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [mission?.order_id, linesVersion]);

  const togglePacked = async (productId: string) => {
    const line = orderLines[productId];
    if (!line) return;
    const next = !line.packed;
    setOrderLines((prev) => ({ ...prev, [productId]: { ...line, packed: next } }));
    const { error: rpcError } = await supabase.rpc('admin_set_items_packed', { p_item_ids: [line.id], p_packed: next });
    if (rpcError) {
      setOrderLines((prev) => ({ ...prev, [productId]: { ...line, packed: !next } }));
      setStatusError(`Impossible d'enregistrer « dans le carton » : ${rpcError.message}`);
    }
  };

  const linesList = Object.values(orderLines);
  const packedCount = linesList.filter((l) => l.packed).length;
  const awaitingDeliveryRequest = linesList.filter((l) => !l.shipmentId && ['ordered', 'received', 'ready_to_ship'].includes(l.fulfillment)).length;

  const handleCreateDeliveryRequest = async () => {
    if (!mission) return;
    if (!confirm(`Créer la demande de livraison du membre pour ${awaitingDeliveryRequest} pièce(s), à l'adresse de son profil (port 0 €) ?`)) return;
    setCreatingDelivery(true);
    const { error: rpcError } = await supabase.rpc('admin_create_sourcing_delivery_request', { p_mission_id: mission.id });
    setCreatingDelivery(false);
    if (rpcError) {
      setStatusError(rpcError.message);
      return;
    }
    setLinesVersion((v) => v + 1);
    setSuccessToast('Demande de livraison créée — à retrouver dans Commandes → Demandes de livraison.');
  };
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [savingPriceId, setSavingPriceId] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [linkingItemId, setLinkingItemId] = useState<string | null>(null);
  const [viewingProductId, setViewingProductId] = useState<string | null>(null);
  const [statusError, setStatusError] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [publishError, setPublishError] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [unitPricesError, setUnitPricesError] = useState('');
  const [togglingUnitPrices, setTogglingUnitPrices] = useState(false);
  const [cancellingValidation, setCancellingValidation] = useState(false);
  const [showCancelValidationConfirm, setShowCancelValidationConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [successToast, setSuccessToast] = useState('');
  const [cropProgress, setCropProgress] = useState<string | null>(null);
  const [shuffling, setShuffling] = useState(false);
  const { emitQontoInvoice, downloadingOrderId } = useInvoices();
  const { badges: invoiceBadges, refresh: refreshInvoiceBadges } = useOrderInvoiceBadges(mission?.order_id ? [mission.order_id] : []);
  // Factures d'avance (0220) : plusieurs par mission, jusqu'au budget total.
  const {
    invoices: advanceInvoices,
    emitting: emittingAdvance,
    emit: emitAdvance,
    download: downloadAdvanceInvoice,
    refresh: refreshAdvanceInvoices,
  } = useAdvanceInvoices(mission?.id ?? null);
  // Facture d'avance émise et pas encore payée : à l'ouverture de la fiche,
  // on interroge Qonto (qonto-sync) pour afficher « Payée » sans attendre la
  // synchro automatique (6 h / 18 h).
  const [checkingQonto, setCheckingQonto] = useState(false);
  const hasUnpaidEmitted = advanceInvoices.some((i) => i.qontoEmitted && i.transmissionStatus !== 'paid' && i.transmissionStatus !== 'cancelled');
  const [qontoCheckedFor, setQontoCheckedFor] = useState<string | null>(null);
  const checkQontoPayments = async () => {
    setCheckingQonto(true);
    try {
      await invokeEdgeFunction('qonto-sync', {});
      await refreshAdvanceInvoices();
      onItemsChanged();
    } catch (e) {
      console.error('qonto-sync', e);
    } finally {
      setCheckingQonto(false);
    }
  };
  useEffect(() => {
    if (!mission?.id || !hasUnpaidEmitted || qontoCheckedFor === mission.id) return;
    setQontoCheckedFor(mission.id);
    checkQontoPayments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mission?.id, hasUnpaidEmitted]);
  const advanceInvoice = advanceInvoices[0] ?? null;
  const [advanceAmountInput, setAdvanceAmountInput] = useState('');
  const [showAdvanceForm, setShowAdvanceForm] = useState(false);
  // Allonge de budget (0285) : avance et enveloppe d'achat augmentées dans la
  // même proportion (même % de marge), puis facture d'avance de l'allonge.
  const [showExtensionForm, setShowExtensionForm] = useState(false);
  const [extensionInput, setExtensionInput] = useState('');
  const [extending, setExtending] = useState(false);
  // Mission ouverte sans avance (0321) : enveloppe d'achat de l'allonge saisie à la main.
  const [extensionCostInput, setExtensionCostInput] = useState('');
  const handleExtendBudget = async () => {
    if (!mission) return;
    const value = Math.round(Number(extensionInput.replace(',', '.')) * 100) / 100;
    if (!value || value <= 0) return alert("Indique le montant de l'allonge");
    const noAdvance = mission.advance_amount <= 0;
    const manualCost = Math.round(Number(extensionCostInput.replace(',', '.')) * 100) / 100;
    if (noAdvance && (extensionCostInput.trim() === '' || !Number.isFinite(manualCost) || manualCost < 0 || manualCost > value)) {
      return alert("Indique l'enveloppe d'achat de l'allonge (entre 0 et le montant de l'allonge)");
    }
    const costAdded = noAdvance ? manualCost : (value * mission.allocated_cost_budget) / mission.advance_amount;
    if (!confirm(`Allonger le budget de ${value.toFixed(2)} € ? Budget ${mission.advance_amount.toFixed(2)} € → ${(mission.advance_amount + value).toFixed(2)} €, enveloppe d'achat +${costAdded.toFixed(2)} €${noAdvance ? '' : ' (même % de marge)'}. Tu pourras ensuite émettre la facture d'avance de l'allonge.`)) return;
    setExtending(true);
    const { error } = await supabase.rpc('extend_sourcing_mission_budget', {
      p_mission_id: mission.id,
      p_amount: value,
      ...(noAdvance ? { p_cost_added: manualCost } : {}),
    });
    setExtending(false);
    if (error) return alert(error.message);
    setShowExtensionForm(false);
    setExtensionInput('');
    setExtensionCostInput('');
    onItemsChanged();
    // Prépare la facture d'avance de l'allonge (émise seulement au clic sur
    // « Émettre et envoyer »).
    setAdvanceAmountInput(value.toFixed(2));
    setShowAdvanceForm(true);
    setSuccessToast(`Budget allongé de ${value.toFixed(2)} €. Vérifie le montant puis émets la facture d'avance de l'allonge.`);
  };

  const handleEmitAdvance = async (opts: { amount?: number; invoiceId?: string } = {}) => {
    const label = opts.amount !== undefined ? `de ${opts.amount.toFixed(2)} € ` : '';
    if (!confirm(`Émettre la facture d'avance ${label}sur Qonto ? Une facture finalisée ne peut plus être modifiée.`)) return;
    const result = await emitAdvance(opts);
    if (!result.success) {
      alert(result.error);
      return;
    }
    setShowAdvanceForm(false);
    setAdvanceAmountInput('');
    if (result.email_error) {
      alert(`Facture émise, mais l'email au membre n'est pas parti : ${result.email_error}`);
      return;
    }
    setSuccessToast(`Facture d'avance émise sur Qonto${result.qonto_invoice_number ? ` (n° ${result.qonto_invoice_number})` : ''} et envoyée au membre par email.`);
  };

  const [resendingEmail, setResendingEmail] = useState<string | null>(null);
  const handleResendAdvanceEmail = async (invoiceId: string) => {
    if (!mission) return;
    setResendingEmail(invoiceId);
    const result = await resendAdvanceInvoiceEmail(mission.id, invoiceId);
    setResendingEmail(null);
    if (!result.success) {
      alert(result.error);
      return;
    }
    setSuccessToast("Email de la facture d'avance renvoyé au membre.");
  };

  useEffect(() => {
    setStatusError('');
    setShowAdvanceForm(false);
    setAdvanceAmountInput('');
    setShowExtensionForm(false);
    setExtensionInput('');
  }, [mission?.id]);

  // Envoi partiel (0310) — états déclarés avant le retour anticipé.
  const [shipMode, setShipMode] = useState(false);
  const [shipSelection, setShipSelection] = useState<Set<string>>(new Set());
  const [shipping, setShipping] = useState(false);
  // Facture des pièces choisies (0325) — mission ouverte sans avance.
  const [invoiceMode, setInvoiceMode] = useState(false);
  const [invoiceSelection, setInvoiceSelection] = useState<Set<string>>(new Set());
  const [invoicingItems, setInvoicingItems] = useState(false);

  if (!mission) return null;

  const invoiceBadge = mission.order_id ? invoiceBadges[mission.order_id] : undefined;
  // Réservé aux clients pro (Société/EI) — jamais un particulier. Si aucune
  // facture n'a encore été générée pour cette commande (invoiceBadge absent),
  // on se fie directement au statut légal du demandeur plutôt que d'attendre
  // qu'un admin l'ait déjà téléchargée une première fois ailleurs.
  // Une mission avec facture d'avance (0196) n'a jamais de seconde facture :
  // la commande de validation réutilise la facture d'avance.
  const canEmitQonto =
    !advanceInvoice && !mission.order_generated_by_admin && Boolean(mission.order_id) && (invoiceBadge ? invoiceBadge.invoiceType === 'b2b_facturx' : mission.requester?.legal_status && mission.requester.legal_status !== 'individual');

  const handleEmitQonto = async () => {
    if (!mission.order_id) return;
    const result = await emitQontoInvoice(mission.order_id);
    if (!result.success) {
      alert(result.error);
      return;
    }
    await refreshInvoiceBadges();
    alert(
      result.already_emitted
        ? 'Cette commande avait déjà une facture Qonto émise.'
        : `Facture émise avec succès sur Qonto (n° ${result.qonto_invoice_number || result.qonto_invoice_id}).`
    );
  };

  // Calculé directement à partir des pièces déjà chargées ici plutôt que
  // via mission.consumed_cost_amount (b2b_sourcing_mission_totals) : évite
  // tout décalage d'affichage le temps que la liste des missions se
  // rafraîchisse après un ajout — cas réel qui affichait 0,00 € juste après
  // avoir ajouté 10 pièces. Les pièces annulées n'ont jamais été réellement
  // achetées, donc exclues comme partout ailleurs dans ce module.
  const activeItems = items.filter((i) => i.status !== 'cancelled');
  const totalSpent = activeItems.reduce((sum, item) => sum + (Number(item.cost_price) || 0), 0);
  // Une mission 'completed' est close : plus rien à engager sur son
  // enveloppe (Reste affiché à 0), et la marge doit refléter la dépense
  // RÉELLE plutôt que l'enveloppe allouée au départ — voir
  // getSourcingMissionMetrics (même règle que les vues d'ensemble).
  const isCompleted = mission.status === 'completed';

  // Envoi partiel (0310) : pièces déjà reçues envoyées avant la clôture,
  // port payé, vers le point relais favori du membre.
  const shipBlockReason = (item: SourcingItem): string | null => {
    if (item.status === 'cancelled') return 'Pièce annulée';
    if (!item.product_id) return 'Pas de fiche produit';
    if (orderLines[item.product_id]) return 'Déjà envoyée';
    if (!item.product?.received_at) return 'Pas encore reçue';
    return null;
  };
  // Facture de pièces (0325) : réservée aux missions ouvertes sans avance
  // (avance de départ = budget - allonges = 0) ; ailleurs l'avance couvre les pièces.
  const initialAdvance = mission.advance_amount - (Array.isArray(mission.budget_extensions) ? mission.budget_extensions.reduce((sum, ext) => sum + Number(ext.amount || 0), 0) : 0);
  const canInvoiceItems = mission.status === 'active' && initialAdvance <= 0.005;
  const invoiceById = new Map(advanceInvoices.map((inv) => [inv.id, inv]));
  const itemInvoice = (item: SourcingItem) => {
    const inv = item.invoice_id ? invoiceById.get(item.invoice_id) : undefined;
    return inv && inv.transmissionStatus !== 'cancelled' ? inv : null;
  };
  const invoiceBlockReason = (item: SourcingItem): string | null => {
    if (item.status === 'cancelled') return 'Pièce annulée';
    const inv = itemInvoice(item);
    if (inv) return `Déjà facturée (${inv.qontoInvoiceNumber || inv.invoiceNumber})`;
    if (effectivePrice(item) == null) return 'Pas de prix revendeur';
    return null;
  };
  const toggleInvoiceItem = (id: string) =>
    setInvoiceSelection((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const handleInvoiceItems = async () => {
    const ids = [...invoiceSelection];
    if (ids.length === 0) return;
    if (!window.confirm(`Facturer ${ids.length} pièce${ids.length > 1 ? 's' : ''} pour ${invoiceSelectionTotal.toFixed(2)} € TTC ? La facture (une ligne par pièce) est émise sur Qonto et envoyée au membre par email. Elle passera « Payée » dès que son virement sera rapproché sur Qonto. Une facture finalisée ne peut plus être modifiée.`)) return;
    setInvoicingItems(true);
    const { data, error: rpcError } = await supabase.rpc('generate_items_invoice_for_mission', { p_mission_id: mission.id, p_item_ids: ids });
    if (rpcError) {
      setInvoicingItems(false);
      alert(rpcError.message);
      return;
    }
    const created = data as { invoice_id: string; invoice_number: string; amount: number; budget_extension: number };
    const result = await emitAdvance({ invoiceId: created.invoice_id });
    setInvoicingItems(false);
    setInvoiceMode(false);
    setInvoiceSelection(new Set());
    await refreshItems();
    onItemsChanged();
    if (!result.success) {
      alert(`Facture ${created.invoice_number} créée, mais son émission sur Qonto a échoué : ${result.error}\nTu peux la réémettre depuis « Factures » (bouton « Émettre sur Qonto »).`);
      return;
    }
    if (result.email_error) {
      alert(`Facture émise sur Qonto, mais l'email au membre n'est pas parti : ${result.email_error}`);
      return;
    }
    setSuccessToast(`Facture de ${ids.length} pièce${ids.length > 1 ? 's' : ''} émise sur Qonto${result.qonto_invoice_number ? ` (n° ${result.qonto_invoice_number})` : ''} et envoyée au membre par email.`);
  };
  const toggleShipItem = (id: string) =>
    setShipSelection((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const handleShipPartial = async () => {
    const ids = [...shipSelection];
    if (ids.length === 0) return;
    if (!window.confirm(`Envoyer ${ids.length} pièce${ids.length > 1 ? 's' : ''} au membre maintenant ? Une demande de livraison (port déjà payé) est créée vers son point relais favori ; la mission reste ouverte pour la suite.`)) return;
    setShipping(true);
    const { data, error: rpcError } = await supabase.rpc('admin_sourcing_ship_partial', { p_mission_id: mission.id, p_item_ids: ids });
    setShipping(false);
    if (rpcError) {
      alert(rpcError.message);
      return;
    }
    setShipMode(false);
    setShipSelection(new Set());
    setLinesVersion((v) => v + 1);
    await refreshItems();
    onItemsChanged();
    const n = (data as { items?: number } | null)?.items ?? ids.length;
    setSuccessToast(`${n} pièce${n > 1 ? 's' : ''} envoyée${n > 1 ? 's' : ''} : demande de livraison créée (Commandes → Demandes de livraison, « En attente »).`);
  };
  // Barème par défaut (avance/enveloppe), inchangé : sert de base au calcul
  // automatique par pièce (computeUnitPrice) — exactement la formule déjà
  // exposée au revendeur (0151/0152), jamais un second taux saisi
  // séparément.
  const defaultMarginPercent: number | null = sourcingMarginPercent(mission.advance_amount, mission.allocated_cost_budget);
  const computeUnitPrice = (costPrice: number | null): number | null =>
    costPrice != null && defaultMarginPercent != null ? Math.floor(costPrice * (1 + defaultMarginPercent / 100)) : null;
  // Prix effectif d'une pièce : celui imposé manuellement (0152) sinon le
  // calcul automatique — c'est CE prix qui alimente le total facturé et la
  // marge affichés en haut, pas l'avance figée à la création de la mission.
  // Prix automatique : celui figé à l'ajout de la pièce (0322), sinon le calcul
  // au barème actuel (pièce antérieure à la migration).
  const autoPrice = (item: SourcingItem): number | null => item.locked_unit_price ?? computeUnitPrice(item.cost_price);
  const effectivePrice = (item: SourcingItem): number | null => item.custom_reseller_price ?? autoPrice(item);
  // Après effectivePrice (const) : calculé pendant le rendu, sinon erreur « before initialization ».
  const invoiceSelectionTotal = items
    .filter((i) => invoiceSelection.has(i.id))
    .reduce((sum, i) => sum + (effectivePrice(i) ?? 0), 0);
  const pricedItems = activeItems.filter((item) => effectivePrice(item) != null);
  const totalBilled = pricedItems.reduce((sum, item) => sum + (effectivePrice(item) as number), 0);
  // Tant qu'aucune pièce n'a de prix connu (mission toute neuve), retombe
  // sur l'avance/enveloppe d'origine plutôt que d'afficher une marge à 0
  // trompeuse.
  const hasPricedItems = pricedItems.length > 0;
  const marginReal = hasPricedItems
    ? totalBilled - totalSpent
    : isCompleted ? mission.advance_amount - totalSpent : mission.advance_amount - mission.allocated_cost_budget;
  const marginLabel = hasPricedItems
    ? 'Marge sur pièces sourcées'
    : isCompleted ? 'Marge réelle' : 'Marge prévisionnelle';
  const marginBasis = hasPricedItems ? totalBilled : mission.advance_amount;
  const marginPercent = marginBasis > 0 ? (marginReal / marginBasis) * 100 : null;
  // Reste à dépenser = part de l'avance client pas encore facturée en pièces
  // (la commande générée à la validation facture au réel, 0153 : cet écart
  // n'est jamais régularisé automatiquement — à sourcer, rembourser ou
  // créditer ; négatif = dépassement à réclamer au client). Sans pièce
  // chiffrée, retombe sur l'enveloppe d'achat restante.
  const remainingAfter = hasPricedItems
    ? mission.advance_amount - totalBilled
    : isCompleted ? 0 : mission.allocated_cost_budget - totalSpent;
  const consumedRatio = hasPricedItems
    ? (mission.advance_amount > 0 ? Math.min(totalBilled / mission.advance_amount, 1) : 0)
    : (mission.allocated_cost_budget > 0 ? Math.min(totalSpent / mission.allocated_cost_budget, 1) : 0);
  const overBudget = remainingAfter < 0;
  // Enveloppe d'achat effective (même règle que getSourcingMissionMetrics) :
  // l'avance moins la marge réellement prise sur les pièces.
  const effectiveEnvelope = hasPricedItems ? mission.advance_amount - marginReal : mission.allocated_cost_budget;
  // La marge "forfait" n'est vraie que si l'avance est conservée en entier.
  const flatMargin = mission.advance_amount - totalSpent;
  const flatMarginPercent = mission.advance_amount > 0 ? (flatMargin / mission.advance_amount) * 100 : null;

  const handleSavePrice = async (item: SourcingItem, rawValue: string) => {
    const trimmed = rawValue.trim();
    const parsed = trimmed === '' ? null : Number(trimmed.replace(',', '.'));
    if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) return;
    // Repasser au calcul automatique (vide le champ) quand la valeur saisie
    // égale exactement le prix calculé — évite de figer inutilement un prix
    // qui aurait de toute façon été le même.
    const computed = autoPrice(item);
    const nextValue = parsed !== null && parsed === computed ? null : parsed;
    if (nextValue === (item.custom_reseller_price ?? null)) return;
    setSavingPriceId(item.id);
    await setCustomPrice(item.id, nextValue);
    setSavingPriceId(null);
    setPriceDrafts((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    onItemsChanged();
  };

  // Mission clôturée (0235) : les pièces ajoutées entrent dans la commande de
  // suivi et la demande de livraison, l'avance est répartie à nouveau.
  const syncClosedAdditions = async (): Promise<{ success: boolean; error?: string }> => {
    const { data, error: rpcError } = await supabase.rpc('admin_sourcing_closed_add_items', { p_mission_id: mission!.id });
    await refreshItems();
    if (rpcError) return { success: false, error: rpcError.message };
    const r = data as { without_product: number; delivery_errors: string[] } | null;
    const warnings = [
      r?.without_product ? `${r.without_product} pièce(s) sans fiche produit : liez-les puis rouvrez la mission pour les ajouter à la commande.` : null,
      r?.delivery_errors?.length ? `Demande de livraison non créée : ${r.delivery_errors.join(' ; ')}` : null,
    ].filter(Boolean);
    if (warnings.length) alert(warnings.join('\n'));
    return { success: true };
  };

  const handleAddItem = async (input: Parameters<typeof addItem>[0]) => {
    let result = await addItem(input);
    if (result.success && isCompleted) result = await syncClosedAdditions();
    if (result.success) onItemsChanged();
    return result;
  };

  const handleAddItems = async (inputs: Parameters<typeof addItems>[0]) => {
    let result = await addItems(inputs);
    if (result.success && isCompleted) result = await syncClosedAdditions();
    if (result.success) onItemsChanged();
    return result;
  };

  const handleRemoveItem = async (item: { id: string; title: string }) => {
    if (!isCompleted) {
      await removeItem(item.id);
      onItemsChanged();
      return;
    }
    if (!window.confirm(`Retirer « ${item.title} » de la mission clôturée ? La pièce sort de la commande et de la demande de livraison, sa fiche repasse en brouillon B2B et l'avance est répartie sur les autres pièces.`)) return;
    const { error: rpcError } = await supabase.rpc('admin_sourcing_closed_remove_item', { p_item_id: item.id });
    if (rpcError) {
      alert(rpcError.message);
      return;
    }
    await refreshItems();
    onItemsChanged();
  };

  const handleTogglePublish = async () => {
    const nextPublished = !mission.is_published_to_reseller;
    if (nextPublished && !window.confirm('Rendre cette mission visible au revendeur dans son portail "Sourcing sur mesure" ? Seuls le titre, l\'avance et les pièces (hors coûts) lui seront montrés.')) {
      return;
    }
    setPublishing(true);
    setPublishError('');
    const result = await onPublishChange(nextPublished);
    setPublishing(false);
    if (!result.success) setPublishError(result.error || 'Erreur lors de la mise à jour de la visibilité');
  };

  const handleToggleShowUnitPrices = async () => {
    setTogglingUnitPrices(true);
    setUnitPricesError('');
    const result = await onShowUnitPricesChange(!mission.show_unit_prices);
    setTogglingUnitPrices(false);
    if (!result.success) setUnitPricesError(result.error || "Erreur lors de la mise à jour de l'affichage des prix");
  };

  const handleCloseMission = async () => {
    if (!confirm(
      mission?.status === 'completed'
        ? `Générer la commande ${mission.reference} ? Total = l'avance (${mission.advance_amount.toFixed(2)} €), répartie sur les pièces au prorata de leur coût. Les pièces passeront en réception.`
        : `Clôturer la mission ? La commande ${mission?.reference ?? ''} sera créée (total = l'avance), les pièces passeront en réception.`
    )) return;
    setUpdatingStatus(true);
    setStatusError('');
    const result = await onStatusChange('completed');
    setUpdatingStatus(false);
    if (!result.success) setStatusError(result.error || 'Erreur lors de la clôture');
  };

  const handleConfirmCancelValidation = async () => {
    setCancellingValidation(true);
    setStatusError('');
    const result = await onCancelValidation();
    setCancellingValidation(false);
    setShowCancelValidationConfirm(false);
    if (!result.success) {
      setStatusError(result.error || "Erreur lors de l'annulation de la validation");
      return;
    }
    onItemsChanged();
    setSuccessToast('Validation annulée : les pièces sont repassées en brouillon.');
  };

  const handleConfirmDelete = async () => {
    setDeleting(true);
    setDeleteError('');
    const result = await onDelete();
    setDeleting(false);
    if (!result.success) {
      setDeleteError(result.error || 'Erreur lors de la suppression');
      return;
    }
    setShowDeleteConfirm(false);
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="fixed inset-0 bg-black bg-opacity-25" onClick={onClose} />
      <div className="flex min-h-full items-center justify-center p-4">
        <div className="relative bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between p-5 border-b border-gray-100 flex-shrink-0">
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-gray-900 truncate">{mission.title}</h3>
              {mission.reference && <p className="text-xs text-gray-400 font-mono mt-0.5">Réf. {mission.reference}</p>}
              {mission.notes && <p className="text-xs text-gray-500 mt-0.5">{mission.notes}</p>}
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              <button
                onClick={() => !isCompleted && setShowEditModal(true)}
                disabled={isCompleted}
                className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-gray-400"
                title={isCompleted ? 'Mission clôturée — annulez la validation pour modifier ses paramètres' : 'Modifier la mission'}
              >
                <Pencil className="h-4 w-4" />
              </button>
              <button
                onClick={() => setShowDeleteConfirm(true)}
                className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                title="Supprimer la mission"
              >
                <Trash2 className="h-4 w-4" />
              </button>
              <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 rounded-lg transition-colors">
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div className="p-5 space-y-4 overflow-y-auto flex-1">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              {mission.is_published_to_reseller ? (
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="success">
                    <Eye className="h-3 w-3 mr-1" /> Visible par le revendeur
                  </Badge>
                  <button
                    onClick={handleTogglePublish}
                    disabled={publishing}
                    className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-900 underline disabled:opacity-50"
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    {publishing ? 'Masquage...' : 'Masquer'}
                  </button>
                </div>
              ) : (
                <button
                  onClick={handleTogglePublish}
                  disabled={publishing}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors disabled:opacity-50 text-xs font-medium"
                >
                  <Eye className="h-3.5 w-3.5" />
                  {publishing ? 'Publication...' : 'Afficher au revendeur'}
                </button>
              )}
            </div>

            {publishError && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2">
                <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                <p className="text-sm text-red-700">{publishError}</p>
              </div>
            )}

            <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
              <input
                type="checkbox"
                checked={mission.show_unit_prices}
                onChange={handleToggleShowUnitPrices}
                disabled={togglingUnitPrices}
                className="h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-400"
              />
              Afficher les prix unitaires au revendeur
              {togglingUnitPrices && <span className="text-xs text-gray-400">Mise à jour...</span>}
            </label>

            {unitPricesError && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2">
                <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                <p className="text-sm text-red-700">{unitPricesError}</p>
              </div>
            )}

            {(() => {
              const invoiced = advanceInvoices.filter((i) => i.transmissionStatus !== 'cancelled').reduce((sum, i) => sum + i.totalAmount, 0);
              const paid = advanceInvoices.filter((i) => i.transmissionStatus === 'paid').reduce((sum, i) => sum + i.totalAmount, 0);
              const remaining = Math.max(0, Math.round((mission.advance_amount - invoiced) * 100) / 100);
              const pendingDraft = advanceInvoices.find((i) => !i.qontoEmitted);
              const canAdd = mission.status !== 'cancelled' && remaining > 0 && !pendingDraft;
              const submitAmount = () => {
                const value = Number(advanceAmountInput.replace(',', '.'));
                if (!value || value <= 0) return alert('Indique le montant de la facture');
                if (value > remaining + 0.001) return alert(`Il reste ${remaining.toFixed(2)} € à facturer sur cette mission`);
                handleEmitAdvance({ amount: Math.round(value * 100) / 100 });
              };
              return (
                <div className="rounded-lg border border-gray-200 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm">
                      <FileText className="h-4 w-4 text-gray-400" />
                      <span className="font-medium text-gray-900">{advanceInvoices.some((i) => i.itemCount) ? 'Factures' : "Factures d'avance"}</span>
                    </div>
                    <p className="text-xs text-gray-500">
                      Facturé <strong className="text-gray-900">{invoiced.toFixed(2)} €</strong> / {mission.advance_amount.toFixed(2)} €
                      {' · '}encaissé <strong className="text-emerald-700">{paid.toFixed(2)} €</strong>
                      {remaining > 0 && <> · reste <strong className="text-gray-900">{remaining.toFixed(2)} €</strong> à facturer</>}
                    </p>
                  </div>

                  {advanceInvoices.length === 0 ? (
                    <p className="mt-2 text-sm text-gray-500">Aucune facture d'avance pour l'instant.</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-gray-100">
                      {advanceInvoices.map((inv, index) => (
                        <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-gray-700">
                              {inv.itemCount
                                ? `Pièces (${inv.itemCount})`
                                : `Avance n°${advanceInvoices.slice(0, index + 1).filter((i) => !i.itemCount).length}`}
                            </span>
                            <span className="text-gray-500">{inv.qontoInvoiceNumber || inv.invoiceNumber} · {inv.totalAmount.toFixed(2)} € · {new Date(inv.issuedAt).toLocaleDateString('fr-FR')}</span>
                            {inv.transmissionStatus === 'paid' ? (
                              <Badge variant="success">Payée</Badge>
                            ) : inv.transmissionStatus === 'cancelled' ? (
                              <Badge variant="default">Annulée</Badge>
                            ) : inv.qontoEmitted ? (
                              <>
                                <Badge variant="warning">En attente de paiement</Badge>
                                <button
                                  type="button"
                                  onClick={checkQontoPayments}
                                  disabled={checkingQonto}
                                  className="text-xs text-gray-500 underline hover:text-gray-800 disabled:opacity-50"
                                >
                                  {checkingQonto ? 'Vérification sur Qonto…' : 'Vérifier le paiement'}
                                </button>
                              </>
                            ) : (
                              <Badge variant="default">Non émise sur Qonto</Badge>
                            )}
                          </span>
                          <span className="flex items-center gap-3">
                            <button type="button" onClick={() => downloadAdvanceInvoice(inv.id)} className="text-xs font-medium text-gray-700 underline hover:text-gray-900">
                              {inv.pdfUrl ? 'Voir la facture Qonto' : 'Télécharger le PDF'}
                            </button>
                            {inv.qontoEmitted && inv.transmissionStatus !== 'paid' && (
                              <button
                                type="button"
                                onClick={() => handleResendAdvanceEmail(inv.id)}
                                disabled={resendingEmail === inv.id}
                                title="Renvoie au membre l'email de la facture (depuis nepasrepondre@ozeparis.com)"
                                className="text-xs font-medium text-gray-700 underline hover:text-gray-900 disabled:opacity-50"
                              >
                                {resendingEmail === inv.id ? 'Envoi...' : "Renvoyer l'email"}
                              </button>
                            )}
                            {!inv.qontoEmitted && inv.transmissionStatus !== 'paid' && mission.status !== 'cancelled' && (
                              <button
                                type="button"
                                onClick={() => handleEmitAdvance({ invoiceId: inv.id })}
                                disabled={emittingAdvance}
                                className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                              >
                                <Send className="h-3.5 w-3.5" /> {emittingAdvance ? 'Émission...' : 'Émettre sur Qonto'}
                              </button>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {Array.isArray(mission.budget_extensions) && mission.budget_extensions.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-xs text-gray-500">
                      {mission.budget_extensions.map((ext, i) => (
                        <li key={i}>
                          Allonge n°{i + 1} : +{Number(ext.amount).toFixed(2)} € le {new Date(ext.at).toLocaleDateString('fr-FR')} (budget {Number(ext.previous_advance).toFixed(2)} € → {(Number(ext.previous_advance) + Number(ext.amount)).toFixed(2)} €, enveloppe d'achat +{showFigure(Number(ext.cost_budget_added).toFixed(2))} €)
                        </li>
                      ))}
                    </ul>
                  )}

                  {(canAdd || (showAdvanceForm && !pendingDraft)) && (
                    showAdvanceForm ? (
                      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-gray-50 p-3">
                        <span className="text-sm text-gray-700">Nouvelle facture de</span>
                        <span className="relative">
                          <input
                            value={advanceAmountInput}
                            onChange={(e) => setAdvanceAmountInput(e.target.value)}
                            inputMode="decimal"
                            autoFocus
                            placeholder={remaining.toFixed(2)}
                            className="w-32 rounded-lg border border-gray-200 py-1.5 pl-3 pr-7 text-right text-sm tabular-nums focus:border-gray-400 focus:outline-none"
                          />
                          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400">€</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setAdvanceAmountInput(remaining.toFixed(2))}
                          className="text-xs text-gray-500 underline hover:text-gray-800"
                        >
                          Tout le reste ({remaining.toFixed(2)} €)
                        </button>
                        <span className="ml-auto flex gap-2">
                          <button type="button" onClick={() => setShowAdvanceForm(false)} className="rounded-lg px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100">
                            Annuler
                          </button>
                          <button
                            type="button"
                            onClick={submitAmount}
                            disabled={emittingAdvance}
                            className="flex items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                          >
                            <Send className="h-3.5 w-3.5" /> {emittingAdvance ? 'Émission...' : 'Émettre et envoyer'}
                          </button>
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setShowAdvanceForm(true)}
                        className="mt-3 flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                      >
                        <Send className="h-3.5 w-3.5" />
                        {advanceInvoices.length === 0 ? "Émettre une facture d'avance" : "Nouvelle facture d'avance"}
                      </button>
                    )
                  )}

                  {mission.status === 'active' && !showAdvanceForm && (
                    showExtensionForm ? (
                      <div className="mt-3 rounded-lg bg-gray-50 p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm text-gray-700">Allonge de budget de</span>
                          <span className="relative">
                            <input
                              value={extensionInput}
                              onChange={(e) => setExtensionInput(e.target.value)}
                              inputMode="decimal"
                              autoFocus
                              placeholder="0.00"
                              className="w-32 rounded-lg border border-gray-200 py-1.5 pl-3 pr-7 text-right text-sm tabular-nums focus:border-gray-400 focus:outline-none"
                            />
                            <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400">€</span>
                          </span>
                          {mission.advance_amount <= 0 && (
                            <>
                              <span className="text-sm text-gray-700">dont enveloppe d'achat</span>
                              <span className="relative">
                                <input
                                  value={extensionCostInput}
                                  onChange={(e) => setExtensionCostInput(e.target.value)}
                                  inputMode="decimal"
                                  placeholder="0.00"
                                  className="w-32 rounded-lg border border-gray-200 py-1.5 pl-3 pr-7 text-right text-sm tabular-nums focus:border-gray-400 focus:outline-none"
                                />
                                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400">€</span>
                              </span>
                            </>
                          )}
                          <span className="ml-auto flex gap-2">
                            <button type="button" onClick={() => setShowExtensionForm(false)} className="rounded-lg px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100">
                              Annuler
                            </button>
                            <button
                              type="button"
                              onClick={handleExtendBudget}
                              disabled={extending}
                              className="flex items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                            >
                              <Plus className="h-3.5 w-3.5" /> {extending ? 'Allonge...' : 'Allonger le budget'}
                            </button>
                          </span>
                        </div>
                        {(() => {
                          const value = Number(extensionInput.replace(',', '.'));
                          if (!value || value <= 0) return null;
                          if (mission.advance_amount <= 0) {
                            const cost = Number(extensionCostInput.replace(',', '.'));
                            return (
                              <p className="mt-2 text-xs text-gray-500">
                                Mission ouverte sans avance : budget 0,00 € → <strong className="text-gray-900">{value.toFixed(2)} €</strong>.
                                {' '}L'enveloppe d'achat fixe la marge ({extensionCostInput.trim() !== '' && cost >= 0 && cost <= value ? <strong className="text-gray-900">{showFigure((((value - cost) / value) * 100).toFixed(1))} %</strong> : '…'}), gardée pour les allonges suivantes.
                                {' '}Tu émettras ensuite la facture d'avance de {value.toFixed(2)} €.
                              </p>
                            );
                          }
                          const costAdded = (value * mission.allocated_cost_budget) / mission.advance_amount;
                          const pct = ((mission.advance_amount - mission.allocated_cost_budget) / mission.advance_amount) * 100;
                          return (
                            <p className="mt-2 text-xs text-gray-500">
                              Budget {mission.advance_amount.toFixed(2)} € → <strong className="text-gray-900">{(mission.advance_amount + value).toFixed(2)} €</strong>
                              {' · '}enveloppe d'achat +<strong className="text-gray-900">{showFigure(costAdded.toFixed(2))} €</strong> (marge {showFigure(pct.toFixed(1))} % conservée, prix des pièces inchangés).
                              {' '}Tu émettras ensuite la facture d'avance de {value.toFixed(2)} €.
                            </p>
                          );
                        })()}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setShowExtensionForm(true)}
                        className="mt-3 ml-2 inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                      >
                        <Plus className="h-3.5 w-3.5" /> Allonge de budget
                      </button>
                    )
                  )}
                </div>
              );
            })()}

            <div className="bg-gray-50 border border-gray-200 rounded-lg p-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-center mb-3">
                <div>
                  <p className="text-xs text-gray-500">Avance client</p>
                  <p className="text-sm font-semibold text-gray-900">{mission.advance_amount.toFixed(2)} €</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500" title="Somme des prix revendeur effectifs (manuels ou calculés) de chaque pièce">
                    Total facturé
                  </p>
                  <p className="text-sm font-semibold text-gray-900">{hasPricedItems ? `${totalBilled.toFixed(2)} €` : '—'}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500">Enveloppe d'achat</p>
                  <p className="text-sm font-semibold text-gray-900">{showFigure(effectiveEnvelope.toFixed(2))} €</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500">Dépensé (achats)</p>
                  <p className="text-sm font-semibold text-gray-900">{showFigure(totalSpent.toFixed(2))} €</p>
                </div>
                <div>
                  <p
                    className="text-xs text-gray-500"
                    title={hasPricedItems ? "Avance client − total facturé : à sourcer, rembourser ou créditer au client (négatif = dépassement à réclamer)" : "Enveloppe d'achat − dépensé"}
                  >
                    Reste à dépenser
                  </p>
                  <p className={`text-sm font-semibold ${overBudget ? 'text-red-600' : 'text-gray-900'}`}>{remainingAfter.toFixed(2)} €</p>
                  {hasPricedItems && remainingAfter > 0 && defaultMarginPercent != null && (
                    <p className="text-[11px] text-gray-500" title="Montant d'achats à faire pour facturer ce reste au même % de marge">
                      soit ≈ {showFigure((remainingAfter / (1 + defaultMarginPercent / 100)).toFixed(2))} € d'achats
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-xs text-gray-500">{marginLabel}</p>
                  <p className={`text-sm font-semibold ${marginReal < 0 ? 'text-red-600' : 'text-green-600'}`}>
                    {showFigure(`${marginReal.toFixed(2)} €${marginPercent !== null ? ` (${marginPercent.toFixed(1)}%)` : ''}`)}
                  </p>
                </div>
              </div>
              {hasPricedItems && (
                <div className="mb-3 text-sm">
                  <div className="rounded-lg border border-gray-200 bg-white px-3 py-2">
                    <p className="text-xs text-gray-500">Marge si l'avance est conservée en forfait</p>
                    <p className={`font-semibold ${flatMargin < 0 ? 'text-red-600' : 'text-gray-900'}`}>
                      {showFigure(`${flatMargin.toFixed(2)} €${flatMarginPercent !== null ? ` (${flatMarginPercent.toFixed(2)}%)` : ''}`)}
                    </p>
                    <p className="text-xs text-gray-500">
                      Avance {mission.advance_amount.toFixed(2)} € − achats {showFigure(totalSpent.toFixed(2))} € — uniquement si le solde non alloué n'est pas rendu au client
                    </p>
                  </div>
                </div>
              )}
              <div className="w-full h-2.5 bg-gray-200 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${overBudget ? 'bg-red-500' : consumedRatio >= 1 ? 'bg-amber-500' : 'bg-gray-900'}`}
                  style={{ width: `${consumedRatio * 100}%` }}
                />
              </div>
              <p className="text-xs text-gray-400 mt-1.5">
                {hasPricedItems
                  ? `${totalBilled.toFixed(2)} € / ${mission.advance_amount.toFixed(2)} € d'avance facturés en pièces`
                  : `${totalSpent.toFixed(2)} € / ${mission.allocated_cost_budget.toFixed(2)} € sourcés`}
              </p>
            </div>

            {statusError && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2">
                <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                <p className="text-sm text-red-700">{statusError}</p>
              </div>
            )}

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3 flex-wrap">
                <p className="text-sm font-medium text-gray-900">Pièces sourcées ({items.length})</p>
                {linesList.length > 0 && (
                  <span className={`text-xs font-semibold ${packedCount === linesList.length ? 'text-green-700' : 'text-gray-500'}`}>
                    Dans le carton : {packedCount}/{linesList.length}
                  </span>
                )}
                {awaitingDeliveryRequest > 0 && (
                  <button
                    type="button"
                    onClick={handleCreateDeliveryRequest}
                    disabled={creatingDelivery}
                    className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                  >
                    <Truck className="h-3.5 w-3.5" />
                    {creatingDelivery ? 'Création...' : `Créer la demande de livraison (${awaitingDeliveryRequest})`}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
              {!shipMode && activeItems.some((i) => (i.photos || []).some((u) => !isAlreadyCropped(u))) && (
                <button
                  type="button"
                  onClick={async () => {
                    const targets = activeItems
                      .map((i) => ({ id: i.id, photos: i.photos || [] }))
                      .filter((i) => i.photos.some((u) => !isAlreadyCropped(u)));
                    const count = targets.reduce((n, i) => n + i.photos.filter((u) => !isAlreadyCropped(u)).length, 0);
                    if (!confirm(`Recadrer ${count} photo${count > 1 ? 's' : ''} (${targets.length} pièce${targets.length > 1 ? 's' : ''}) pour retirer les inscriptions Aucnet ? Bandes retirées en haut et en bas. Les photos déjà recadrées sont ignorées ; la fiche produit n'est pas modifiée.`)) return;
                    setCropProgress(`0/${count}`);
                    try {
                      const res = await cropSourcingItemsPhotos(targets, (d, tot) => setCropProgress(`${d}/${tot}`));
                      await refreshItems();
                      setSuccessToast(`${res.cropped} photo${res.cropped > 1 ? 's' : ''} recadrée${res.cropped > 1 ? 's' : ''}${res.failed ? ` — ${res.failed} en échec (voir console)` : ''}.`);
                    } catch (err) {
                      alert(`Recadrage interrompu : ${err instanceof Error ? err.message : err}`);
                      await refreshItems();
                    } finally {
                      setCropProgress(null);
                    }
                  }}
                  disabled={cropProgress !== null}
                  title="Recadrer les photos des pièces pour retirer les inscriptions Aucnet (logo en haut, « Brand Auction » en bas)"
                  className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-300 text-gray-800 rounded-lg hover:bg-gray-50 transition-colors text-xs font-medium disabled:opacity-50"
                >
                  <Crop className="h-3.5 w-3.5" />
                  {cropProgress !== null
                    ? `Recadrage ${cropProgress}...`
                    : `Recadrer photos (${activeItems.filter((i) => (i.photos || []).some((u) => !isAlreadyCropped(u))).length} pièce${activeItems.filter((i) => (i.photos || []).some((u) => !isAlreadyCropped(u))).length > 1 ? 's' : ''})`}
                </button>
              )}
              {items.length > 1 && !shipMode && (
                <button
                  type="button"
                  onClick={async () => {
                    setShuffling(true);
                    const res = await shuffleItems();
                    setShuffling(false);
                    if (res.success) setSuccessToast('Ordre des pièces mélangé (visible aussi côté revendeur).');
                    else alert(`Impossible de mélanger : ${res.error}`);
                  }}
                  disabled={shuffling}
                  title="Mélanger aléatoirement l'ordre des pièces (admin et portail revendeur)"
                  className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-300 text-gray-800 rounded-lg hover:bg-gray-50 transition-colors text-xs font-medium disabled:opacity-50"
                >
                  <Shuffle className="h-3.5 w-3.5" />
                  {shuffling ? 'Mélange...' : 'Mélanger'}
                </button>
              )}
              {canInvoiceItems && !shipMode && !invoiceMode && (
                <button
                  onClick={() => {
                    setInvoiceSelection(new Set());
                    setInvoiceMode(true);
                  }}
                  title="Choisir des pièces et émettre leur facture sur Qonto (une ligne par pièce)"
                  className="flex items-center gap-1.5 px-3 py-1.5 border border-emerald-300 bg-emerald-50 text-emerald-800 rounded-lg hover:bg-emerald-100 transition-colors text-xs font-medium"
                >
                  <FileText className="h-3.5 w-3.5" />
                  Facturer des pièces
                </button>
              )}
              {mission.status === 'active' && !shipMode && !invoiceMode && (
                <button
                  onClick={() => {
                    setShipSelection(new Set());
                    setShipMode(true);
                  }}
                  title="Envoyer dès maintenant les pièces déjà reçues (port payé, point relais favori) sans clôturer la mission"
                  className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-300 text-gray-800 rounded-lg hover:bg-gray-50 transition-colors text-xs font-medium"
                >
                  <Truck className="h-3.5 w-3.5" />
                  Envoyer une partie
                </button>
              )}
              <button
                onClick={() => setShowAddModal(true)}
                title={isCompleted ? 'Mission clôturée : la pièce est ajoutée à la commande et à la demande de livraison' : undefined}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-gray-900"
              >
                <Plus className="h-3.5 w-3.5" />
                Ajouter une pièce
              </button>
              </div>
            </div>

            {shipMode && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-900 bg-gray-50 px-3 py-2">
                <p className="text-xs text-gray-700">
                  Coche les pièces à envoyer maintenant (grisées : pas encore reçues ou déjà envoyées). Livraison port payé au point relais favori du membre.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShipMode(false);
                      setShipSelection(new Set());
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-900"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    onClick={handleShipPartial}
                    disabled={shipping || shipSelection.size === 0}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white rounded-lg hover:bg-gray-800 disabled:opacity-40 text-xs font-medium"
                  >
                    <Truck className="h-3.5 w-3.5" />
                    {shipping ? 'Envoi...' : `Envoyer ${shipSelection.size} pièce${shipSelection.size > 1 ? 's' : ''}`}
                  </button>
                </div>
              </div>
            )}

            {invoiceMode && (() => {
              const selectable = activeItems.filter((i) => !invoiceBlockReason(i));
              return (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-600 bg-emerald-50 px-3 py-2">
                  <p className="text-xs text-gray-700">
                    Coche les pièces à facturer (grisées : déjà facturées, annulées ou sans prix).{' '}
                    <button
                      type="button"
                      onClick={() => setInvoiceSelection(new Set(selectable.map((i) => i.id)))}
                      className="underline hover:text-gray-900"
                    >
                      Tout cocher ({selectable.length})
                    </button>
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setInvoiceMode(false);
                        setInvoiceSelection(new Set());
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-900"
                    >
                      Annuler
                    </button>
                    <button
                      type="button"
                      onClick={handleInvoiceItems}
                      disabled={invoicingItems || invoiceSelection.size === 0}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-40 text-xs font-medium"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {invoicingItems
                        ? 'Facturation...'
                        : `Facturer ${invoiceSelection.size} pièce${invoiceSelection.size > 1 ? 's' : ''}${invoiceSelection.size ? ` (${invoiceSelectionTotal.toFixed(2)} €)` : ''}`}
                    </button>
                  </div>
                </div>
              );
            })()}

            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2">
                <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                <p className="text-sm text-red-700">{error}</p>
              </div>
            )}

            <div className="border border-gray-100 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full table-fixed">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-100">
                      <th className="text-left py-2 px-3 font-medium text-gray-500 text-xs w-[40%]">Pièce</th>
                      <th className="text-right py-2 px-3 font-medium text-gray-500 text-xs w-24 shrink-0">Coût d'achat</th>
                      <th className="text-right py-2 px-3 font-medium text-gray-500 text-xs w-24 shrink-0">Prix revendeur</th>
                      <th className="text-left py-2 px-3 font-medium text-gray-500 text-xs">Statut</th>
                      <th className="text-right py-2 px-3 font-medium text-gray-500 text-xs w-10 shrink-0"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      [...Array(2)].map((_, i) => (
                        <tr key={`skeleton-${i}`} className="border-b border-gray-50">
                          <td className="py-3 px-3" colSpan={5}>
                            <div className="h-4 w-full bg-gray-100 rounded animate-pulse" />
                          </td>
                        </tr>
                      ))
                    ) : items.length === 0 ? (
                      <tr>
                        <td className="py-6 px-3 text-center text-sm text-gray-500" colSpan={5}>
                          Aucune pièce sourcée pour l'instant sur cette mission.
                        </td>
                      </tr>
                    ) : (
                      items.map((item) => {
                        const photo = item.photos?.[0] || item.product?.images?.[item.product.main_image_index] || item.product?.images?.[0];
                        const blockReason = shipMode ? shipBlockReason(item) : invoiceMode ? invoiceBlockReason(item) : null;
                        const billedBy = itemInvoice(item);
                        return (
                          <tr key={item.id} className={`border-b border-gray-50 last:border-b-0 ${(shipMode || invoiceMode) && blockReason ? 'opacity-40' : ''}`}>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-2.5 min-w-0">
                                {shipMode && (
                                  <input
                                    type="checkbox"
                                    checked={shipSelection.has(item.id)}
                                    onChange={() => toggleShipItem(item.id)}
                                    disabled={Boolean(blockReason)}
                                    title={blockReason || 'Envoyer cette pièce maintenant'}
                                    className="h-4 w-4 flex-shrink-0 rounded border-gray-300 text-gray-900 focus:ring-gray-900 disabled:cursor-not-allowed"
                                  />
                                )}
                                {invoiceMode && (
                                  <input
                                    type="checkbox"
                                    checked={invoiceSelection.has(item.id)}
                                    onChange={() => toggleInvoiceItem(item.id)}
                                    disabled={Boolean(blockReason)}
                                    title={blockReason || 'Facturer cette pièce'}
                                    className="h-4 w-4 flex-shrink-0 rounded border-gray-300 text-emerald-700 focus:ring-emerald-700 disabled:cursor-not-allowed"
                                  />
                                )}
                                <button
                                  type="button"
                                  onClick={() => item.product_id && setViewingProductId(item.product_id)}
                                  disabled={!item.product_id}
                                  title={item.product_id ? 'Ouvrir la fiche produit' : undefined}
                                  className="h-9 w-9 bg-gray-100 rounded-lg flex items-center justify-center flex-shrink-0 overflow-hidden enabled:hover:ring-2 enabled:hover:ring-gray-300 disabled:cursor-default"
                                >
                                  {photo ? (
                                    <img src={photo} alt={item.title} className="h-full w-full object-cover" />
                                  ) : (
                                    <Package className="h-4 w-4 text-gray-400" />
                                  )}
                                </button>
                                <div className="min-w-0 flex-1">
                                  {item.product_id ? (
                                    <button
                                      type="button"
                                      onClick={() => setViewingProductId(item.product_id)}
                                      title="Ouvrir la fiche produit"
                                      className="text-left text-sm font-medium text-gray-900 break-words line-clamp-2 hover:underline"
                                    >
                                      {item.title}
                                    </button>
                                  ) : (
                                    <p className="text-sm font-medium text-gray-900 break-words line-clamp-2">{item.title}</p>
                                  )}
                                  {item.brand && <p className="text-xs text-gray-500 truncate">{item.brand}</p>}
                                  {item.created_at && (() => {
                                    const added = new Date(item.created_at);
                                    const days = Math.floor((Date.now() - added.getTime()) / 86400000);
                                    return (
                                      <p className="text-[11px] text-gray-400" title="Date d'ajout de la pièce dans le sourcing">
                                        Ajoutée le {added.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' })} à {added.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                                        {' · '}{days <= 0 ? "aujourd'hui" : days === 1 ? 'hier' : `il y a ${days} j`}
                                      </p>
                                    );
                                  })()}
                                  {(item.photos || []).length > 0 && (() => {
                                    // État du recadrage Aucnet : le bouton « Recadrer photos » ne traite que les photos pas encore recadrées.
                                    const photos = item.photos || [];
                                    const done = photos.filter((u) => isAlreadyCropped(u)).length;
                                    return done === photos.length ? (
                                      <p className="text-[11px] text-green-700 flex items-center gap-1"><Crop className="h-3 w-3" /> Photos recadrées</p>
                                    ) : (
                                      <p className="text-[11px] text-amber-700 flex items-center gap-1">
                                        <Crop className="h-3 w-3" /> {done === 0 ? 'Photos à recadrer' : `${photos.length - done} photo${photos.length - done > 1 ? 's' : ''} à recadrer`}
                                      </p>
                                    );
                                  })()}
                                  {billedBy && (
                                    <p className={`text-[11px] flex items-center gap-1 ${billedBy.transmissionStatus === 'paid' ? 'text-emerald-700' : 'text-gray-600'}`}>
                                      <FileText className="h-3 w-3" /> Facturée {billedBy.qontoInvoiceNumber || billedBy.invoiceNumber}
                                      {' · '}
                                      {billedBy.transmissionStatus === 'paid' ? 'payée' : billedBy.qontoEmitted ? 'en attente de paiement' : 'non émise'}
                                    </p>
                                  )}
                                  {(shipMode || invoiceMode) && blockReason && <p className="text-[11px] text-gray-500">{blockReason}</p>}
                                  {!item.product_id && (
                                    <button
                                      type="button"
                                      onClick={() => setLinkingItemId(item.id)}
                                      className="flex items-center gap-1 text-xs text-amber-700 hover:text-amber-900 mt-0.5"
                                      title="Pièce à la volée : lier une fiche produit pour permettre la validation par le revendeur"
                                    >
                                      <Link2 className="h-3 w-3" />
                                      Lier une fiche produit
                                    </button>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right text-sm font-medium text-gray-900 tabular-nums whitespace-nowrap w-24 shrink-0">
                              {item.cost_price != null ? `${showFigure(item.cost_price.toFixed(2))} €` : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right w-24 shrink-0">
                              <div
                                className={`flex items-center justify-end gap-1 rounded-md px-1.5 py-1 transition-colors ${
                                  item.custom_reseller_price != null ? 'bg-amber-50' : 'hover:bg-gray-50'
                                }`}
                                title={
                                  defaultMarginPercent != null
                                    ? `${item.locked_unit_price != null ? 'Prix figé à l\'ajout de la pièce (coût d\'achat + marge de la mission à ce moment-là)' : `Coût d'achat + ${defaultMarginPercent.toFixed(0)}% de marge`}, arrondi à l'euro inférieur${
                                        item.custom_reseller_price != null ? ' — prix modifié manuellement' : ''
                                      }`
                                    : undefined
                                }
                              >
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  disabled={isCompleted || savingPriceId === item.id}
                                  value={priceDrafts[item.id] ?? (effectivePrice(item) != null ? String(effectivePrice(item)) : '')}
                                  onChange={(e) => setPriceDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                                  onBlur={(e) => handleSavePrice(item, e.target.value)}
                                  placeholder="—"
                                  className="w-14 text-right text-sm font-medium text-gray-900 bg-transparent border-0 focus:outline-none focus:ring-1 focus:ring-gray-400 rounded px-1 py-0.5 tabular-nums disabled:opacity-50"
                                />
                                <span className="text-xs text-gray-400">€</span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <select
                                value={item.status}
                                onChange={(e) => setItemStatus(item.id, e.target.value as SourcingItem['status']).then(onItemsChanged)}
                                disabled={isCompleted}
                                title={isCompleted ? 'Mission clôturée — annulez la validation pour modifier le statut' : undefined}
                                className="text-xs border border-gray-200 rounded-lg px-2 py-1 bg-white focus:outline-none focus:border-gray-400 disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-gray-50"
                              >
                                <option value="sourced">Sourcée</option>
                                <option value="validated">Validée</option>
                                <option value="shipped">Expédiée</option>
                                <option value="cancelled">Annulée</option>
                              </select>
                              <span className="ml-2 align-middle">{itemStatusBadge(item.status)}</span>
                              {item.product_id && orderLines[item.product_id] && (
                                <div className="mt-1 flex items-center gap-2 flex-wrap">
                                  <Badge variant={FULFILLMENT_LABELS[orderLines[item.product_id].fulfillment].variant}>
                                    {FULFILLMENT_LABELS[orderLines[item.product_id].fulfillment].label}
                                  </Badge>
                                  <label className="flex items-center gap-1 text-xs text-gray-600 cursor-pointer" title="Coche quand la pièce est dans le carton">
                                    <input
                                      type="checkbox"
                                      checked={orderLines[item.product_id].packed}
                                      onChange={() => togglePacked(item.product_id as string)}
                                      className="h-4 w-4 rounded border-gray-300 text-green-600 focus:ring-green-600"
                                    />
                                    carton
                                  </label>
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleRemoveItem(item)}
                                disabled={!isCompleted && Boolean(item.product_id && orderLines[item.product_id])}
                                title={
                                  !isCompleted && item.product_id && orderLines[item.product_id]
                                    ? 'Pièce déjà envoyée au membre : plus retirable'
                                    : isCompleted ? 'Retirer cette pièce (absente du carton) : sortie de la commande et de la livraison' : 'Retirer cette pièce de la mission'
                                }
                                className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-gray-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between p-5 pt-4 border-t border-gray-100 flex-shrink-0">
            <span className="text-xs text-gray-400">
              {mission.status === 'completed' ? 'Mission clôturée' : mission.status === 'cancelled' ? 'Mission annulée' : 'Mission active'}
            </span>
            {mission.status === 'active' && (
              <button
                onClick={handleCloseMission}
                disabled={updatingStatus}
                className="flex items-center gap-1.5 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors disabled:opacity-50 text-sm font-medium"
              >
                <CheckCircle2 className="h-4 w-4" />
                {updatingStatus ? 'Clôture...' : 'Clôturer la mission'}
              </button>
            )}
            {mission.status === 'completed' && !mission.order_id && (
              <button
                onClick={handleCloseMission}
                disabled={updatingStatus}
                title="Mission clôturée sans commande : crée la commande (total = avance) pour réceptionner les pièces et permettre au membre de demander sa livraison"
                className="flex items-center gap-1.5 px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors disabled:opacity-50 text-sm font-medium"
              >
                <Package className="h-4 w-4" />
                {updatingStatus ? 'Génération...' : 'Générer la commande'}
              </button>
            )}
            {mission.status === 'completed' && mission.order_id && (
              <div className="flex items-center gap-2">
                {invoiceBadge?.qontoEmitted ? (
                  <button
                    onClick={() => invoiceBadge.pdfUrl && window.open(invoiceBadge.pdfUrl, '_blank', 'noopener,noreferrer')}
                    className="flex items-center gap-1.5 px-4 py-2 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors text-sm font-medium"
                    title={`N° ${invoiceBadge.qontoInvoiceNumber || invoiceBadge.transmissionStatus}`}
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Émise sur Qonto
                  </button>
                ) : (
                  canEmitQonto && (
                    <button
                      onClick={handleEmitQonto}
                      disabled={downloadingOrderId === mission.order_id}
                      className="flex items-center gap-1.5 px-4 py-2 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors disabled:opacity-50 text-sm font-medium"
                    >
                      <Send className="h-4 w-4" />
                      {downloadingOrderId === mission.order_id ? 'Émission...' : 'Émettre sur Qonto'}
                    </button>
                  )
                )}
                <button
                  onClick={() => setShowCancelValidationConfirm(true)}
                  disabled={cancellingValidation}
                  className="flex items-center gap-1.5 px-4 py-2 bg-red-50 text-red-700 border border-red-200 rounded-lg hover:bg-red-100 transition-colors disabled:opacity-50 text-sm font-medium"
                >
                  <Undo2 className="h-4 w-4" />
                  {cancellingValidation ? 'Annulation...' : 'Annuler la validation du sourcing'}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <AddSourcingItemModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        onSubmit={handleAddItem}
        onSubmitBatch={handleAddItems}
        remainingCostBudget={hasPricedItems ? effectiveEnvelope - totalSpent : mission.remaining_cost_budget}
        existingProductIds={
          new Set(activeItems.filter((i) => i.product_id).map((i) => i.product_id as string))
        }
        requesterUserId={mission.user_id}
        resellerId={mission.reseller_id}
      />

      <CreateSourcingMissionModal
        isOpen={showEditModal}
        onClose={() => setShowEditModal(false)}
        onSubmit={onUpdateMission}
        editingMission={mission}
      />

      <LinkSourcingProductModal
        isOpen={linkingItemId !== null}
        onClose={() => setLinkingItemId(null)}
        onLink={async (productId) => {
          if (!linkingItemId) return { success: false, error: 'Pièce inconnue' };
          const result = await linkProduct(linkingItemId, productId);
          if (result.success) onItemsChanged();
          return result;
        }}
      />

      {showCancelValidationConfirm && (
        <div className="fixed inset-0 z-[70] overflow-y-auto">
          <div className="fixed inset-0 bg-black bg-opacity-40" onClick={() => !cancellingValidation && setShowCancelValidationConfirm(false)} />
          <div className="flex min-h-full items-center justify-center p-4">
            <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-base font-semibold text-gray-900">Annuler la validation du sourcing ?</h3>
              <p className="text-sm text-gray-600 mt-2">
                La commande B2B générée sera annulée, les pièces repasseront immédiatement en brouillon (elles redeviendront sélectionnables pour une autre mission), et la mission redeviendra "active" — visible côté revendeur comme en cours de sélection.
              </p>
              <div className="flex justify-end space-x-3 mt-5">
                <button
                  type="button"
                  onClick={() => setShowCancelValidationConfirm(false)}
                  disabled={cancellingValidation}
                  className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors text-sm disabled:opacity-50"
                >
                  Retour
                </button>
                <button
                  type="button"
                  onClick={handleConfirmCancelValidation}
                  disabled={cancellingValidation}
                  className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors text-sm font-medium disabled:opacity-50"
                >
                  {cancellingValidation ? 'Annulation...' : 'Oui, annuler la validation'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showDeleteConfirm && (
        <div className="fixed inset-0 z-[70] overflow-y-auto">
          <div className="fixed inset-0 bg-black bg-opacity-40" onClick={() => !deleting && setShowDeleteConfirm(false)} />
          <div className="flex min-h-full items-center justify-center p-4">
            <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-base font-semibold text-gray-900">Supprimer cette mission de sourcing ?</h3>
              <p className="text-sm text-gray-600 mt-2">
                Cette action est irréversible. Les éventuels articles associés seront automatiquement détachés et remis en statut "Brouillon".
              </p>
              {deleteError && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2 mt-3">
                  <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                  <p className="text-sm text-red-700">{deleteError}</p>
                </div>
              )}
              <div className="flex justify-end space-x-3 mt-5">
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(false)}
                  disabled={deleting}
                  className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors text-sm disabled:opacity-50"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  disabled={deleting}
                  className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors text-sm font-medium disabled:opacity-50"
                >
                  {deleting ? 'Suppression...' : 'Confirmer la suppression'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {viewingProductId && (
        <div className="fixed inset-0 z-[80] bg-white overflow-y-auto">
          <ProductDetail productId={viewingProductId} onBack={() => setViewingProductId(null)} />
        </div>
      )}

      {successToast && <Toast message={successToast} onDismiss={() => setSuccessToast('')} />}
    </div>
  );
};

export default SourcingMissionDetailModal;
