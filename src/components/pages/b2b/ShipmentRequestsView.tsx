import React, { useEffect, useMemo, useState } from 'react';
import { Card, CardContent } from '../../ui/Card';
import { Badge } from '../../ui/Badge';
import { useAdminAuth } from '../../../hooks/useAdminAuth';
import { useAdminShipments, AdminShipment } from '../../../hooks/useAdminShipments';
import { useSendcloudSync } from '../../../hooks/useSendcloudSync';
import { supabase } from '../../../lib/supabase';
import { ShipmentDetailModal } from './ShipmentDetailModal';
import { AlertCircle, Truck, Eye, CheckCircle, RefreshCw, Package, Search, X } from 'lucide-react';

// Insensible aux accents et à la casse — même pattern que B2BOrders.tsx.
const DIACRITICS_REGEX = new RegExp('[\u0300-\u036f]', 'g');
const normalizeSearch = (value: string): string =>
  value.normalize('NFD').replace(DIACRITICS_REGEX, '').toLowerCase().trim();

// Tout ce qu'on peut vouloir retrouver dans une demande : demandeur,
// entreprise, adresse / point relais, articles (nom, marque, références),
// n° de commande et n° de suivi.
const shipmentHaystack = (s: AdminShipment): string => {
  const pp = (s.parcel_point || {}) as Record<string, unknown>;
  const items = [...s.pendingItems, ...s.shippedItems];
  return normalizeSearch([
    s.requester.fullName, s.requester.email, s.requester.phone, s.companyName,
    s.requester.city, s.requester.postalCode,
    pp.name, pp.city, pp.zipCode,
    ...items.flatMap((i) => [i.product?.name, i.product?.brand?.name, i.product?.b2b_reference, i.product?.reference, i.product?.product_code, i.order?.order_number]),
    ...s.parcels.map((p) => p.tracking_number),
  ].filter(Boolean).join(' '));
};

/** Transporteur d'une demande : réseau du point relais choisi, ou domicile. */
type CarrierFilter = 'all' | 'mondial_relay' | 'colissimo' | 'domicile';
const carrierOf = (s: AdminShipment): Exclude<CarrierFilter, 'all'> => {
  if (s.delivery_type === 'domicile') return 'domicile';
  const network = String(((s.parcel_point || {}) as Record<string, unknown>).network || '').toLowerCase();
  return network.includes('mondial') ? 'mondial_relay' : 'colissimo';
};
const CARRIER_FILTERS: { id: CarrierFilter; label: string }[] = [
  { id: 'all', label: 'Tous' },
  { id: 'mondial_relay', label: 'Mondial Relay' },
  { id: 'colissimo', label: 'Colissimo' },
  { id: 'domicile', label: 'Domicile' },
];

/** Articles d'une demande pas encore reçus à l'atelier (colis fournisseur en route). */
const unreceivedCount = (s: AdminShipment) =>
  s.pendingItems.filter((i) => i.fulfillment_status === 'delivery_requested' && !i.received_at).length;
type ReceptionFilter = 'all' | 'complete' | 'incomplete';

/** Colis fournisseurs (0328) des articles restant à expédier : libellé → nombre. */
const NO_PARCEL = 'Sans colis';
const parcelMix = (s: AdminShipment): Map<string, number> => {
  const mix = new Map<string, number>();
  for (const i of s.pendingItems) {
    const k = i.product?.inbound_parcel || NO_PARCEL;
    mix.set(k, (mix.get(k) || 0) + 1);
  }
  return mix;
};
/** '' : pas de filtre · 'mix' : plusieurs colis · sinon « uniquement ce colis ». */
const parcelMatches = (s: AdminShipment, f: string) => {
  if (!f) return true;
  const keys = [...parcelMix(s).keys()];
  return f === '__mix' ? keys.length > 1 : keys.length === 1 && keys[0] === f;
};

const statusBadge = (status: AdminShipment['status']) => {
  if (status === 'preparing') return <Badge variant="warning">En préparation</Badge>;
  if (status === 'in_transit') return <Badge variant="info">Expédié / En transit</Badge>;
  if (status === 'delivered') return <Badge variant="successStrong">Livré</Badge>;
  return <Badge variant="info">Livraison demandée</Badge>;
};

type Tab = 'requested' | 'preparing' | 'in_transit' | 'delivered';

const TAB_CONFIG: Record<Tab, { label: string; emptyTitle: string; emptyIcon: React.ReactNode }> = {
  requested: {
    label: 'En attente',
    emptyTitle: 'Aucune demande de livraison en attente.',
    emptyIcon: <Truck className="h-10 w-10 text-gray-300 mx-auto mb-3" />,
  },
  preparing: {
    label: 'En préparation',
    emptyTitle: 'Aucun bordereau en attente de dépôt chez le transporteur.',
    emptyIcon: <Package className="h-10 w-10 text-gray-300 mx-auto mb-3" />,
  },
  in_transit: {
    label: 'Expédiées / En transit',
    emptyTitle: 'Aucun colis en transit pour le moment.',
    emptyIcon: <Truck className="h-10 w-10 text-gray-300 mx-auto mb-3" />,
  },
  delivered: {
    label: 'Livrées',
    emptyTitle: 'Aucune livraison confirmée pour le moment.',
    emptyIcon: <CheckCircle className="h-10 w-10 text-gray-300 mx-auto mb-3" />,
  },
};

export const ShipmentRequestsView: React.FC = () => {
  const { isAdmin } = useAdminAuth();
  const [tab, setTab] = useState<Tab>('requested');

  // Un hook par statut plutôt qu'un seul filtré dynamiquement : chaque onglet
  // a besoin de son propre compteur affiché EN PERMANENCE (pas seulement
  // celui actif), donc les 4 listes doivent être chargées en parallèle.
  const requestedData = useAdminShipments(isAdmin, ['requested']);
  const preparingData = useAdminShipments(isAdmin, ['preparing']);
  const inTransitData = useAdminShipments(isAdmin, ['in_transit']);
  const deliveredData = useAdminShipments(isAdmin, ['delivered']);

  // Articles retirés d'une demande (pas encore reçus) puis reçus depuis :
  // demande id → nombre d'articles à remettre. La demande apparaît aussi
  // dans « En attente » pour ces articles seuls, sans quitter son onglet.
  const [toRestore, setToRestore] = useState<Record<string, number>>({});
  const [restoreTick, setRestoreTick] = useState(0);
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    supabase
      .from('order_items')
      .select('removed_from_shipment_id')
      .not('removed_from_shipment_id', 'is', null)
      .in('fulfillment_status', ['received', 'ready_to_ship'])
      .is('shipment_id', null)
      .eq('status', 'active')
      .then(({ data }) => {
        if (cancelled) return;
        const counts: Record<string, number> = {};
        for (const r of (data || []) as { removed_from_shipment_id: string }[]) {
          counts[r.removed_from_shipment_id] = (counts[r.removed_from_shipment_id] || 0) + 1;
        }
        setToRestore(counts);
      });
    return () => { cancelled = true; };
  }, [isAdmin, restoreTick]);

  // Une demande en partie expédiée/livrée qui a encore du travail reste
  // visible dans « En attente » : articles sans bordereau, ou bordereau
  // généré pas encore remis au transporteur.
  const dataByTab = useMemo(() => {
    const needsLabel = (s: AdminShipment) => s.pendingItems.length > 0;
    const unsentLabel = (s: AdminShipment) => s.parcels.some((p) => p.status === 'label_created');
    const advanced = [...inTransitData.shipments, ...deliveredData.shipments];
    const done = (s: AdminShipment) => !needsLabel(s) && !unsentLabel(s);
    const restoreOnly = [...preparingData.shipments, ...advanced].filter((s) => toRestore[s.id] && !(advanced.includes(s) && !done(s)));
    const withList = (base: ReturnType<typeof useAdminShipments>, shipments: AdminShipment[], extraLoading = false) => ({
      ...base,
      shipments,
      loading: base.loading || extraLoading,
    });
    const advancedLoading = inTransitData.loading || deliveredData.loading;
    return {
      requested: withList(requestedData, [...requestedData.shipments, ...advanced.filter((s) => !done(s)), ...restoreOnly], advancedLoading || preparingData.loading),
      preparing: preparingData,
      in_transit: withList(inTransitData, inTransitData.shipments.filter(done)),
      delivered: withList(deliveredData, deliveredData.shipments.filter(done)),
    } as Record<Tab, ReturnType<typeof useAdminShipments>>;
  }, [requestedData, preparingData, inTransitData, deliveredData, toRestore]);
  const { shipments: tabShipments, loading, error } = dataByTab[tab];
  const [search, setSearch] = useState('');
  const [carrier, setCarrier] = useState<CarrierFilter>('all');
  const [reception, setReception] = useState<ReceptionFilter>('all');
  const [parcelFilter, setParcelFilter] = useState('');
  const receptionOk = (s: AdminShipment) =>
    tab !== 'requested' || reception === 'all' || (reception === 'complete' ? unreceivedCount(s) === 0 : unreceivedCount(s) > 0);
  const matches = (s: AdminShipment, query: string) =>
    (carrier === 'all' || carrierOf(s) === carrier) && receptionOk(s) && (tab !== 'requested' || parcelMatches(s, parcelFilter)) && (!query || shipmentHaystack(s).includes(query));
  const shipments = useMemo(() => {
    const query = normalizeSearch(search);
    return tabShipments.filter((s) => matches(s, query));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabShipments, search, carrier, reception, parcelFilter, tab]);
  // Pendant une recherche, chaque onglet affiche son nombre de résultats —
  // permet de voir tout de suite dans quel onglet se trouve la demande.
  const countFor = (t: Tab) => {
    const query = normalizeSearch(search);
    const list = dataByTab[t].shipments;
    return query || carrier !== 'all' || (t === 'requested' && (reception !== 'all' || parcelFilter !== '')) ? list.filter((s) => matches(s, query)).length : list.length;
  };

  const refreshAll = () => {
    requestedData.refresh();
    preparingData.refresh();
    inTransitData.refresh();
    deliveredData.refresh();
    setRestoreTick((t) => t + 1);
  };

  const { sync: syncSendcloud } = useSendcloudSync();
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncProgress, setSyncProgress] = useState<{ checked: number; updated: number } | null>(null);

  const handleSyncAll = async () => {
    setSyncError(null);
    setSyncProgress(null);
    setSyncing(true);
    // Sans shipmentId : balaie tout l'arriéré, en plusieurs appels internes
    // tant que le serveur signale qu'il en reste (voir useSendcloudSync) —
    // reste un seul clic côté admin même sur un gros arriéré.
    const result = await syncSendcloud(undefined, setSyncProgress);
    setSyncing(false);
    refreshAll();
    if (!result.success) {
      setSyncError(result.error || 'Impossible de contacter Sendcloud');
      return;
    }
    if (result.incomplete) {
      setSyncError(`Arriéré important : ${result.checked} colis vérifiés (${result.updated} mis à jour), relance encore pour continuer.`);
    }
  };

  const [viewingId, setViewingId] = useState<string | null>(null);
  // Snapshot indépendant de la liste filtrée par onglet : dès qu'un shipment
  // change de statut (nouvelle étiquette, prise en charge, livraison...), il
  // quitte l'onglet où il était affiché — sans ce snapshot, la modale se
  // refermerait brutalement en pleine confirmation de succès (bug signalé :
  // la demande "disparaît" et devient introuvable). On garde la dernière
  // version connue affichée, et on la met à jour dès qu'une donnée plus
  // fraîche est dispo (dans n'importe lequel des 4 onglets).
  const [viewingSnapshot, setViewingSnapshot] = useState<AdminShipment | null>(null);

  useEffect(() => {
    if (!viewingId) return;
    const fresh = requestedData.shipments.find((s) => s.id === viewingId)
      || preparingData.shipments.find((s) => s.id === viewingId)
      || inTransitData.shipments.find((s) => s.id === viewingId)
      || deliveredData.shipments.find((s) => s.id === viewingId);
    if (fresh) setViewingSnapshot(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedData.shipments, preparingData.shipments, inTransitData.shipments, deliveredData.shipments, viewingId]);

  const openShipment = (shipment: AdminShipment) => {
    setViewingId(shipment.id);
    setViewingSnapshot(shipment);
  };
  const closeShipment = () => {
    setViewingId(null);
    setViewingSnapshot(null);
  };

  const handleGenerated = () => {
    // Une action (génération d'étiquette, scission de colis...) peut faire
    // changer le statut du shipment : il change d'onglet — on rafraîchit les
    // 4 listes, jamais seulement celle de l'onglet actif.
    refreshAll();
  };

  return (
    <div className="p-4 md:p-6">
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h3 className="text-lg font-semibold text-gray-900">Demandes de livraison</h3>
          <p className="text-sm text-gray-500">{loading ? 'Chargement...' : `${tabShipments.length} demande${tabShipments.length > 1 ? 's' : ''}`}</p>
        </div>
        <button
          onClick={handleSyncAll}
          disabled={syncing}
          title="Interroge Sendcloud pour rafraîchir le statut réel de tous les colis en cours"
          className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
          {syncing
            ? syncProgress
              ? `Actualisation... (${syncProgress.checked} vérifiés)`
              : 'Actualisation...'
            : 'Actualiser les statuts Sendcloud'}
        </button>
      </div>

      {syncError && (
        <div className="mb-4 bg-amber-50 border border-amber-200 rounded-lg p-3">
          <p className="text-sm text-amber-800">{syncError}</p>
        </div>
      )}

      <div className="mb-4 flex items-center gap-1 border-b border-gray-100 overflow-x-auto">
        {(Object.keys(TAB_CONFIG) as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap ${
              tab === t ? 'border-gray-900 text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {TAB_CONFIG[t].label} ({dataByTab[t].loading ? '…' : countFor(t)})
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
      <div className="relative w-full max-w-md">
        <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher un nom, une commande, un article, un n° de suivi..."
          className="w-full pl-9 pr-9 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-gray-400 text-sm"
        />
        {search && (
          <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600" title="Effacer">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {CARRIER_FILTERS.map((f) => {
          const count = f.id === 'all' ? tabShipments.length : tabShipments.filter((s) => carrierOf(s) === f.id).length;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setCarrier(f.id)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                carrier === f.id ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
              }`}
            >
              {f.label} <span className={carrier === f.id ? 'text-gray-300' : 'text-gray-400'}>{count}</span>
            </button>
          );
        })}
      </div>
      {tab === 'requested' && (() => {
        const labels = Array.from(new Set(tabShipments.flatMap((s) => [...parcelMix(s).keys()])))
          .filter((l) => l !== NO_PARCEL)
          .sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
        if (labels.length === 0) return null;
        const options = [
          { id: '', label: 'Tous les colis' },
          ...labels.map((l) => ({ id: l, label: `Uniquement ${l}` })),
          { id: '__mix', label: 'Mélange' },
          { id: NO_PARCEL, label: 'Uniquement sans colis' },
        ];
        return (
          <div className="flex w-full flex-wrap gap-1.5">
            {options.map((f) => {
              const count = tabShipments.filter((s) => parcelMatches(s, f.id)).length;
              return (
                <button
                  key={f.id || 'all'}
                  type="button"
                  onClick={() => setParcelFilter(f.id)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    parcelFilter === f.id ? 'border-indigo-700 bg-indigo-700 text-white' : 'border-indigo-200 text-indigo-700 hover:bg-indigo-50'
                  }`}
                >
                  {f.label} <span className={parcelFilter === f.id ? 'text-indigo-200' : 'text-indigo-400'}>{count}</span>
                </button>
              );
            })}
          </div>
        );
      })()}
      {tab === 'requested' && (
        <div className="flex flex-wrap gap-1.5">
          {([
            { id: 'all', label: 'Toutes' },
            { id: 'complete', label: 'Tout reçu' },
            { id: 'incomplete', label: 'Articles pas reçus' },
          ] as { id: ReceptionFilter; label: string }[]).map((f) => {
            const count =
              f.id === 'all'
                ? tabShipments.length
                : tabShipments.filter((s) => (f.id === 'complete' ? unreceivedCount(s) === 0 : unreceivedCount(s) > 0)).length;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setReception(f.id)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  reception === f.id ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                }`}
              >
                {f.label} <span className={reception === f.id ? 'text-gray-300' : 'text-gray-400'}>{count}</span>
              </button>
            );
          })}
        </div>
      )}
      </div>

      {error && (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-lg p-4 flex items-center space-x-3">
          <AlertCircle className="h-5 w-5 text-red-600 flex-shrink-0" />
          <p className="text-sm text-red-700">Erreur : {error}</p>
        </div>
      )}

      {!loading && !error && shipments.length === 0 && (
        <div className="text-center py-16 border border-dashed border-gray-200 rounded-lg">
          {search.trim() ? <Search className="h-10 w-10 text-gray-300 mx-auto mb-3" /> : TAB_CONFIG[tab].emptyIcon}
          <p className="text-sm text-gray-500">
            {search.trim() ? `Aucune demande ne correspond à « ${search.trim()} » dans cet onglet.` : TAB_CONFIG[tab].emptyTitle}
          </p>
        </div>
      )}

      {(shipments.length > 0 || loading) && (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-gray-100">
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm">Demandeur</th>
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm">Demandée le</th>
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm hidden md:table-cell">Articles</th>
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm">Statut</th>
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    [...Array(3)].map((_, i) => (
                      <tr key={`skeleton-${i}`} className="border-b border-gray-50">
                        <td className="py-4 px-4 md:px-6" colSpan={5}>
                          <div className="h-4 w-full bg-gray-100 rounded animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : (
                    shipments.map((shipment) => {
                      const restoreCount = toRestore[shipment.id] || 0;
                      const restoreOnlyRow = tab === 'requested' && restoreCount > 0 && shipment.status !== 'requested' && shipment.pendingItems.length === 0 && !shipment.parcels.some((p) => p.status === 'label_created');
                      const articleCount = restoreOnlyRow
                        ? restoreCount
                        : tab === 'requested' ? shipment.pendingItems.length || shipment.shippedItems.length : shipment.shippedItems.length;
                      return (
                        <tr key={shipment.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                          <td className="py-4 px-4 md:px-6 text-sm">
                            <p className="text-gray-900 font-medium">{shipment.requester.fullName}</p>
                            <p className="text-xs text-gray-500">{shipment.companyName}</p>
                          </td>
                          <td className="py-4 px-4 md:px-6 text-sm text-gray-600">{new Date(shipment.requested_at).toLocaleDateString('fr-FR')}</td>
                          <td className="py-4 px-4 md:px-6 hidden md:table-cell text-sm text-gray-600">
                            {articleCount} pièce{articleCount > 1 ? 's' : ''}
                          </td>
                          <td className="py-4 px-4 md:px-6">
                            {statusBadge(shipment.status)}
                            {tab === 'requested' && [...parcelMix(shipment).keys()].some((k) => k !== NO_PARCEL) && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {[...parcelMix(shipment).entries()].map(([k, n]) => (
                                  <span
                                    key={k}
                                    className={`rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ${k === NO_PARCEL ? 'bg-gray-50 text-gray-600 ring-gray-200' : 'bg-indigo-50 text-indigo-700 ring-indigo-200'}`}
                                  >
                                    {k} ×{n}
                                  </span>
                                ))}
                              </div>
                            )}
                            {tab === 'requested' && unreceivedCount(shipment) > 0 && (
                              <p className="mt-1 text-xs font-medium text-amber-700">
                                {unreceivedCount(shipment)}/{shipment.pendingItems.length} pas encore reçu{unreceivedCount(shipment) > 1 ? 's' : ''}
                              </p>
                            )}
                            {restoreOnlyRow ? (
                              <p className="mt-1 text-xs text-amber-700">
                                {restoreCount > 1 ? `${restoreCount} articles reçus à remettre dans la demande` : 'Article reçu à remettre dans la demande'} (port déjà payé)
                              </p>
                            ) : tab === 'requested' && (shipment.status === 'in_transit' || shipment.status === 'delivered') && (
                              <p className="mt-1 text-xs text-amber-700">
                                {shipment.pendingItems.length > 0 ? 'Reste à expédier (port déjà payé)' : 'Un colis reste à remettre'}
                              </p>
                            )}
                          </td>
                          <td className="py-4 px-4 md:px-6">
                            <button
                              onClick={() => openShipment(shipment)}
                              className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                              title={tab === 'requested' ? 'Traiter la demande' : 'Voir le détail'}
                            >
                              <Eye className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <ShipmentDetailModal
        shipment={viewingSnapshot}
        onClose={closeShipment}
        onGenerated={handleGenerated}
        activeShipments={[...requestedData.shipments, ...preparingData.shipments]}
      />
    </div>
  );
};

export default ShipmentRequestsView;
