import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, PackageCheck, PackageX, RefreshCw, Package } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { Badge } from '../../ui/Badge';
import { InboundParcelsPanel, ParcelCandidate } from './InboundParcelsPanel';

type Stage = 'ordered' | 'received' | 'ready_to_ship' | 'delivery_requested' | 'stock';

interface Row {
  id: string;
  /** 'stock' : article pas encore vendu (brouillon, sourcing sur mesure…) — id = id produit. */
  fulfillment_status: Stage;
  received_at?: string | null;
  product_status?: string | null;
  product_snapshot: { name?: string; images?: string[]; main_image_index?: number } | null;
  product: { id?: string; inbound_parcel?: string | null; name: string | null; images: string[] | null; main_image_index: number | null; reference: string | null; b2b_reference: string | null; product_code: string | null; source_reference: string | null; source_platform?: string | null; brand: { name: string } | null } | null;
  order: {
    order_number: string;
    email: string | null;
    reseller: { company_name: string } | null;
    placed_by: { first_name: string | null; last_name: string | null } | null;
  } | null;
}

const STAGE_LABEL: Record<Exclude<Stage, 'stock'>, { label: string; variant: 'warning' | 'info' | 'success' }> = {
  ordered: { label: 'En acheminement', variant: 'warning' },
  received: { label: 'Reçu', variant: 'info' },
  ready_to_ship: { label: 'Prêt à la livraison', variant: 'success' },
  delivery_requested: { label: 'Livraison demandée', variant: 'warning' },
};

// Articles pas encore vendus, qu'on peut marquer reçus à l'atelier (0240).
const STOCK_STATUSES: Record<string, string> = {
  'draft-b2b': 'Brouillon',
  'sourced-b2b': 'Sourcing sur mesure',
  'for-sale-b2b': 'En vente',
  'drop-b2b': 'Drop',
  'reserved-b2b': 'Réservé',
  'instant-b2b': 'Achat immédiat',
  'archived-instant-b2b': 'Achat immédiat archivé',
  'auction-b2b': 'Enchère',
  cadeau: 'Cadeau',
};

// Statuts hors de cette page, pour expliquer une recherche introuvable.
const OTHER_STATUS_LABEL: Record<string, string> = {
  'sold-b2b': 'Vendu B2B',
  'sold-online': 'Vendu en ligne',
  'sold-auction': 'Vendu aux enchères',
  'sold-display': 'Vendu (vitrine)',
  'sold-other-platform': 'Vendu sur une autre plateforme',
  'for-sale-online': 'En vente sur le site public',
  'cadeau-livre': 'Cadeau livré',
  archived: 'Archivé',
  draft: 'Brouillon (site public)',
};
const FULFILLMENT_LABEL: Record<string, string> = {
  label_created: 'étiquette créée',
  shipped: 'expédié',
  delivered: 'livré',
};

interface Elsewhere {
  term: string;
  name: string;
  reference: string | null;
  status: string;
  fulfillment: string | null;
}

/** Déjà fait : prêt à la livraison, ou reçu (livraison demandée / pas encore vendu). */
const isDone = (r: Row) =>
  r.fulfillment_status === 'ready_to_ship' ||
  ((r.fulfillment_status === 'delivery_requested' || r.fulfillment_status === 'stock') && !!r.received_at);
/** Ligne seulement à marquer reçue (pas de passage en « prêt »). */
const receiveOnly = (r: Row) => r.fulfillment_status === 'delivery_requested' || r.fulfillment_status === 'stock';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Références sans séparateurs : « 89436193 » trouve « 894-36193 » (Aucnet),
// « oze b2b 5740 » trouve « OZE-B2B-2026-5740 »…
/** Arrivage = fournisseur + jour de réception : sépare deux colis pointés reçus. */
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });
const arrivalKey = (r: Row) => (r.received_at ? `${r.product?.source_platform || 'Autre'}|${dayKey(r.received_at)}` : null);
const arrivalLabel = (key: string) => {
  const [platform, day] = key.split('|');
  return `${platform} · reçu le ${new Date(`${day}T12:00:00`).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}`;
};

const compact = (s: string) => s.replace(/[\s./_-]+/g, '');
/** La recherche (déjà normalisée) est dans le texte, avec ou sans séparateurs. */
const hasTerm = (hay: string, t: string) => hay.includes(t) || (compact(t).length >= 4 && compact(hay).includes(compact(t)));

/**
 * Onglet « Prêt à la livraison » : tous les articles B2B pas encore prêts
 * (en acheminement ou reçus), recherche par article / référence / acheteur /
 * commande, et passage direct en « prêt à la livraison », un par un ou en
 * sélection multiple. Un article encore « en acheminement » est d'abord
 * marqué reçu (admin_mark_items_received), puis prêt
 * (admin_mark_items_ready_to_ship) — mêmes RPC que la Vue Réception.
 */
export const ReadyToShipManager: React.FC = () => {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'todo' | 'ready'>('todo');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<Elsewhere[]>([]);
  const [arrival, setArrival] = useState<string | null>(null);
  const [parcel, setParcel] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { data, error: fetchError } = await supabase
      .from('order_items')
      .select(
        'id, fulfillment_status, received_at, product_snapshot, ' +
          'product:products(id, inbound_parcel, name, images, main_image_index, reference, b2b_reference, product_code, source_reference, source_platform, brand:brands(name)), ' +
          'order:orders!inner(order_number, email, order_channel, reseller:resellers(company_name), placed_by:profiles!placed_by_profile_id(first_name, last_name))'
      )
      .eq('status', 'active')
      .eq('order.order_channel', 'b2b')
      .in('fulfillment_status', ['ordered', 'received', 'ready_to_ship', 'delivery_requested'])
      .order('created_at', { ascending: false })
      .limit(3000);
    // Articles pas encore vendus (brouillon, sourcing sur mesure, en vente…).
    const { data: stock, error: stockError } = await supabase
      .from('products')
      .select('id, status, received_at, inbound_parcel, name, images, main_image_index, reference, b2b_reference, product_code, source_reference, source_platform, brand:brands(name)')
      .in('status', Object.keys(STOCK_STATUSES))
      .order('created_at', { ascending: false })
      .limit(3000);
    const firstError = fetchError || stockError;
    if (firstError) setError(firstError.message);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const stockRows: Row[] = ((stock || []) as any[]).map((prod) => ({
      id: prod.id,
      fulfillment_status: 'stock',
      received_at: prod.received_at,
      product_status: prod.status,
      product_snapshot: null,
      product: prod,
      order: null,
    }));
    setRows([...(((data || []) as unknown) as Row[]), ...stockRows]);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Une recherche par ligne : une liste de références collée affiche tous
  // les articles correspondant à au moins une ligne.
  const terms = useMemo(
    () => Array.from(new Set(query.split(/[\n\r\t;]+/).map((t) => norm(t.trim())).filter(Boolean))),
    [query]
  );

  const haystackOf = (r: Row) => {
      const buyer = r.order?.placed_by ? `${r.order.placed_by.first_name || ''} ${r.order.placed_by.last_name || ''}` : '';
      const haystack = [
        r.product?.name || r.product_snapshot?.name,
        r.product?.brand?.name,
        r.product?.b2b_reference,
        r.product?.reference,
        r.product?.product_code,
        r.product?.source_reference,
        r.order?.order_number,
        r.order?.email,
        r.order?.reseller?.company_name,
        buyer,
      ]
        .filter(Boolean)
        .join(' ');
      return norm(haystack);
  };

  const inCurrentTab = (r: Row) =>
    (!parcel || r.product?.inbound_parcel === parcel) &&
    (filter === 'todo' ? !isDone(r) : isDone(r) && (!arrival || arrivalKey(r) === arrival));

  // Recherche : les articles de l'onglet, puis ceux trouvés dans l'autre
  // onglet (ex. déjà prêts), et les recherches introuvables partout.
  const { visible, inOtherTab, notFound } = useMemo(() => {
    const inTab = rows.filter(inCurrentTab);
    if (terms.length === 0) return { visible: inTab, inOtherTab: [] as string[], notFound: [] as string[] };
    const hay = new Map(rows.map((r) => [r.id, haystackOf(r)]));
    const matches = (r: Row) => terms.some((t) => hasTerm(hay.get(r.id)!, t));
    const matchedHere = inTab.filter(matches);
    const matchedOther = rows.filter((r) => !inCurrentTab(r) && matches(r));
    const other: string[] = [];
    const missing: string[] = [];
    if (terms.length > 1) {
      for (const t of terms) {
        if (inTab.some((r) => hasTerm(hay.get(r.id)!, t))) continue;
        if (matchedOther.some((r) => hasTerm(hay.get(r.id)!, t))) other.push(t);
        else missing.push(t);
      }
    }
    return { visible: [...matchedHere, ...matchedOther], inOtherTab: other, notFound: missing };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, terms, filter, arrival, parcel]);

  // Recherches sans aucun article sur cette page : on cherche le produit
  // partout pour dire où il est (déjà livré, vendu en ligne, archivé…).
  const unmatched = useMemo(() => {
    if (terms.length === 0) return [] as string[];
    const hay = rows.map(haystackOf);
    return terms.filter((t) => !hay.some((h) => hasTerm(h, t))).slice(0, 10);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, terms]);

  useEffect(() => {
    if (unmatched.length === 0) {
      setElsewhere([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const found: Elsewhere[] = [];
      for (const term of unmatched) {
        const clean = term.replace(/[,()%*]/g, '').trim();
        if (clean.length < 3) continue;
        // Référence Aucnet tapée sans tiret : 89436193 → 894-36193.
        const patterns = [clean, ...(/^\d{8}$/.test(clean) ? [`${clean.slice(0, 3)}-${clean.slice(3)}`] : [])];
        const or = patterns
          .flatMap((p) => ['source_reference', 'b2b_reference', 'reference', 'product_code', 'name'].map((c) => `${c}.ilike.%${p}%`))
          .join(',');
        const { data } = await supabase
          .from('products')
          .select('name, status, source_reference, b2b_reference, order_items(fulfillment_status, status, created_at)')
          .or(or)
          .limit(3);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const p of (data || []) as any[]) {
          const items = ((p.order_items || []) as { fulfillment_status: string; status: string; created_at: string }[])
            .filter((i) => i.status === 'active')
            .sort((a, b) => b.created_at.localeCompare(a.created_at));
          found.push({
            term,
            name: p.name,
            reference: p.source_reference || p.b2b_reference,
            status: p.status,
            fulfillment: items[0]?.fulfillment_status ?? null,
          });
        }
      }
      if (!cancelled) setElsewhere(found);
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [unmatched]);

  const todoCount = rows.filter((r) => !isDone(r)).length;
  const readyCount = rows.length - todoCount;
  const selectable = true;
  const canSelect = (r: Row) => inCurrentTab(r);
  // Arrivages déjà pointés reçus (onglet « Déjà prêts »), les plus récents d'abord.
  const arrivals = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const k = isDone(r) ? arrivalKey(r) : null;
      if (k) counts.set(k, (counts.get(k) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[0].split('|')[1].localeCompare(a[0].split('|')[1]) || b[1] - a[1]).slice(0, 12);
  }, [rows]);
  const selectableVisible = visible.filter(canSelect);
  const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every((r) => selected.has(r.id));

  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (allVisibleSelected) selectableVisible.forEach((r) => next.delete(r.id));
      else selectableVisible.forEach((r) => next.add(r.id));
      return next;
    });

  // Réception pointée trop tôt (colis pas encore arrivé) : retour « en
  // acheminement » ; livraison déjà demandée → reste dans la demande, marquée
  // non reçue (admin_unmark_received, 0327).
  const unmarkReceived = async (selectedIds: string[]) => {
    if (selectedIds.length === 0) return;
    const n = selectedIds.length;
    if (
      !window.confirm(
        `${n} article${n > 1 ? 's' : ''} pas encore reçu${n > 1 ? 's' : ''} ? ` +
          "Ils repasseront « en acheminement » (le revendeur ne pourra plus en demander la livraison). " +
          'Si la livraison est déjà demandée, ils restent dans la demande, marqués « pas reçu ».'
      )
    )
      return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const picked = rows.filter((r) => selectedIds.includes(r.id));
    const { data, error: rpcError } = await supabase.rpc('admin_unmark_received', {
      p_item_ids: picked.filter((r) => r.fulfillment_status !== 'stock').map((r) => r.id),
      p_product_ids: picked.filter((r) => r.fulfillment_status === 'stock').map((r) => r.id),
    });
    setBusy(false);
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    const transit = Number(data?.back_to_transit || 0);
    const requested = Number(data?.requested_unreceived || 0);
    const parts = [
      transit > 0 ? `${transit} remis en acheminement` : '',
      requested > 0 ? `${requested} marqué${requested > 1 ? 's' : ''} « pas reçu » dans leur demande de livraison` : '',
    ].filter(Boolean);
    setNotice(parts.length ? `${parts.join(' · ')}.` : 'Réception annulée.');
    setSelected(new Set());
    await load();
  };

  const markReady = async (selectedIds: string[]) => {
    if (selectedIds.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const picked = rows.filter((r) => selectedIds.includes(r.id));
    // Livraison déjà demandée / pas encore vendu : on note seulement la réception (0299).
    const receiveItems = picked.filter((r) => r.fulfillment_status === 'delivery_requested').map((r) => r.id);
    const receiveProducts = picked.filter((r) => r.fulfillment_status === 'stock').map((r) => r.id);
    const receivedCount = receiveItems.length + receiveProducts.length;
    const plural = (n: number) => (n > 1 ? 's' : '');
    if (receivedCount > 0) {
      const { error: recError } = await supabase.rpc('admin_mark_received_any', {
        p_item_ids: receiveItems,
        p_product_ids: receiveProducts,
      });
      if (recError) {
        setBusy(false);
        setError(recError.message);
        return;
      }
    }
    const ids = picked.filter((r) => !receiveOnly(r)).map((r) => r.id);
    if (ids.length === 0) {
      setBusy(false);
      setNotice(`${receivedCount} article${plural(receivedCount)} marqué${plural(receivedCount)} reçu${plural(receivedCount)}.`);
      setSelected(new Set());
      await load();
      return;
    }
    const ordered = picked.filter((r) => r.fulfillment_status === 'ordered').map((r) => r.id);
    if (ordered.length > 0) {
      const { error: receivedError } = await supabase.rpc('admin_mark_items_received', { p_item_ids: ordered });
      if (receivedError) {
        setBusy(false);
        setError(receivedError.message);
        return;
      }
    }
    const { data, error: readyError } = await supabase.rpc('admin_mark_items_ready_to_ship', { p_item_ids: ids });
    setBusy(false);
    if (readyError) {
      setError(readyError.message);
      return;
    }
    const count = Number(data?.updated_count || 0);
    setNotice(
      `${count} article${plural(count)} passé${plural(count)} prêt${plural(count)} à la livraison` +
        (receivedCount > 0 ? ` · ${receivedCount} marqué${plural(receivedCount)} reçu${plural(receivedCount)}.` : '.')
    );
    setSelected(new Set());
    await load();
  };

  const parcelCandidates = useMemo<ParcelCandidate[]>(
    () =>
      rows
        .filter((r) => r.product?.id)
        .map((r) => ({ productId: r.product!.id!, sourceReference: r.product?.source_reference ?? null, inboundParcel: r.product?.inbound_parcel ?? null })),
    [rows]
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Prêt à la livraison</h2>
          <p className="text-sm text-gray-500">
            Recherchez un article et passez-le prêt à la livraison, seul ou en sélection. Un colis pas encore arrivé ? Dans « Déjà prêts », choisissez son arrivage et annulez la réception.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Actualiser
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[240px] flex-1">
          <Search className="absolute left-3 top-3 h-4 w-4 text-gray-400" />
          <textarea
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            rows={Math.min(Math.max(query.split('\n').length, 1), 8)}
            placeholder="Article, référence, réf. fournisseur, acheteur, commande… — une par ligne pour coller une liste"
            className="w-full resize-y rounded-lg border border-gray-200 bg-white py-2.5 pl-9 pr-3 text-sm focus:border-gray-400 focus:outline-none"
          />
          {terms.length > 1 && (
            <p className="mt-1 text-xs text-gray-500">
              {terms.length} recherches · {visible.length} article{visible.length > 1 ? 's' : ''} trouvé{visible.length > 1 ? 's' : ''}
            </p>
          )}
        </div>
        <div className="flex rounded-lg border border-gray-200 bg-white p-0.5 text-sm">
          <button
            type="button"
            onClick={() => {
              setFilter('todo');
              setSelected(new Set());
            }}
            className={`rounded-md px-3 py-1.5 ${filter === 'todo' ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
          >
            À passer prêt ({todoCount})
          </button>
          <button
            type="button"
            onClick={() => {
              setFilter('ready');
              setSelected(new Set());
            }}
            className={`rounded-md px-3 py-1.5 ${filter === 'ready' ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
          >
            Déjà prêts ({readyCount})
          </button>
        </div>
      </div>

      <InboundParcelsPanel
        candidates={parcelCandidates}
        activeParcel={parcel}
        onSelectParcel={(p) => {
          setParcel(p);
          setSelected(new Set());
        }}
        onChanged={load}
      />

      {filter === 'ready' && arrivals.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-gray-500">Arrivage :</span>
          <button
            type="button"
            onClick={() => setArrival(null)}
            className={`rounded-full border px-3 py-1 text-xs font-medium ${arrival === null ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
          >
            Tous
          </button>
          {arrivals.map(([key, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setArrival(arrival === key ? null : key);
                setSelected(new Set());
              }}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${arrival === key ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
            >
              {arrivalLabel(key)} <span className={arrival === key ? 'text-gray-300' : 'text-gray-400'}>{count}</span>
            </button>
          ))}
        </div>
      )}

      {inOtherTab.length > 0 && (
        <p className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          {filter === 'todo'
            ? `Déjà prêt${inOtherTab.length > 1 ? 's' : ''} / déjà reçu${inOtherTab.length > 1 ? 's' : ''}`
            : `Pas encore prêt${inOtherTab.length > 1 ? 's' : ''}`}{' '}
          ({inOtherTab.length}, affichés dans la liste) : <span className="font-mono">{inOtherTab.join(' · ')}</span>
        </p>
      )}

      {notFound.length > 0 && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Introuvable{notFound.length > 1 ? 's' : ''} ({notFound.length}) : <span className="font-mono">{notFound.join(' · ')}</span>
        </p>
      )}

      {elsewhere.length > 0 && (
        <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
          <p className="mb-1 font-medium">Trouvé ailleurs (pas à réceptionner ici) :</p>
          <ul className="space-y-0.5">
            {elsewhere.map((e, i) => (
              <li key={i}>
                <span className="font-mono text-xs text-gray-500">{e.term}</span> → {e.name}
                {e.reference ? <span className="font-mono text-xs text-gray-500"> ({e.reference})</span> : null} :{' '}
                <strong>{OTHER_STATUS_LABEL[e.status] || STOCK_STATUSES[e.status] || e.status}</strong>
                {e.fulfillment && FULFILLMENT_LABEL[e.fulfillment] ? `, ${FULFILLMENT_LABEL[e.fulfillment]}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      {selectableVisible.length > 0 && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={toggleAll}
            className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            {allVisibleSelected ? 'Tout désélectionner' : `Sélectionner tout (${selectableVisible.length})`}
          </button>
        </div>
      )}

      {selectable && selected.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-2.5 text-sm">
          <span className="text-green-800">
            {selected.size} article{selected.size > 1 ? 's' : ''} sélectionné{selected.size > 1 ? 's' : ''}
          </span>
          <div className="flex gap-2">
            <button type="button" onClick={() => setSelected(new Set())} className="rounded-lg px-3 py-1.5 text-gray-600 hover:bg-white">
              Désélectionner
            </button>
            {filter === 'todo' ? (
              <button
                type="button"
                onClick={() => markReady([...selected])}
                disabled={busy}
                className="flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 font-medium text-white hover:bg-green-700 disabled:opacity-50"
              >
                <PackageCheck className="h-4 w-4" />
                {busy ? 'En cours…' : `Valider la réception (${selected.size})`}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => unmarkReceived([...selected])}
                disabled={busy}
                className="flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700 disabled:opacity-50"
              >
                <PackageX className="h-4 w-4" />
                {busy ? 'En cours…' : `Pas encore reçu (${selected.size})`}
              </button>
            )}
          </div>
        </div>
      )}

      {error && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {notice && <p className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-700">{notice}</p>}

      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        {loading && rows.length === 0 ? (
          <p className="p-6 text-sm text-gray-500">Chargement…</p>
        ) : visible.length === 0 ? (
          <p className="p-6 text-sm text-gray-500">Aucun article{query ? ' ne correspond à la recherche' : ''}.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50 text-left text-xs text-gray-500">
                {selectable && (
                  <th className="w-10 px-4 py-2.5">
                    <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} className="h-4 w-4 rounded border-gray-300" />
                  </th>
                )}
                <th className="px-4 py-2.5 font-medium">Article</th>
                <th className="px-4 py-2.5 font-medium">Réf. fournisseur</th>
                <th className="px-4 py-2.5 font-medium">Acheteur</th>
                <th className="px-4 py-2.5 font-medium">Commande</th>
                <th className="px-4 py-2.5 font-medium">Statut</th>
                {selectable && <th className="px-4 py-2.5" />}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const images = r.product?.images || r.product_snapshot?.images || [];
                const image = images[r.product?.main_image_index ?? r.product_snapshot?.main_image_index ?? 0] || images[0];
                const ref = r.product?.b2b_reference || r.product?.reference || r.product?.product_code;
                const buyer = r.order?.placed_by
                  ? `${r.order.placed_by.first_name || ''} ${r.order.placed_by.last_name || ''}`.trim()
                  : r.order?.email || '—';
                const stage =
                  r.fulfillment_status === 'stock'
                    ? {
                        label: `${STOCK_STATUSES[r.product_status || ''] || 'Pas vendu'}${r.received_at ? ' · reçu' : ''}`,
                        variant: (r.received_at ? 'success' : 'warning') as 'success' | 'warning',
                      }
                    : r.fulfillment_status === 'delivery_requested' && r.received_at
                      ? { label: 'Livraison demandée · reçu', variant: 'success' as const }
                      : STAGE_LABEL[r.fulfillment_status];
                return (
                  <tr
                    key={r.id}
                    className={`border-b border-gray-50 last:border-b-0 hover:bg-gray-50/60 ${inCurrentTab(r) ? '' : 'bg-gray-50/80 opacity-70'}`}
                  >
                    {selectable && (
                      <td className="px-4 py-3">
                        {canSelect(r) && (
                          <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} className="h-4 w-4 rounded border-gray-300" />
                        )}
                      </td>
                    )}
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-100">
                          {image ? <img src={image} alt="" className="h-full w-full object-cover" /> : <Package className="h-4 w-4 text-gray-300" />}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-medium text-gray-900">{r.product?.name || r.product_snapshot?.name || 'Article'}</p>
                          <p className="text-xs text-gray-500">
                            {r.product?.brand?.name && <span>{r.product.brand.name} · </span>}
                            {ref ? `Réf. ${ref}` : ''}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {r.product?.source_reference ? (
                        <span className="rounded-md bg-gray-100 px-2 py-1 font-mono text-sm font-semibold text-gray-900 whitespace-nowrap">
                          {r.product.source_reference}
                        </span>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                      {r.product?.inbound_parcel && (
                        <span className="ml-1.5 rounded-md bg-indigo-50 px-1.5 py-0.5 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200 whitespace-nowrap">
                          {r.product.inbound_parcel}
                        </span>
                      )}
                      {(r.product?.source_platform || r.received_at) && (
                        <p className="mt-1 text-xs text-gray-500 whitespace-nowrap">
                          {r.product?.source_platform || ''}
                          {r.received_at ? `${r.product?.source_platform ? ' · ' : ''}reçu le ${new Date(r.received_at).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}` : ''}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-gray-900">{buyer || '—'}</p>
                      <p className="text-xs text-gray-500">{r.order?.reseller?.company_name}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-600 whitespace-nowrap">{r.order?.order_number}</td>
                    <td className="px-4 py-3">
                      <Badge variant={stage.variant}>{stage.label}</Badge>
                    </td>
                    {selectable && (
                      <td className="px-4 py-3 text-right">
                        {canSelect(r) && filter === 'ready' && (
                          <button
                            type="button"
                            onClick={() => unmarkReceived([r.id])}
                            disabled={busy}
                            title="Colis pas encore arrivé : annuler la réception"
                            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-200 px-2.5 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50"
                          >
                            <PackageX className="h-3.5 w-3.5" /> Pas reçu
                          </button>
                        )}
                        {canSelect(r) && filter === 'todo' && (
                        <button
                          type="button"
                          onClick={() => markReady([r.id])}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-green-200 px-2.5 py-1.5 text-xs font-medium text-green-700 hover:bg-green-50 disabled:opacity-50"
                        >
                          <PackageCheck className="h-3.5 w-3.5" /> {receiveOnly(r) ? 'Marquer reçu' : 'Prêt à la livraison'}
                        </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export default ReadyToShipManager;
