import React, { useEffect, useState } from 'react';
import { Plus, Truck, AlertCircle, CheckCircle, ExternalLink, FileDown, Eye, X, PackageX, Undo2 } from 'lucide-react';
import { AdminShipmentItem } from '../../../hooks/useAdminShipments';
import { useGenerateShipmentLabels, ParcelResult, CarrierOverride } from '../../../hooks/useGenerateShipmentLabels';
import { useDownloadShipmentLabel } from '../../../hooks/useDownloadShipmentLabel';
import { LabelShareModal } from './LabelShareModal';
import { EntrupyCertBadge } from './EntrupyCertBadge';
import { ProductDetail } from '../ProductDetail';
import { isPlausiblePhone } from '../../../utils/phoneValidation';
import { cancelEntrupyCertificate } from '../../../hooks/useCancelOrderItem';
import { supabase } from '../../../lib/supabase';

interface ParcelDraft {
  items: string[];
}

interface ParcelSplitEditorProps {
  shipmentId: string;
  items: AdminShipmentItem[];
  requesterPhone: string | null;
  deliveryType?: string | null;
  parcelPointNetwork?: string | null;
  /** Pays RÉEL du point relais (code ISO2), voir calcul dans ShipmentDetailModal.tsx. */
  parcelPointCountry?: string | null;
  onGenerated: () => void;
  /** Annuler cet article seul (article non reçu) — ouvre la modale
   * d'annulation avec l'article présélectionné. */
  onCancelItem?: (itemId: string) => void;
  /** Retirer cet article de la demande (pas encore reçu) : il repasse
   * « en acheminement », sans remboursement (0186). */
  onRevertItem?: (itemId: string) => void;
  revertingItemId?: string | null;
}

const itemRef = (item: AdminShipmentItem) =>
  item.product?.b2b_reference || item.product?.reference || item.product?.product_code || '—';

export const ParcelSplitEditor: React.FC<ParcelSplitEditorProps> = ({ shipmentId, items, requesterPhone, deliveryType, parcelPointNetwork, parcelPointCountry, onGenerated, onCancelItem, onRevertItem, revertingItemId }) => {
  const { generate } = useGenerateShipmentLabels();
  const { download: downloadLabel, downloadingUrl, pendingFile: pendingLabel, clearPendingFile: clearPendingLabel } = useDownloadShipmentLabel();
  const [parcels, setParcels] = useState<ParcelDraft[]>([{ items: items.map((i) => i.id) }]);
  const [generating, setGenerating] = useState(false);
  const [results, setResults] = useState<ParcelResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewingProductId, setViewingProductId] = useState<string | null>(null);
  const [cancellingEntrupyId, setCancellingEntrupyId] = useState<string | null>(null);

  // « Dans le carton » (0202) : coché par l'admin au fil de la préparation.
  // Lu à part et sans bloquer (colonne absente avant la migration).
  const [packed, setPacked] = useState<Record<string, boolean>>({});
  const itemIdsKey = items.map((i) => i.id).sort().join(',');
  useEffect(() => {
    if (!itemIdsKey) return;
    let cancelled = false;
    supabase
      .from('order_items')
      .select('id, packed_at')
      .in('id', itemIdsKey.split(','))
      .then(({ data, error: fetchError }) => {
        if (cancelled || fetchError) return;
        setPacked(Object.fromEntries((data || []).map((row) => [row.id, Boolean(row.packed_at)])));
      });
    return () => {
      cancelled = true;
    };
  }, [itemIdsKey]);

  const togglePacked = async (itemId: string) => {
    const next = !packed[itemId];
    setPacked((prev) => ({ ...prev, [itemId]: next }));
    const { error: rpcError } = await supabase.rpc('admin_set_items_packed', { p_item_ids: [itemId], p_packed: next });
    if (rpcError) {
      setPacked((prev) => ({ ...prev, [itemId]: !next }));
      setError(`Impossible d'enregistrer « dans le carton » : ${rpcError.message}`);
    }
  };
  const packedCount = items.filter((i) => packed[i.id]).length;

  // Retire le certificat Entrupy d'un article en attente d'expédition
  // (cancel-entrupy-certificate : 19,99 € recrédités sur le solde du
  // revendeur, l'article reste dans la demande).
  const handleCancelEntrupy = async (itemId: string) => {
    if (!window.confirm("Retirer le certificat Entrupy de cet article ? Il sera remboursé en crédit sur le solde du revendeur ; l'article reste dans la demande.")) return;
    setError(null);
    setCancellingEntrupyId(itemId);
    const result = await cancelEntrupyCertificate(itemId);
    setCancellingEntrupyId(null);
    if (!result.success) {
      setError(result.error || 'Impossible de retirer le certificat');
      return;
    }
    if (result.refund_status === 'failed') {
      setError(`Certificat retiré, mais le remboursement a échoué : ${result.refund_error || 'erreur inconnue'} — à traiter manuellement.`);
    }
    onGenerated();
  };
  const phoneMissing = !isPlausiblePhone(requesterPhone);
  const [phoneOverride, setPhoneOverride] = useState('');
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const isPointRelais = deliveryType === 'point_relais';
  // Le transporteur d'un point relais hors France (ex. Belgique) est
  // maintenant résolu automatiquement côté edge function à partir de ce que
  // le compte Sendcloud a réellement d'actif pour ce pays précis (voir
  // generate-b2b-shipment-labels/index.ts::fetchShippingMethods) — un carrier
  // deviné à l'avance (Mondial Relay ou Colissimo) s'est révélé faux dans les
  // deux sens selon les cas, donc ce sélecteur ne s'applique plus qu'aux cas
  // France/points relais saisis manuellement ; "Automatique" reste le bon
  // choix par défaut partout ailleurs.
  const [carrierOverride, setCarrierOverride] = useState<CarrierOverride | 'auto'>('auto');

  const handleDownloadLabel = async (labelUrl: string) => {
    setDownloadError(null);
    const result = await downloadLabel(labelUrl);
    if (!result.success) setDownloadError(result.error || "Impossible d'ouvrir le bordereau");
  };

  const parcelOf = (itemId: string) => parcels.findIndex((p) => p.items.includes(itemId));

  const moveItem = (itemId: string, targetParcelIndex: number) => {
    setParcels((prev) => prev.map((p, idx) => ({
      items: idx === targetParcelIndex ? [...p.items.filter((id) => id !== itemId), itemId] : p.items.filter((id) => id !== itemId),
    })));
  };

  const addParcel = () => setParcels((prev) => [...prev, { items: [] }]);

  const handleGenerate = async () => {
    const nonEmpty = parcels.filter((p) => p.items.length > 0);
    if (nonEmpty.length === 0) return;
    if (phoneMissing && !isPlausiblePhone(phoneOverride)) {
      setError('Un numéro de téléphone valide est requis par Sendcloud pour générer le bordereau.');
      return;
    }
    const unpacked = nonEmpty.flatMap((p) => p.items).filter((id) => !packed[id]).length;
    // Certificat Entrupy payé mais pas encore fait : une fois la pièce partie,
    // il ne peut plus être réalisé (authentification sur la pièce en main).
    const selected = new Set(nonEmpty.flatMap((p) => p.items));
    const noCert = items.filter((i) => selected.has(i.id) && i.entrupy_requested && !(i.entrupy_status === 'completed' && i.entrupy_cert_url));
    if (noCert.length > 0 && !window.confirm(
      `⚠ Certificat Entrupy payé mais PAS ENCORE FAIT pour ${noCert.length} pièce${noCert.length > 1 ? 's' : ''} :\n${noCert.map((i) => '• ' + itemRef(i)).join('\n')}\n\nUne fois expédiée, la pièce ne pourra plus être authentifiée. Générer le bordereau quand même ?`
    )) return;
    if (unpacked > 0 && !window.confirm(`${unpacked} article${unpacked > 1 ? 's ne sont pas cochés' : " n'est pas coché"} « dans le carton ». Générer le bordereau quand même ?`)) return;
    setError(null);
    setGenerating(true);
    const result = await generate(
      shipmentId,
      nonEmpty.map((p) => ({ item_ids: p.items })),
      phoneMissing ? phoneOverride.trim() : undefined,
      carrierOverride === 'auto' ? undefined : carrierOverride
    );
    setGenerating(false);
    if (!result.success) {
      setError(result.error || 'Une erreur est survenue');
      return;
    }
    setResults(result.parcels || []);
    onGenerated();
  };

  const stillPendingCount = items.length - (results || []).filter((r) => r.status === 'label_created').flatMap((r) => r.item_ids).length;

  return (
    <div className="space-y-4">
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2">
          <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-700">{error}</p>
        </div>
      )}

      <LabelShareModal file={pendingLabel} onClose={clearPendingLabel} />

      {downloadError && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2">
          <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-700">{downloadError}</p>
        </div>
      )}

      {results && (
        <div className="space-y-2">
          {results.map((r) => (
            <div key={r.parcel_index} className={`rounded-lg p-3 border ${r.status === 'label_created' ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
              <div className="flex items-center justify-between">
                <p className={`text-sm font-medium ${r.status === 'label_created' ? 'text-green-800' : 'text-red-800'}`}>
                  Colis {r.parcel_index} — {r.status === 'label_created' ? 'étiquette créée' : 'échec'}
                </p>
                {r.status === 'label_created' && r.label_url && (
                  <button
                    type="button"
                    onClick={() => handleDownloadLabel(r.label_url!)}
                    disabled={downloadingUrl === r.label_url}
                    className="flex items-center gap-1 text-xs text-green-700 underline hover:text-green-900 disabled:opacity-50"
                  >
                    <FileDown className="h-3.5 w-3.5" /> {downloadingUrl === r.label_url ? 'Ouverture...' : 'Étiquette'}
                  </button>
                )}
              </div>
              {r.status === 'label_created' && r.tracking_number && (
                <p className="text-xs text-green-700 mt-1">
                  Suivi : {r.tracking_number}{' '}
                  {r.tracking_url && (
                    <a href={r.tracking_url} target="_blank" rel="noopener noreferrer" className="underline inline-flex items-center gap-0.5">
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </p>
              )}
              {r.status === 'failed' && <p className="text-xs text-red-700 mt-1">{r.error}</p>}
              {r.status === 'label_created' && r.warning && (
                <p className="text-xs font-medium text-amber-700 mt-1">⚠ {r.warning}</p>
              )}
            </div>
          ))}
          {stillPendingCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
              <span>
                {stillPendingCount} article{stillPendingCount > 1 ? 's' : ''} reste{stillPendingCount > 1 ? 'nt' : ''} en attente, pas encore expédié{stillPendingCount > 1 ? 's' : ''}.
              </span>
              <button
                type="button"
                onClick={() => {
                  setParcels([{ items: items.map((i) => i.id) }]);
                  setResults(null);
                }}
                className="rounded-md bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-700"
              >
                Relancer une génération
              </button>
            </div>
          )}
        </div>
      )}

      {!results && (
        <>
          <div className="border border-gray-100 rounded-lg overflow-hidden">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100">
                  <th className="text-left py-2 px-3 font-medium text-gray-500 text-xs">
                    Article
                    <span className={`ml-2 font-semibold ${packedCount === items.length ? 'text-green-700' : 'text-gray-400'}`}>
                      · Dans le carton : {packedCount}/{items.length}
                    </span>
                  </th>
                  {parcels.length > 1 && <th className="text-right py-2 px-3 font-medium text-gray-500 text-xs">Colis</th>}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const current = parcelOf(item.id);
                  const product = item.product;
                  const image = product?.images?.[product.main_image_index] || product?.images?.[0];
                  return (
                    <tr key={item.id} className={`border-b border-gray-50 last:border-b-0 ${packed[item.id] ? 'bg-green-50/60' : ''}`}>
                      <td className="py-2 px-3 w-full max-w-0">
                        <div className="flex items-start gap-3">
                          <label className="flex flex-col items-center gap-0.5 pt-1 cursor-pointer flex-shrink-0" title="Coche quand l'article est dans le carton">
                            <input
                              type="checkbox"
                              checked={Boolean(packed[item.id])}
                              onChange={() => togglePacked(item.id)}
                              className="h-5 w-5 rounded border-gray-300 text-green-600 focus:ring-green-600"
                            />
                            <span className="text-[10px] leading-none text-gray-400">carton</span>
                          </label>
                          {image ? (
                            <img src={image} alt={product?.name || 'Article'} className="h-12 w-12 rounded-lg object-cover flex-shrink-0 border border-gray-100" />
                          ) : (
                            <div className="h-12 w-12 rounded-lg bg-gray-100 flex-shrink-0" />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-sm text-gray-900 font-medium truncate">{product?.name || 'Article'}</p>
                            {product?.inbound_parcel && (
                              <span className="mr-1 mt-0.5 inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 ring-1 ring-indigo-200">
                                {product.inbound_parcel}
                              </span>
                            )}
                            {item.fulfillment_status === 'delivery_requested' && !item.received_at && (
                              <span className="mt-0.5 inline-block rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-amber-200">
                                Pas encore reçu
                              </span>
                            )}
                            <p className="text-xs text-gray-500">
                              {product?.brand?.name && <span>{product.brand.name} · </span>}
                              Réf. {itemRef(item)}
                              {product?.source_reference && (
                                <span> · Fourn. <span className="font-mono font-semibold text-gray-800">{product.source_reference}</span></span>
                              )}
                              {product?.condition && <span> · État {product.condition}</span>}
                            </p>
                            {item.entrupy_requested && (
                              <div className="mt-1 flex items-center gap-1.5">
                                <EntrupyCertBadge
                                  itemId={item.id}
                                  productName={product?.name || 'Article'}
                                  status={item.entrupy_status}
                                  certUrl={item.entrupy_cert_url}
                                  onSaved={onGenerated}
                                />
                                <button
                                  type="button"
                                  onClick={() => handleCancelEntrupy(item.id)}
                                  disabled={cancellingEntrupyId === item.id}
                                  title="Retirer le certificat Entrupy (remboursé en crédit sur le solde, garde l'article)"
                                  className="p-0.5 text-gray-400 hover:text-red-600 disabled:opacity-50"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1">
                              <span className="text-xs font-medium text-gray-700">{item.line_total.toFixed(2)} €</span>
                              {item.product_id && (
                                <button
                                  type="button"
                                  onClick={() => setViewingProductId(item.product_id)}
                                  className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 hover:underline"
                                >
                                  <Eye className="h-3 w-3" /> Voir la fiche
                                </button>
                              )}
                              {onCancelItem && (
                                <button
                                  type="button"
                                  onClick={() => onCancelItem(item.id)}
                                  title="Annuler cet article (non reçu) et le rembourser"
                                  className="inline-flex items-center gap-1 text-xs text-red-600 hover:text-red-800 hover:underline"
                                >
                                  <PackageX className="h-3 w-3" /> Annuler
                                </button>
                              )}
                              {onRevertItem && (
                                <button
                                  type="button"
                                  onClick={() => onRevertItem(item.id)}
                                  disabled={revertingItemId === item.id}
                                  title="Article pas encore reçu : le retirer de cette demande et le remettre en attente"
                                  className="inline-flex items-center gap-1 text-xs text-amber-600 hover:text-amber-800 hover:underline disabled:opacity-50"
                                >
                                  <Undo2 className="h-3 w-3" /> Remettre en attente
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      {parcels.length > 1 && (
                      <td className="py-2 px-3 text-right align-top w-px whitespace-nowrap">
                        <div className="inline-flex gap-1">
                          {parcels.map((_, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => moveItem(item.id, idx)}
                              className={`px-2 py-1 text-xs rounded border ${
                                current === idx ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-300 hover:border-gray-400'
                              }`}
                            >
                              Colis {idx + 1}
                            </button>
                          ))}
                        </div>
                      </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <button
            type="button"
            onClick={addParcel}
            className="flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900"
          >
            <Plus className="h-4 w-4" /> Ajouter un {parcels.length + 1}e colis
          </button>

          {isPointRelais && (
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
              <label className="block text-xs font-medium text-gray-700 mb-1.5">
                Transporteur
                {(parcelPointNetwork || parcelPointCountry) && (
                  <span className="font-normal text-gray-400">
                    {' — point relais détecté : '}
                    {[parcelPointNetwork, parcelPointCountry].filter(Boolean).join(' · ')}
                  </span>
                )}
              </label>
              <div className="flex gap-1.5">
                {([
                  { value: 'auto', label: 'Automatique' },
                  { value: 'mondial_relay', label: 'Mondial Relay' },
                  { value: 'colissimo', label: 'Colissimo' },
                ] as const).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setCarrierOverride(opt.value)}
                    className={`px-2.5 py-1.5 text-xs rounded-lg border ${
                      carrierOverride === opt.value
                        ? 'bg-gray-900 text-white border-gray-900'
                        : 'bg-white text-gray-600 border-gray-300 hover:border-gray-400'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-gray-400 mt-1.5">
                Pour un point relais hors France aussi, ce choix (ou le réseau du point relais) est respecté : si ce transporteur n'est pas activé pour ce pays sur Sendcloud, aucun bordereau n'est créé et un message l'explique.
              </p>
            </div>
          )}

          {phoneMissing && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
              <label className="block text-xs font-medium text-amber-800 mb-1">
                Numéro de téléphone manquant ou invalide sur le profil du demandeur — requis par Sendcloud (Mondial Relay en particulier)
              </label>
              <input
                type="tel"
                value={phoneOverride}
                onChange={(e) => setPhoneOverride(e.target.value)}
                placeholder="06 12 34 56 78"
                className={`w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:border-gray-400 ${
                  phoneOverride.length > 0 && !isPlausiblePhone(phoneOverride) ? 'border-red-300' : 'border-gray-200'
                }`}
              />
            </div>
          )}

          <button
            onClick={handleGenerate}
            disabled={generating || parcels.every((p) => p.items.length === 0) || (phoneMissing && !isPlausiblePhone(phoneOverride))}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-sm"
          >
            <Truck className="h-4 w-4" />
            {generating ? 'Génération en cours...' : `Générer ${parcels.filter((p) => p.items.length > 0).length > 1 ? 'les étiquettes' : "l'étiquette"}`}
          </button>
        </>
      )}

      {results && stillPendingCount === 0 && (
        <div className="flex items-center gap-2 text-sm text-green-700">
          <CheckCircle className="h-4 w-4" /> Tous les articles de cette demande ont leur étiquette — en attente de dépôt chez le transporteur.
        </div>
      )}

      {viewingProductId && (
        <div className="fixed inset-0 z-[80] bg-white overflow-y-auto">
          <ProductDetail productId={viewingProductId} onBack={() => setViewingProductId(null)} />
        </div>
      )}
    </div>
  );
};

export default ParcelSplitEditor;
