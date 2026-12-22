import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle, Eye, Package, Search, Sparkles, X } from 'lucide-react';
import { euros, parisDate, type LivesApi, type MatchCandidate, type SaleFigure } from '../../../services/livesWhatnotApi';
import { ProductDetail } from '../../pages/ProductDetail';

interface Props {
  api: LivesApi;
  sale: SaleFigure | null;
  onClose: () => void;
  onLinked: (message: string) => void;
}

/**
 * « À associer » : à gauche la vente Whatnot, à droite les sacs « à vendre en
 * live » de la même marque (tous si le titre n'en donne pas), les plus proches
 * du prix payé en premier. Un clic sur « Associer » valide.
 */
export const MatchSaleModal: React.FC<Props> = ({ api, sale, onClose, onLinked }) => {
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<MatchCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Fiche complète du sac (photos, état, description…) ouverte par-dessus,
  // pour vérifier avant d'associer. reload relance la liste à la fermeture
  // (la fiche permet de modifier le sac, son statut a pu changer).
  const [viewing, setViewing] = useState<MatchCandidate | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!sale) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .candidates(sale.sale_id, debounced || undefined)
      .then((rows) => !cancelled && setItems(rows))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [api, sale, debounced, reload]);

  useEffect(() => {
    if (!sale) {
      setSearch('');
      setDebounced('');
      setItems([]);
      setViewing(null);
    }
  }, [sale]);

  // Suggestions : les 3 sacs de la bonne marque au prix prévu le plus proche.
  const suggested = useMemo(
    () => new Set(items.filter((c) => c.brand_match && c.price_gap_cents !== null).slice(0, 3).map((c) => c.product_id)),
    [items]
  );

  if (!sale) return null;
  const brandKnown = items.some((c) => c.brand_match);
  const noPhoto = /article vu en live/i.test(sale.title);

  const link = async (c: MatchCandidate) => {
    setBusy(c.product_id);
    setError(null);
    try {
      await api.link(sale.sale_id, c.product_id);
      setViewing(null);
      onLinked(`« ${sale.title} » associé à ${c.reference ?? c.name} : sac passé en vendu à ${euros(sale.price_ttc_cents)} ✅`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const closeSheet = () => {
    setViewing(null);
    setReload((n) => n + 1);
  };

  if (viewing) {
    return (
      <div className="fixed inset-0 z-[60] bg-gray-50 overflow-y-auto">
        <div className="sticky top-0 z-10 bg-white border-b border-gray-200 shadow-sm">
          <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center gap-3">
            <button onClick={closeSheet} className="flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900">
              <ArrowLeft className="h-4 w-4" /> Retour aux sacs
            </button>
            <div className="flex-1 min-w-0 text-sm text-gray-700 truncate">
              Vente Whatnot : <span className="font-semibold text-gray-900">{sale.title}</span> · {euros(sale.price_ttc_cents)} ·{' '}
              {parisDate(sale.sold_at)}
            </div>
            {error && <p className="w-full sm:w-auto text-sm text-red-700">{error}</p>}
            <button
              onClick={() => link(viewing)}
              disabled={busy !== null}
              className="flex items-center gap-1 px-4 py-2 text-sm text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
            >
              <CheckCircle className="h-4 w-4" />
              {busy === viewing.product_id ? 'Association…' : `Associer ${viewing.reference ?? 'ce sac'}`}
            </button>
          </div>
        </div>
        <ProductDetail productId={viewing.product_id} onBack={closeSheet} backLabel="Retour aux sacs" />
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="fixed inset-0 bg-black bg-opacity-50" onClick={onClose} />
      <div className="flex items-start justify-center min-h-full p-4">
        <div className="relative bg-white rounded-lg shadow-xl w-full max-w-5xl my-6" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between p-4 border-b border-gray-200">
            <h3 className="text-lg font-semibold text-gray-900">Associer une vente Whatnot à un sac</h3>
            <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-[260px_1fr]">
            {/* Vente */}
            <aside className="p-4 border-b md:border-b-0 md:border-r border-gray-200 bg-gray-50">
              <div className="aspect-square w-full rounded-lg bg-white border border-gray-200 flex flex-col items-center justify-center text-gray-400">
                <Package className="h-10 w-10" />
                <p className="mt-2 px-4 text-center text-xs">
                  {noPhoto ? 'Photo Whatnot = logo seulement : choix manuel' : 'Pas de photo dans l’export CSV'}
                </p>
              </div>
              <p className="mt-3 text-lg font-semibold text-gray-900">{sale.title}</p>
              <p className="text-2xl font-bold text-gray-900">{euros(sale.price_ttc_cents)}</p>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between gap-2"><dt className="text-gray-500">Vendu le</dt><dd className="text-gray-900">{parisDate(sale.sold_at)}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-gray-500">Commande</dt><dd className="font-mono text-xs text-gray-900">{sale.order_ref ?? '—'}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-gray-500">Frais Whatnot</dt><dd className="text-gray-900">{euros(sale.whatnot_fees_cost_cents)}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-gray-500">Reste avant coût</dt><dd className="font-semibold text-gray-900">{euros(sale.reste_avant_cout_cents)}</dd></div>
              </dl>
            </aside>

            {/* Sacs */}
            <div className="p-4">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Rechercher par référence (OZ-LV-655), nom ou marque…"
                  className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-400 focus:outline-none"
                />
              </div>
              <p className="mt-2 text-xs text-gray-500">
                {debounced
                  ? 'Tous les sacs encore vendables qui correspondent à la recherche.'
                  : brandKnown
                    ? 'Sacs « à vendre en live » de la même marque, les plus proches du prix payé en premier.'
                    : 'Marque absente du titre : tous les sacs « à vendre en live ».'}
              </p>
              {error && <p className="mt-2 rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-700">{error}</p>}

              <div className="mt-3 max-h-[60vh] overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {loading && <p className="text-sm text-gray-500">Chargement…</p>}
                {!loading && items.length === 0 && <p className="text-sm text-gray-500">Aucun sac trouvé.</p>}
                {items.map((c) => {
                  const profit = c.cost_cents === null ? null : sale.reste_avant_cout_cents - c.cost_cents;
                  return (
                    <div key={c.product_id} className={`rounded-lg border p-3 ${suggested.has(c.product_id) ? 'border-indigo-300 ring-1 ring-indigo-200' : 'border-gray-200'}`}>
                      <button
                        type="button"
                        onClick={() => setViewing(c)}
                        title="Voir la fiche complète (photos, état, description)"
                        className="group w-full flex gap-3 text-left rounded-md hover:bg-gray-50"
                      >
                        <div className="relative h-20 w-20 flex-shrink-0 rounded-md bg-gray-100 overflow-hidden flex items-center justify-center">
                          {c.image ? <img src={c.image} alt={c.name} className="h-full w-full object-cover" /> : <Package className="h-6 w-6 text-gray-400" />}
                          <span className="absolute inset-0 hidden group-hover:flex items-center justify-center bg-black/40 text-white">
                            <Eye className="h-5 w-5" />
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          {suggested.has(c.product_id) && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700">
                              <Sparkles className="h-3 w-3" /> Suggéré
                            </span>
                          )}
                          <p className="font-mono text-xs text-gray-700">{c.reference ?? '—'}</p>
                          <p className="text-sm text-gray-900 line-clamp-2">{c.name}</p>
                          <p className="text-xs text-gray-500">
                            {c.brand_name ?? 'Sans marque'}
                            {c.condition ? ` · État ${c.condition}` : ''}
                          </p>
                          <span className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 group-hover:underline">
                            <Eye className="h-3 w-3" /> Voir la fiche
                          </span>
                        </div>
                      </button>
                      <dl className="mt-2 grid grid-cols-2 gap-x-2 text-xs">
                        <dt className="text-gray-500">Coût</dt>
                        <dd className="text-right text-gray-900">
                          {euros(c.cost_cents)}
                          {c.cost_estimated && c.cost_cents !== null && <span className="text-gray-400"> (estimé)</span>}
                        </dd>
                        <dt className="text-gray-500">Prix prévu</dt>
                        <dd className="text-right text-gray-900">{c.planned_price ? euros(Math.round(c.planned_price * 100)) : '—'}</dd>
                        <dt className="text-gray-500">Bénéfice</dt>
                        <dd className={`text-right font-semibold ${profit === null ? 'text-gray-400' : profit < 0 ? 'text-red-600' : 'text-green-700'}`}>
                          {profit === null ? 'coût manquant' : euros(profit)}
                        </dd>
                      </dl>
                      <button
                        onClick={() => link(c)}
                        disabled={busy !== null}
                        className="mt-2 w-full flex items-center justify-center gap-1 px-2 py-1.5 text-sm text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
                      >
                        <CheckCircle className="h-4 w-4" /> {busy === c.product_id ? 'Association…' : 'Associer ce sac'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
