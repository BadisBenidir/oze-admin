import React, { useCallback, useEffect, useState } from 'react';
import { X, MapPin, Package, User, Phone, Truck, FileDown, ExternalLink, Undo2, BadgeCheck, Split, ArrowRight, RefreshCw, Ban, PackageX, Combine, RotateCcw, PackagePlus, PackageMinus } from 'lucide-react';
import { Badge } from '../../ui/Badge';
import { AdminShipment, AdminShipmentItem } from '../../../hooks/useAdminShipments';
import { ParcelSplitEditor } from './ParcelSplitEditor';
import { CancelDeliveryRequestModal } from './CancelDeliveryRequestModal';
import { CancelShipmentItemsModal } from './CancelShipmentItemsModal';
import { MergeShipmentsModal } from './MergeShipmentsModal';
import { useDownloadShipmentLabel } from '../../../hooks/useDownloadShipmentLabel';
import { LabelShareModal } from './LabelShareModal';
import { EntrupyCertBadge } from './EntrupyCertBadge';
import { useSendcloudSync } from '../../../hooks/useSendcloudSync';
import { supabase } from '../../../lib/supabase';
import { invokeEdgeFunction } from '../../../utils/invokeEdgeFunction';
import { ProductDetail } from '../ProductDetail';

interface ShipmentDetailModalProps {
  shipment: AdminShipment | null;
  onClose: () => void;
  onGenerated: () => void;
  /** Toutes les demandes actives (en attente / en préparation), pour proposer
   * le regroupement avec une autre demande du même revendeur. */
  activeShipments?: AdminShipment[];
}

interface RemovedItem {
  id: string;
  fulfillment_status: string;
  order?: { order_number: string | null } | null;
  product: Pick<NonNullable<AdminShipmentItem['product']>, 'name' | 'images' | 'main_image_index' | 'product_code' | 'reference' | 'b2b_reference' | 'source_reference' | 'brand'> | null;
}

const itemRef = (item: Pick<AdminShipmentItem, 'product'> | RemovedItem) =>
  item.product?.b2b_reference || item.product?.reference || item.product?.product_code || '—';

// Même heuristique que generate-b2b-shipment-labels/index.ts::toCountryCode :
// un code postal à 4 chiffres n'existe JAMAIS en France (toujours 5
// chiffres) — ce signal prime sur un pays enregistré, y compris "FR", qui
// peut être un défaut silencieux erroné posé au moment de la demande (voir
// sendcloudService.ts::mapServicePoint). Sert uniquement à présélectionner
// le bon transporteur dans ParcelSplitEditor ; le calcul faisant foi pour
// la génération reste côté edge function.
const guessRelayCountry = (pp: Record<string, unknown> | null): string | null => {
  if (!pp) return null;
  const zip = String(pp.zipCode || '').trim();
  if (/^\d{4}$/.test(zip)) return 'BE';
  const raw = String(pp.country || '').trim();
  return raw ? raw.toUpperCase() : (/^\d{5}$/.test(zip) ? 'FR' : null);
};

const itemFulfillmentBadge = (status: AdminShipmentItem['fulfillment_status']) => {
  switch (status) {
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

interface ShippedItemRowProps {
  item: AdminShipmentItem;
  onRevert: (itemId: string) => void;
  /** Article pas mis dans le carton : le sortir de la demande, « prêt à la livraison » (0246). */
  onBackToReady: (itemId: string) => void;
  reverting: boolean;
  /** Mode scission actif : remplace le bouton "Annuler" par une case à
   * cocher pour choisir les articles à déplacer vers un nouveau colis. */
  splitMode: boolean;
  selected: boolean;
  onToggleSelect: (itemId: string) => void;
  /** Ouvre la fiche produit (clic sur la photo ou le nom). */
  onOpenProduct: (productId: string) => void;
  onCertSaved: () => void;
}

const ShippedItemRow: React.FC<ShippedItemRowProps> = ({ item, onRevert, onBackToReady, reverting, splitMode, selected, onToggleSelect, onOpenProduct, onCertSaved }) => {
  const open = item.product_id ? () => onOpenProduct(item.product_id) : undefined;
  const product = item.product;
  const image = product?.images?.[product.main_image_index] || product?.images?.[0];
  return (
    <div className="flex items-center gap-3 py-2 border-b border-gray-50 last:border-b-0">
      {splitMode && item.fulfillment_status !== 'delivered' && (
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggleSelect(item.id)}
          className="h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-400 flex-shrink-0"
        />
      )}
      <button type="button" onClick={open} disabled={!open} className="flex-shrink-0 disabled:cursor-default" title="Voir la fiche produit">
        {image ? (
          <img src={image} alt={product?.name || 'Article'} className="h-10 w-10 rounded-lg object-cover border border-gray-100 hover:opacity-80" />
        ) : (
          <div className="h-10 w-10 rounded-lg bg-gray-100" />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={open}
          disabled={!open}
          className="block max-w-full truncate text-left text-sm text-gray-900 font-medium hover:underline disabled:no-underline disabled:cursor-default"
          title="Voir la fiche produit"
        >
          {product?.name || 'Article'}
        </button>
        <p className="text-xs text-gray-500">
          {product?.brand?.name && <span>{product.brand.name} · </span>}
          Réf. {itemRef(item)}
          {product?.source_reference && (
            <span> · Fourn. <span className="font-mono font-semibold text-gray-800">{product.source_reference}</span></span>
          )}
        </p>
        <div className="mt-1 flex items-center gap-1.5 flex-wrap">
          {itemFulfillmentBadge(item.fulfillment_status)}
          {item.entrupy_requested && (
            <EntrupyCertBadge
              itemId={item.id}
              productName={product?.name || 'Article'}
              status={item.entrupy_status}
              certUrl={item.entrupy_cert_url}
              onSaved={onCertSaved}
            />
          )}
        </div>
      </div>
      {/* Le retour en arrière n'a plus de sens physique une fois le colis
          réellement pris en charge/livré (fulfillment_status 'shipped'/
          'delivered') — admin_revert_item_to_received le refuserait de
          toute façon, autant ne pas offrir un bouton qui échouerait. */}
      {!splitMode && item.fulfillment_status === 'label_created' && (
        <button
          type="button"
          onClick={() => onRevert(item.id)}
          disabled={reverting}
          title="Annuler cette préparation (remet en attente côté réception)"
          className="p-1.5 text-gray-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
        >
          <Undo2 className="h-3.5 w-3.5" />
        </button>
      )}
      {!splitMode && (item.fulfillment_status === 'label_created' || item.fulfillment_status === 'shipped') && (
        <button
          type="button"
          onClick={() => onBackToReady(item.id)}
          disabled={reverting}
          title="Pas mis dans le carton : remettre « prêt à la livraison »"
          className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
        >
          <PackageMinus className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
};

export const ShipmentDetailModal: React.FC<ShipmentDetailModalProps> = ({ shipment, onClose, onGenerated, activeShipments = [] }) => {
  const { download: downloadLabel, downloadingUrl, pendingFile: pendingLabel, clearPendingFile: clearPendingLabel } = useDownloadShipmentLabel();
  const { sync: syncSendcloud } = useSendcloudSync();
  const [viewingProductId, setViewingProductId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [revertError, setRevertError] = useState<string | null>(null);
  // Scinder l'expédition : sélectionner des articles déjà expédiés (colis 1)
  // pour les faire basculer dans un nouveau colis, sans toucher au premier —
  // voir admin_unassign_items_from_parcel (0085). Une fois libérés, ils
  // réapparaissent automatiquement dans "articles en attente" ci-dessus, où
  // ParcelSplitEditor (déjà fonctionnel pour un tout premier envoi) permet
  // de leur générer l'étiquette.
  const [splitMode, setSplitMode] = useState(false);
  const [selectedForSplit, setSelectedForSplit] = useState<Set<string>>(new Set());
  const [splitting, setSplitting] = useState(false);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [showCancelRequest, setShowCancelRequest] = useState(false);
  const [showCancelItems, setShowCancelItems] = useState(false);
  // Article présélectionné quand l'annulation part du bouton d'une ligne.
  const [cancelItemIds, setCancelItemIds] = useState<string[]>([]);
  const [cancellingLabels, setCancellingLabels] = useState(false);
  const [handingOver, setHandingOver] = useState(false);
  const [markingDelivered, setMarkingDelivered] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [mergeNotice, setMergeNotice] = useState<string | null>(null);
  useEffect(() => {
    setMergeNotice(null);
  }, [shipment?.id]);
  const [cancelLabelsError, setCancelLabelsError] = useState<string | null>(null);
  // Articles retirés de cette demande car pas encore reçus (0186/0187), et
  // reçus depuis : seuls ceux-là peuvent être remis dans la demande.
  const [removedItems, setRemovedItems] = useState<RemovedItem[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const loadRemovedItems = useCallback(async (shipmentId: string) => {
    const { data, error } = await supabase
      .from('order_items')
      .select('id, fulfillment_status, product:products(name, images, main_image_index, product_code, reference, b2b_reference, source_reference, brand:brands(name))')
      .eq('removed_from_shipment_id', shipmentId)
      .in('fulfillment_status', ['received', 'ready_to_ship'])
      .is('shipment_id', null)
      .eq('status', 'active');
    setRemovedItems(error ? [] : ((data || []) as unknown as RemovedItem[]));
  }, []);
  useEffect(() => {
    if (shipment?.id) loadRemovedItems(shipment.id);
    else setRemovedItems([]);
  }, [shipment, loadRemovedItems]);

  // Autres articles du même acheteur prêts à être livrés mais pas encore
  // demandés : l'admin peut les ajouter lui-même à cette demande (0199).
  const [readyItems, setReadyItems] = useState<RemovedItem[]>([]);
  const [addingId, setAddingId] = useState<string | null>(null);
  const loadReadyItems = useCallback(async (profileId: string, own: string) => {
    const { data, error } = await supabase
      .from('order_items')
      .select('id, fulfillment_status, removed_from_shipment_id, product:products(name, images, main_image_index, product_code, reference, b2b_reference, source_reference, brand:brands(name)), order:orders!inner(order_number, placed_by_profile_id, order_channel)')
      .eq('order.placed_by_profile_id', profileId)
      .eq('order.order_channel', 'b2b')
      .in('fulfillment_status', ['received', 'ready_to_ship'])
      .is('shipment_id', null)
      .eq('status', 'active')
      .order('created_at', { ascending: true });
    // Les articles retirés de CETTE demande ont déjà leur encadré « Remettre dans la demande ».
    setReadyItems(error ? [] : ((data || []) as unknown as (RemovedItem & { removed_from_shipment_id?: string | null })[]).filter((i) => i.removed_from_shipment_id !== own));
  }, []);
  // Port déjà payé : tant que la demande a encore quelque chose à expédier
  // (en attente, bordereau pas encore remis, articles sans étiquette), on
  // peut y ajouter un article reçu ou prêt du même acheteur, sans nouveau paiement.
  const acceptsItems = !!shipment && shipment.status !== 'cancelled' && (
    shipment.status === 'requested' ||
    shipment.status === 'preparing' ||
    shipment.pendingItems.length > 0 ||
    shipment.parcels.some((p) => p.status === 'label_created')
  );
  useEffect(() => {
    if (shipment?.requested_by_profile_id && acceptsItems) loadReadyItems(shipment.requested_by_profile_id, shipment.id);
    else setReadyItems([]);
  }, [shipment, acceptsItems, loadReadyItems]);

  const [cancellingParcelId, setCancellingParcelId] = useState<string | null>(null);

  if (!shipment) return null;

  const handleRestoreItem = async (itemId: string) => {
    if (!window.confirm("Article retrouvé ? Il sera remis dans cette demande de livraison (le revendeur est prévenu).")) {
      return;
    }
    setRevertError(null);
    setRestoringId(itemId);
    const { data, error } = await supabase.rpc('admin_restore_items_to_shipment', { p_item_ids: [itemId] });
    setRestoringId(null);
    if (error) {
      setRevertError(error.message);
      return;
    }
    if ((data?.updated_count || 0) === 0) {
      setRevertError("Cet article n'a pas pu être remis dans la demande.");
      return;
    }
    await loadRemovedItems(shipment.id);
    onGenerated();
  };

  const handleAddReadyItem = async (itemId: string) => {
    setRevertError(null);
    setAddingId(itemId);
    const { error } = await supabase.rpc('admin_add_item_to_shipment', { p_item_id: itemId, p_shipment_id: shipment.id });
    setAddingId(null);
    if (error) {
      setRevertError(error.message);
      return;
    }
    if (shipment.requested_by_profile_id) await loadReadyItems(shipment.requested_by_profile_id, shipment.id);
    onGenerated();
  };

  const handleRevertShippedItem = async (itemId: string) => {
    if (!window.confirm("Annuler cette expédition ? L'article redeviendra 'reçu' côté réception, même si un bordereau a déjà été généré pour lui. Il reste rattaché à cette demande (port déjà payé) : « Remettre dans la demande » le fera revenir.")) {
      return;
    }
    setRevertError(null);
    setRevertingId(itemId);
    const { data, error } = await supabase.rpc('admin_revert_item_to_received', { p_item_ids: [itemId] });
    setRevertingId(null);
    if (error) {
      setRevertError(error.message);
      return;
    }
    if ((data?.updated_count || 0) === 0) {
      setRevertError("Cet article n'a pas pu être annulé.");
      return;
    }
    onGenerated();
  };

  // Article oublié hors du carton : sorti de la demande et remis « prêt à la
  // livraison » (0246), même si le colis est déjà parti. Le colis et les
  // autres articles ne bougent pas ; « Remettre dans la demande » annule.
  const handleBackToReady = async (itemId: string) => {
    if (!window.confirm("Cet article n'est pas dans le colis ? Il sera retiré de cette demande et repassera « prêt à la livraison » (le revendeur pourra le redemander). Le colis et les autres articles ne changent pas.")) {
      return;
    }
    setRevertError(null);
    setRevertingId(itemId);
    const { data, error } = await supabase.rpc('admin_item_back_to_ready', { p_item_ids: [itemId] });
    setRevertingId(null);
    if (error) {
      setRevertError(error.message);
      return;
    }
    if ((data?.updated_count || 0) === 0) {
      setRevertError("Cet article n'a pas pu être remis prêt à la livraison.");
      return;
    }
    onGenerated();
  };

  // Article de la demande pas encore reçu à l'atelier : retiré de la demande
  // et remis « en acheminement » (0186) — il devra être réceptionné puis
  // pointé prêt avant d'être redemandé. Le revendeur est prévenu. Le dernier
  // article d'une demande passe par « Annuler la demande ».
  const handleRevertPendingItem = async (itemId: string) => {
    if (shipment.pendingItems.length === 1 && shipment.shippedItems.length === 0) {
      setRevertError("C'est le dernier article de la demande : utilisez « Annuler la demande » (remboursement des frais de port possible).");
      return;
    }
    if (!window.confirm("Article pas encore reçu ? Il sera retiré de cette demande et repassera « en acheminement » : le revendeur ne pourra le redemander qu'une fois l'article réceptionné et pointé prêt (il sera prévenu).")) {
      return;
    }
    setRevertError(null);
    setRevertingId(itemId);
    const { data, error } = await supabase.rpc('admin_return_requested_items_to_transit', { p_item_ids: [itemId] });
    setRevertingId(null);
    if (error) {
      setRevertError(error.message);
      return;
    }
    if ((data?.updated_count || 0) === 0) {
      setRevertError("Cet article n'a pas pu être remis en attente.");
      return;
    }
    onGenerated();
  };

  // Annule le(s) bordereau(x) chez Sendcloud puis remet la demande "En
  // attente" (Edge Function cancel-shipment-labels, voir 0160).
  const handleCancelLabels = async () => {
    if (!window.confirm("Annuler l'envoi ? Le(s) bordereau(x) seront annulés chez Sendcloud et la demande repassera « En attente » pour générer une nouvelle étiquette.")) {
      return;
    }
    setCancelLabelsError(null);
    setCancellingLabels(true);
    const { data, error } = await invokeEdgeFunction<{ failures?: string[] }>('cancel-shipment-labels', { shipment_id: shipment.id });
    setCancellingLabels(false);
    if (error) {
      setCancelLabelsError(error);
      return;
    }
    if (data?.failures?.length) {
      setCancelLabelsError(`Annulation partielle — non annulé(s) chez Sendcloud : ${data.failures.join(' · ')}`);
    }
    onGenerated();
  };

  // Annule UN bordereau pas encore remis (les autres colis de la demande, même
  // déjà expédiés, ne bougent pas). Ses articles éventuels repassent à préparer.
  const handleCancelParcel = async (parcelId: string, parcelIndex: number, itemCount: number) => {
    const detail = itemCount > 0
      ? ` Ses ${itemCount} article${itemCount > 1 ? 's' : ''} repasseront à préparer (port déjà payé).`
      : '';
    if (!window.confirm(`Annuler le bordereau du colis ${parcelIndex} chez Sendcloud ?${detail}`)) return;
    setCancelLabelsError(null);
    setCancellingParcelId(parcelId);
    const { error } = await invokeEdgeFunction('cancel-shipment-labels', { shipment_id: shipment.id, parcel_id: parcelId });
    setCancellingParcelId(null);
    if (error) {
      setCancelLabelsError(error);
      return;
    }
    onGenerated();
  };

  // Sendcloud tarde parfois à remonter le premier scan (dépôt en Point Relais) :
  // confirmation manuelle de la remise au transporteur (0243).
  const handleHandedOver = async () => {
    if (!window.confirm('Confirmer que le(s) colis ont été remis au transporteur ? La demande passera « Expédiée ».')) return;
    setCancelLabelsError(null);
    setHandingOver(true);
    const { error } = await supabase.rpc('admin_mark_shipment_handed_over', { p_shipment_id: shipment.id });
    setHandingOver(false);
    if (error) {
      setCancelLabelsError(error.message);
      return;
    }
    onGenerated();
  };

  // Livraison confirmée à la main, quel que soit le statut (0244).
  const handleMarkDelivered = async () => {
    if (!window.confirm('Marquer cette demande comme livrée ? Tous ses articles passeront « Livré ».')) return;
    setCancelLabelsError(null);
    setMarkingDelivered(true);
    const { error } = await supabase.rpc('admin_mark_shipment_delivered', { p_shipment_id: shipment.id });
    setMarkingDelivered(false);
    if (error) {
      setCancelLabelsError(error.message);
      return;
    }
    onGenerated();
  };

  const handleSyncSendcloud = async () => {
    setSyncError(null);
    setSyncing(true);
    const result = await syncSendcloud(shipment.id);
    setSyncing(false);
    if (!result.success) {
      setSyncError(result.error || 'Impossible de contacter Sendcloud');
      return;
    }
    onGenerated();
  };

  const toggleSplitMode = () => {
    setSplitMode((current) => !current);
    setSelectedForSplit(new Set());
    setSplitError(null);
  };

  const toggleSelectForSplit = (itemId: string) => {
    setSelectedForSplit((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const handleCreateNewParcel = async () => {
    if (selectedForSplit.size === 0) return;
    setSplitError(null);
    setSplitting(true);
    const { data, error } = await supabase.rpc('admin_unassign_items_from_parcel', { p_item_ids: [...selectedForSplit] });
    setSplitting(false);
    if (error) {
      setSplitError(error.message);
      return;
    }
    if ((data?.updated_count || 0) === 0) {
      setSplitError("Ces articles n'ont pas pu être déplacés vers un nouveau colis.");
      return;
    }
    setSplitMode(false);
    setSelectedForSplit(new Set());
    onGenerated();
  };

  const pp = (shipment.parcel_point || {}) as Record<string, string>;
  // Tout colis avec un VRAI objet Sendcloud (étiquette créée, peu importe son
  // avancement réel) — 'pending'/'failed' n'ont jamais existé côté
  // transporteur, rien à montrer/télécharger pour eux.
  const realParcels = shipment.parcels.filter((p) => p.status === 'label_created' || p.status === 'shipped' || p.status === 'delivered');
  const itemCountByParcel = new Map<string, number>();
  for (const item of shipment.shippedItems) {
    if (!item.parcel_id) continue;
    itemCountByParcel.set(item.parcel_id, (itemCountByParcel.get(item.parcel_id) || 0) + 1);
  }
  // Bordereau généré mais pas encore remis au transporteur.
  const unsentParcel = realParcels.find((p) => p.status === 'label_created') || null;
  const pendingItemsKey = shipment.pendingItems.map((i) => i.id).sort().join(',');
  // Annulable tant qu'aucune étiquette Sendcloud n'existe sur la demande
  // (admin_cancel_delivery_request_core revérifie côté serveur).
  const canCancelRequest = shipment.status === 'requested' && realParcels.length === 0 && shipment.shippedItems.length === 0;
  // Envoi annulable tant qu'aucun colis n'a été pris en charge par le
  // transporteur (Sendcloud refuse ensuite l'annulation).
  const canCancelLabels = realParcels.length > 0 && realParcels.every((p) => p.status === 'label_created');
  // Regroupement : autres demandes "En attente" de la MÊME personne (une
  // entreprise a souvent plusieurs sous-comptes, chacun ses propres envois).
  const mergeCandidates = shipment.status === 'requested' && shipment.requested_by_profile_id
    ? activeShipments.filter((s) =>
        s.id !== shipment.id && s.status === 'requested' && s.requested_by_profile_id === shipment.requested_by_profile_id)
    : [];

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <LabelShareModal file={pendingLabel} onClose={clearPendingLabel} />
      <div className="flex min-h-full items-center justify-center p-4">
        <div className="fixed inset-0 bg-black bg-opacity-25" onClick={onClose} />

        <div className="relative bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-start justify-between p-6 border-b border-gray-100">
            <div>
              <h3 className="text-lg font-semibold text-gray-900">{shipment.requester.fullName}</h3>
              <p className="text-sm text-gray-500 mt-1">
                {shipment.companyName} — demandé le {new Date(shipment.requested_at).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })} à {new Date(shipment.requested_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              {realParcels.length > 0 && (
                <button
                  onClick={handleSyncSendcloud}
                  disabled={syncing}
                  title="Interroge Sendcloud pour rafraîchir le statut réel des colis de cette demande"
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  {syncing ? 'Actualisation...' : 'Actualiser les statuts Sendcloud'}
                </button>
              )}
              {shipment.status !== 'delivered' && shipment.status !== 'cancelled' && (
                <button
                  onClick={handleMarkDelivered}
                  disabled={markingDelivered}
                  title="Colis remis autrement (autre colis, main propre…) : passe la demande et ses articles en livrés"
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-green-700 border border-green-200 rounded-lg hover:bg-green-50 transition-colors disabled:opacity-50"
                >
                  <BadgeCheck className="h-3.5 w-3.5" />
                  {markingDelivered ? 'Enregistrement...' : 'Marquer comme livrée'}
                </button>
              )}
              <button onClick={onClose} className="p-2 text-gray-400 hover:text-gray-600 rounded-lg transition-colors">
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div className="p-6 space-y-6">
            {syncError && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                <p className="text-sm text-red-700">{syncError}</p>
              </div>
            )}
            {canCancelLabels && (
              <div className="flex items-center justify-between gap-3 bg-amber-50 border border-amber-200 rounded-lg p-3">
                <p className="text-sm text-amber-800">
                  Bordereau généré, colis pas encore remis au transporteur.
                </p>
                <div className="flex flex-wrap justify-end gap-2">
                <button
                  onClick={handleHandedOver}
                  disabled={handingOver}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-gray-900 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50 flex-shrink-0"
                >
                  <Truck className="h-4 w-4" />
                  {handingOver ? 'Enregistrement...' : 'Déjà remis au transporteur'}
                </button>
                <button
                  onClick={handleCancelLabels}
                  disabled={cancellingLabels}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-red-600 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50 flex-shrink-0"
                >
                  <Ban className="h-4 w-4" />
                  {cancellingLabels ? 'Annulation...' : "Annuler l'envoi"}
                </button>
                </div>
              </div>
            )}
            {cancelLabelsError && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                <p className="text-sm text-red-700">{cancelLabelsError}</p>
              </div>
            )}
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 flex items-start gap-2">
              <MapPin className="h-4 w-4 text-gray-400 flex-shrink-0 mt-0.5" />
              <div className="text-sm text-gray-900">
                {shipment.delivery_type === 'point_relais' ? (
                  <>
                    <p className="font-medium">{pp.name || 'Point Relais'}</p>
                    {pp.address && <p>{pp.address}</p>}
                    <p>{pp.zipCode} {pp.city}</p>
                    {pp.network && <p className="text-xs text-gray-500 mt-1">{pp.network}</p>}
                  </>
                ) : (
                  <>
                    <p className="font-medium flex items-center gap-1.5">
                      <User className="h-3.5 w-3.5 text-gray-400" /> {shipment.requester.fullName}
                    </p>
                    {shipment.requester.address && <p>{shipment.requester.address}</p>}
                    <p>{shipment.requester.postalCode} {shipment.requester.city}</p>
                    {shipment.requester.country && <p>{shipment.requester.country}</p>}
                    {shipment.requester.phone && (
                      <p className="text-xs text-gray-500 mt-1 flex items-center gap-1">
                        <Phone className="h-3 w-3" /> {shipment.requester.phone}
                      </p>
                    )}
                  </>
                )}
                {shipment.delivery_instructions && (
                  <p className="text-xs text-gray-500 mt-1 italic">{shipment.delivery_instructions}</p>
                )}
              </div>
            </div>

            {mergeNotice && (
              <div className="bg-green-50 border border-green-200 rounded-lg p-3">
                <p className="text-sm text-green-800">{mergeNotice}</p>
              </div>
            )}
            {mergeCandidates.length > 0 && (
              <div className="flex items-center justify-between gap-3 bg-blue-50 border border-blue-100 rounded-lg p-3">
                <p className="text-sm text-blue-900">
                  {mergeCandidates.length} autre{mergeCandidates.length > 1 ? 's' : ''} demande{mergeCandidates.length > 1 ? 's' : ''} en attente pour {shipment.requester.fullName}.
                </p>
                <button
                  onClick={() => setShowMerge(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-blue-700 bg-white border border-blue-200 rounded-lg hover:bg-blue-50 transition-colors flex-shrink-0"
                >
                  <Combine className="h-4 w-4" />
                  Regrouper dans un carton
                </button>
              </div>
            )}

            {shipment.pendingItems.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2 flex items-center gap-1.5">
                  <Package className="h-3.5 w-3.5" /> {shipment.pendingItems.length} article{shipment.pendingItems.length > 1 ? 's' : ''} en attente
                </p>
                <ParcelSplitEditor
                  key={pendingItemsKey}
                  shipmentId={shipment.id}
                  items={shipment.pendingItems}
                  requesterPhone={shipment.requester.phone}
                  deliveryType={shipment.delivery_type}
                  parcelPointNetwork={shipment.parcel_point ? String((shipment.parcel_point as Record<string, unknown>).network || '') || null : null}
                  parcelPointCountry={guessRelayCountry(shipment.parcel_point)}
                  onGenerated={onGenerated}
                  onCancelItem={(itemId) => { setCancelItemIds([itemId]); setShowCancelItems(true); }}
                  onRevertItem={handleRevertPendingItem}
                  revertingItemId={revertingId}
                />
                <div className="flex justify-end flex-wrap gap-2 mt-3">
                  <button
                    onClick={() => { setCancelItemIds([]); setShowCancelItems(true); }}
                    title="Article jamais reçu : annule l'article et rembourse son prix (et les frais de port si besoin)"
                    className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-red-600 border border-red-200 rounded-lg hover:bg-red-50 transition-colors"
                  >
                    <PackageX className="h-4 w-4" />
                    {shipment.pendingItems.length > 1 ? 'Annuler des articles' : "Annuler l'article"}
                  </button>
                {canCancelRequest && (
                    <button
                      onClick={() => setShowCancelRequest(true)}
                      className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-red-600 border border-red-200 rounded-lg hover:bg-red-50 transition-colors"
                    >
                      <Ban className="h-4 w-4" />
                      Annuler la demande
                    </button>
                )}
                </div>
              </div>
            )}

            {revertError && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                <p className="text-sm text-red-700">{revertError}</p>
              </div>
            )}

            {readyItems.length > 0 && (
              <div className="rounded-lg border border-green-200 bg-green-50 p-3">
                <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-green-800">
                  <PackagePlus className="h-3.5 w-3.5" />
                  {readyItems.length} autre{readyItems.length > 1 ? 's' : ''} article{readyItems.length > 1 ? 's' : ''} du même acheteur, hors demande
                </p>
                <p className="mb-2 text-xs text-green-800">
                  {unsentParcel
                    ? `Port déjà payé : l'article ajouté rejoint le colis ${unsentParcel.parcel_index} (bordereau déjà généré, pas encore remis au transporteur).`
                    : "Port déjà payé : l'article ajouté passe dans les articles en attente, il reste à générer son bordereau."}
                </p>
                <ul className="divide-y divide-green-100">
                  {readyItems.map((item) => {
                    const image = item.product?.images?.[item.product?.main_image_index ?? 0] || item.product?.images?.[0];
                    return (
                      <li key={item.id} className="flex items-center gap-3 py-2">
                        {image ? (
                          <img src={image} alt={item.product?.name || 'Article'} className="h-9 w-9 flex-shrink-0 rounded-lg border border-green-100 object-cover" />
                        ) : (
                          <div className="h-9 w-9 flex-shrink-0 rounded-lg bg-green-100" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-gray-900">{item.product?.name || 'Article'}</p>
                          <p className="text-xs text-gray-600">
                            {item.product?.brand?.name && <span>{item.product.brand.name} · </span>}
                            Réf. {itemRef(item)}
                            {item.product?.source_reference && (
                              <span> · Fourn. <span className="font-mono font-semibold text-gray-800">{item.product.source_reference}</span></span>
                            )}
                            {item.order?.order_number && <span> · {item.order.order_number}</span>}
                          </p>
                          <Badge variant={item.fulfillment_status === 'ready_to_ship' ? 'success' : 'info'}>
                            {item.fulfillment_status === 'ready_to_ship' ? 'Prêt à la livraison' : 'Reçu'}
                          </Badge>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAddReadyItem(item.id)}
                          disabled={addingId !== null}
                          title="Ajouter cet article à cette demande de livraison (même carton, sans nouveaux frais)"
                          className="flex flex-shrink-0 items-center gap-1 rounded-lg border border-green-300 bg-white px-2.5 py-1.5 text-xs font-medium text-green-800 hover:bg-green-100 disabled:opacity-50"
                        >
                          <PackagePlus className="h-3.5 w-3.5" /> {addingId === item.id ? 'Ajout…' : 'Ajouter à la demande'}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {removedItems.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-amber-800">
                  <Undo2 className="h-3.5 w-3.5" />
                  {removedItems.length} article{removedItems.length > 1 ? 's' : ''} retiré{removedItems.length > 1 ? 's' : ''} de la demande, reçu{removedItems.length > 1 ? 's' : ''} depuis
                </p>
                <ul className="divide-y divide-amber-100">
                  {removedItems.map((item) => {
                    const image = item.product?.images?.[item.product.main_image_index] || item.product?.images?.[0];
                    return (
                      <li key={item.id} className="flex items-center gap-3 py-2">
                        {image ? (
                          <img src={image} alt={item.product?.name || 'Article'} className="h-9 w-9 flex-shrink-0 rounded-lg border border-amber-100 object-cover" />
                        ) : (
                          <div className="h-9 w-9 flex-shrink-0 rounded-lg bg-amber-100" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-gray-900">{item.product?.name || 'Article'}</p>
                          <p className="text-xs text-gray-600">
                            {item.product?.brand?.name && <span>{item.product.brand.name} · </span>}
                            Réf. {itemRef(item)}
                            {item.product?.source_reference && (
                              <span> · Fourn. <span className="font-mono font-semibold text-gray-800">{item.product.source_reference}</span></span>
                            )}
                          </p>
                        </div>
                        {shipment.status !== 'cancelled' && (
                          <button
                            type="button"
                            onClick={() => handleRestoreItem(item.id)}
                            disabled={restoringId === item.id}
                            title="Article retrouvé : le remettre dans cette demande"
                            className="flex flex-shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Remettre dans la demande
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-1 text-xs text-amber-700">
                  {unsentParcel
                    ? `Port déjà payé : une fois remis, l'article rejoint le colis ${unsentParcel.parcel_index} (même bordereau).`
                    : "Port déjà payé : une fois remis, l'article apparaît dans les articles en attente, il reste à générer son bordereau."}
                </p>
              </div>
            )}

            {shipment.shippedItems.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1.5">
                    <Truck className="h-3.5 w-3.5" /> {shipment.shippedItems.length} article{shipment.shippedItems.length > 1 ? 's' : ''} déjà en colis
                  </p>
                  <button
                    type="button"
                    onClick={toggleSplitMode}
                    className="flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-900"
                  >
                    <Split className="h-3.5 w-3.5" />
                    {splitMode ? 'Annuler' : "Ajouter un nouveau colis"}
                  </button>
                </div>

                {splitMode && (
                  <p className="text-xs text-gray-500 mb-2">
                    Cochez les articles à déplacer vers un nouveau colis (ex. les articles qui ne rentraient pas dans le premier carton) — le colis déjà expédié n'est pas modifié.
                  </p>
                )}

                <div className="border border-gray-100 rounded-lg px-3 mb-3">
                  {shipment.shippedItems.map((item) => (
                    <ShippedItemRow
                      key={item.id}
                      item={item}
                      onRevert={handleRevertShippedItem}
                      onBackToReady={handleBackToReady}
                      reverting={revertingId === item.id}
                      splitMode={splitMode}
                      selected={selectedForSplit.has(item.id)}
                      onToggleSelect={toggleSelectForSplit}
                      onOpenProduct={setViewingProductId}
                      onCertSaved={onGenerated}
                    />
                  ))}
                </div>

                {splitMode && (
                  <>
                    {splitError && (
                      <div className="bg-red-50 border border-red-200 rounded-lg p-3 mb-3">
                        <p className="text-sm text-red-700">{splitError}</p>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={handleCreateNewParcel}
                      disabled={selectedForSplit.size === 0 || splitting}
                      className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-sm mb-3"
                    >
                      <ArrowRight className="h-4 w-4" />
                      {splitting
                        ? 'Déplacement en cours...'
                        : `Passer ${selectedForSplit.size || ''} article${selectedForSplit.size > 1 ? 's' : ''} en nouveau colis`}
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Conservé même si tous les articles ont depuis été annulés : le
                colis a réellement été créé chez Sendcloud, ce n'est pas parce
                que la réception est corrigée après coup que ce justificatif
                doit disparaître. */}
            {realParcels.length > 0 && (
              <div className="space-y-2">
                {realParcels.map((p) => (
                  <div key={p.id} className="rounded-lg p-3 border bg-gray-50 border-gray-200">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-medium text-gray-900 flex items-center gap-2 flex-wrap">
                        <span>
                          Colis {p.parcel_index}
                          {itemCountByParcel.has(p.id) && (
                            <span className="font-normal text-gray-500"> ({itemCountByParcel.get(p.id)} article{(itemCountByParcel.get(p.id) || 0) > 1 ? 's' : ''})</span>
                          )}
                        </span>
                        {p.status === 'label_created' && <Badge variant="warning">En préparation</Badge>}
                        {p.status === 'shipped' && <Badge variant="info">Expédié / En transit</Badge>}
                        {p.status === 'delivered' && <Badge variant="success">Livré</Badge>}
                      </p>
                      <div className="flex flex-wrap items-center justify-end gap-3">
                      {p.label_url && (
                        <button
                          type="button"
                          onClick={() => downloadLabel(p.label_url!, `bordereau-${p.tracking_number || p.parcel_index}.pdf`)}
                          disabled={downloadingUrl === p.label_url}
                          className="flex items-center gap-1 text-xs text-gray-600 underline hover:text-gray-900 disabled:opacity-50"
                        >
                          <FileDown className="h-3.5 w-3.5" /> {downloadingUrl === p.label_url ? 'Ouverture...' : "Réimprimer l'étiquette"}
                        </button>
                      )}
                      {p.status === 'label_created' && !canCancelLabels && (
                        <button
                          type="button"
                          onClick={() => handleCancelParcel(p.id, p.parcel_index, itemCountByParcel.get(p.id) || 0)}
                          disabled={cancellingParcelId !== null}
                          className="flex items-center gap-1 text-xs text-red-600 underline hover:text-red-800 disabled:opacity-50"
                        >
                          <Ban className="h-3.5 w-3.5" /> {cancellingParcelId === p.id ? 'Annulation...' : 'Annuler ce bordereau'}
                        </button>
                      )}
                      </div>
                    </div>
                    {p.status === 'label_created' && !itemCountByParcel.has(p.id) && (
                      <p className="mt-1 text-xs font-medium text-amber-700">
                        Aucun article dans ce colis : remettez-y les articles (encadrés ci-dessus) ou annulez le bordereau.
                      </p>
                    )}
                    {p.tracking_number && (
                      <p className="text-xs text-gray-600 mt-1">
                        Suivi : {p.tracking_number}{' '}
                        {p.tracking_url && (
                          <a href={p.tracking_url} target="_blank" rel="noopener noreferrer" className="underline inline-flex items-center gap-0.5">
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </p>
                    )}
                    {p.carrier_status_message && (
                      <p className="text-xs text-gray-400 mt-1 italic">Dernier statut transporteur : {p.carrier_status_message}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {showMerge && (
        <MergeShipmentsModal
          target={shipment}
          candidates={mergeCandidates}
          onClose={() => setShowMerge(false)}
          onDone={(result) => {
            setShowMerge(false);
            setMergeNotice(
              `${result.moved_items || 0} article${(result.moved_items || 0) > 1 ? 's' : ''} regroupé${(result.moved_items || 0) > 1 ? 's' : ''} dans cette demande`
              + (result.cancelled_labels ? ` — ${result.cancelled_labels} bordereau${result.cancelled_labels > 1 ? 'x' : ''} annulé${result.cancelled_labels > 1 ? 's' : ''} chez Sendcloud` : '')
              + (result.attached_to_existing_label ? ' — ajoutés au bordereau existant.' : '.')
            );
            onGenerated();
          }}
        />
      )}

      {showCancelItems && (
        <CancelShipmentItemsModal
          shipment={shipment}
          initialSelectedIds={cancelItemIds}
          onClose={() => setShowCancelItems(false)}
          onDone={(result) => {
            setShowCancelItems(false);
            if (result.failures?.length) {
              alert(`Annulation effectuée, mais certains remboursements ont échoué — à traiter manuellement :\n${result.failures.join('\n')}`);
            }
            onGenerated();
            if (result.shipment_status === 'cancelled') onClose();
          }}
        />
      )}

      {showCancelRequest && (
        <CancelDeliveryRequestModal
          shipment={shipment}
          onClose={() => setShowCancelRequest(false)}
          onCancelled={(result) => {
            setShowCancelRequest(false);
            if (result.refund_status === 'failed') {
              alert(`Demande annulée et revendeur notifié, mais le remboursement des frais de port a échoué : ${result.refund_error || 'erreur inconnue'} — à traiter manuellement.`);
            }
            onGenerated();
            onClose();
          }}
        />
      )}

      {viewingProductId && (
        <div className="fixed inset-0 z-[80] bg-white overflow-y-auto">
          <ProductDetail productId={viewingProductId} onBack={() => setViewingProductId(null)} />
        </div>
      )}
    </div>
  );
};

export default ShipmentDetailModal;
