import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Gavel, Rocket, Package, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { MarketResultDetail } from './MarketResultDetail';
import { parseQuery, prepareText, smartMatch, PreparedText } from '../../../utils/smartSearch';

interface MarketResult {
  id: string;
  source: 'auction' | 'drop';
  title: string | null;
  brand: string | null;
  category: string | null;
  condition: string | null;
  image: string | null;
  start_price: number | null;
  final_price: number;
  sold_at: string;
}

type SortKey = 'recent' | 'oldest' | 'price_desc' | 'price_asc' | 'condition_best' | 'condition_worst';

// État affiché (« Grade AB » → « AB ») et rang du meilleur au moins bon :
// grades des enchères (S > SA > A > AB > B > BC > C > D) et états du catalogue.
const conditionLabel = (c: string | null) => (c ? c.replace(/^grade\s*/i, '').trim() : '');
const CONDITION_RANK: Record<string, number> = {
  n: 0, neuf: 0, new: 0, s: 1, sa: 2, a: 3, excellent: 3, ab: 4, 'very-good': 4, b: 5, good: 5, bc: 6, c: 7, cd: 8, d: 9,
};
const conditionRank = (c: string | null) => CONDITION_RANK[conditionLabel(c).toLowerCase()] ?? 50;

const PER_PAGE_OPTIONS = [20, 50, 100];
/** Page publique /ventes en anglais (landing) : seuls les libellés changent ; l'espace pro reste en français. */
export type MarketLang = 'fr' | 'en';
const eurFor = (lang: MarketLang) => (n: number) =>
  lang === 'en'
    ? `€${(Number(n) || 0).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
    : (Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' €';
const dayFor = (lang: MarketLang) => (iso: string) =>
  lang === 'en'
    ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });

const TXT = {
  fr: {
    sales: (n: number) => `${n} vente${n > 1 ? 's' : ''}`,
    first: 'Première page', prev: 'Page précédente', next: 'Page suivante', last: 'Dernière page',
    page: 'Page', show: 'Afficher', perPage: 'par page',
    title: 'Résultats de ventes',
    sub: 'Tous les articles vendus sur la plateforme, en drop ou aux enchères, avec leur prix final.',
    search: 'Rechercher (modèle, marque…)', allCategories: 'Toutes les catégories', allBrands: 'Toutes les marques',
    allSources: 'Drops et enchères', drops: 'Drops', auctions: 'Enchères', allConditions: 'Tous les états', condition: 'État ',
    sort: { recent: 'Plus récentes', oldest: 'Plus anciennes', price_desc: 'Prix décroissant', price_asc: 'Prix croissant', condition_best: 'Meilleur état d\'abord', condition_worst: 'Moins bon état d\'abord' },
    loading: 'Chargement…', none: 'Aucune vente ne correspond à votre recherche.',
    auction: 'Enchère', drop: 'Drop', soldOn: 'Vendu le ', startPrice: 'Prix de départ', finalPrice: 'Prix final',
  },
  en: {
    sales: (n: number) => `${n} sale${n > 1 ? 's' : ''}`,
    first: 'First page', prev: 'Previous page', next: 'Next page', last: 'Last page',
    page: 'Page', show: 'Show', perPage: 'per page',
    title: 'Sales results',
    sub: 'Every item sold on the platform, in drops or at auction, with its final price.',
    search: 'Search (model, brand…)', allCategories: 'All categories', allBrands: 'All brands',
    allSources: 'Drops and auctions', drops: 'Drops', auctions: 'Auctions', allConditions: 'All grades', condition: 'Grade ',
    sort: { recent: 'Most recent', oldest: 'Oldest', price_desc: 'Price: high to low', price_asc: 'Price: low to high', condition_best: 'Best grade first', condition_worst: 'Lowest grade first' },
    loading: 'Loading…', none: 'No sale matches your search.',
    auction: 'Auction', drop: 'Drop', soldOn: 'Sold on ', startPrice: 'Starting price', finalPrice: 'Final price',
  },
};

/**
 * Résultats de ventes : tous les articles vendus sur la plateforme (drops et
 * enchères), avec date, prix payé et prix de départ des enchères
 * (get_market_results, 0248 — aucune donnée acheteur). Filtres catégorie /
 * marque / type, recherche par mot-clé et tri, côté navigateur.
 */
export const MarketResults: React.FC<{ lang?: MarketLang }> = ({ lang = 'fr' }) => {
  const t = TXT[lang];
  const EUR = eurFor(lang);
  const DAY = dayFor(lang);
  const [rows, setRows] = useState<MarketResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [source, setSource] = useState<'' | 'auction' | 'drop'>('');
  const [condition, setCondition] = useState('');
  const [sort, setSort] = useState<SortKey>('recent');
  const [perPage, setPerPage] = useState(20);
  const [page, setPage] = useState(1);
  // Vente ouverte en fiche détaillée : index dans la liste filtrée.
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  // Haut de la page : la zone qui défile est le conteneur de l'app, pas la fenêtre.
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    supabase.rpc('get_market_results').then(({ data, error: rpcError }) => {
      if (rpcError) setError(rpcError.message);
      setRows(((data || []) as MarketResult[]).map((r) => ({ ...r, final_price: Number(r.final_price), start_price: r.start_price != null ? Number(r.start_price) : null })));
      setLoading(false);
    });
  }, []);

  const categories = useMemo(() => Array.from(new Set(rows.map((r) => r.category).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)), [rows]);
  const brands = useMemo(() => Array.from(new Set(rows.map((r) => r.brand?.trim()).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)), [rows]);
  const conditions = useMemo(
    () => Array.from(new Set(rows.map((r) => conditionLabel(r.condition)).filter(Boolean))).sort((a, b) => conditionRank(a) - conditionRank(b) || a.localeCompare(b)),
    [rows]
  );

  // Texte de recherche préparé une fois par vente (recherche intelligente, smartSearch).
  const searchIndex = useMemo(
    () => new Map(rows.map((r) => [r.id, prepareText(`${r.title || ''} ${r.brand || ''} ${r.category || ''} ${r.condition || ''}`)])),
    [rows]
  );

  const filtered = useMemo(() => {
    const units = parseQuery(query);
    const list = rows.filter(
      (r) =>
        (!category || r.category === category) &&
        (!brand || r.brand?.trim() === brand) &&
        (!source || r.source === source) &&
        (!condition || conditionLabel(r.condition) === condition) &&
        (units.length === 0 || smartMatch(units, searchIndex.get(r.id) as PreparedText))
    );
    const byDate = (a: MarketResult, b: MarketResult) => new Date(b.sold_at).getTime() - new Date(a.sold_at).getTime();
    list.sort((a, b) => {
      switch (sort) {
        case 'oldest':
          return -byDate(a, b);
        case 'price_desc':
          return b.final_price - a.final_price;
        case 'price_asc':
          return a.final_price - b.final_price;
        case 'condition_best':
          return conditionRank(a.condition) - conditionRank(b.condition) || byDate(a, b);
        case 'condition_worst':
          return conditionRank(b.condition) - conditionRank(a.condition) || byDate(a, b);
        default:
          return byDate(a, b);
      }
    });
    return list;
  }, [rows, searchIndex, query, category, brand, source, condition, sort]);

  useEffect(() => setPage(1), [query, category, brand, source, condition, sort, perPage]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / perPage));
  const current = Math.min(page, pageCount);
  const pageRows = filtered.slice((current - 1) * perPage, current * perPage);
  const goTo = (n: number) => {
    setPage(Math.min(Math.max(n, 1), pageCount));
    topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const navButton = 'flex h-10 w-10 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40';
  const pager = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-gray-500">
        {t.sales(filtered.length)}
        {filtered.length > 0 && ` · ${(current - 1) * perPage + 1}–${Math.min(current * perPage, filtered.length)}`}
      </p>
      <div className="flex items-center gap-1.5">
        <button type="button" onClick={() => goTo(1)} disabled={current === 1} title={t.first} className={navButton}>
          <ChevronsLeft className="h-4 w-4" />
        </button>
        <button type="button" onClick={() => goTo(current - 1)} disabled={current === 1} title={t.prev} className={navButton}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="px-3 text-sm text-gray-700">
          {t.page} <strong>{current}</strong> / {pageCount}
        </span>
        <button type="button" onClick={() => goTo(current + 1)} disabled={current === pageCount} title={t.next} className={navButton}>
          <ChevronRight className="h-4 w-4" />
        </button>
        <button type="button" onClick={() => goTo(pageCount)} disabled={current === pageCount} title={t.last} className={navButton}>
          <ChevronsRight className="h-4 w-4" />
        </button>
      </div>
      <label className="flex items-center gap-2 text-sm text-gray-600">
        {t.show}
        <select value={perPage} onChange={(e) => setPerPage(Number(e.target.value))} className="rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm focus:border-gray-400 focus:outline-none">
          {PER_PAGE_OPTIONS.map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
        {t.perPage}
      </label>
    </div>
  );

  const selectClass = 'rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-700 focus:border-gray-400 focus:outline-none';

  return (
    <div ref={topRef} className="mx-auto max-w-[1600px] scroll-mt-24 space-y-5 p-4 md:p-6">
      <div>
        <h2 className="text-xl font-semibold text-gray-900">{t.title}</h2>
        <p className="text-sm text-gray-500">{t.sub}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.search}
            className="w-full rounded-lg border border-gray-200 bg-white py-2.5 pl-9 pr-3 text-sm focus:border-gray-400 focus:outline-none"
          />
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)} className={selectClass}>
          <option value="">{t.allCategories}</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select value={brand} onChange={(e) => setBrand(e.target.value)} className={selectClass}>
          <option value="">{t.allBrands}</option>
          {brands.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <select value={source} onChange={(e) => setSource(e.target.value as '' | 'auction' | 'drop')} className={selectClass}>
          <option value="">{t.allSources}</option>
          <option value="drop">{t.drops}</option>
          <option value="auction">{t.auctions}</option>
        </select>
        <select value={condition} onChange={(e) => setCondition(e.target.value)} className={selectClass}>
          <option value="">{t.allConditions}</option>
          {conditions.map((c) => (
            <option key={c} value={c}>{t.condition}{c}</option>
          ))}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className={selectClass}>
          {(Object.keys(t.sort) as SortKey[]).map((k) => (
            <option key={k} value={k}>{t.sort[k]}</option>
          ))}
        </select>
      </div>

      {error && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {loading ? (
        <p className="text-sm text-gray-500">{t.loading}</p>
      ) : (
        <>
          {pager}
          {filtered.length === 0 ? (
            <p className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-500">{t.none}</p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {pageRows.map((r, i) => (
                <div
                  key={r.id}
                  onClick={() => setOpenIndex((current - 1) * perPage + i)}
                  className="flex cursor-pointer flex-col overflow-hidden rounded-xl border border-gray-200 bg-white transition-shadow hover:shadow-md"
                >
                  <div className="relative aspect-square bg-gray-50">
                    {r.image ? (
                      <img src={r.image} alt={r.title || ''} loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <Package className="h-8 w-8 text-gray-300" />
                      </div>
                    )}
                    <span
                      className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-white ${
                        r.source === 'auction' ? 'bg-indigo-600' : 'bg-gray-900'
                      }`}
                    >
                      {r.source === 'auction' ? <Gavel className="h-3 w-3" /> : <Rocket className="h-3 w-3" />}
                      {r.source === 'auction' ? t.auction : t.drop}
                    </span>
                  </div>
                  <div className="flex flex-1 flex-col gap-1.5 p-4 text-sm">
                    <div className="flex justify-between text-gray-500">
                      <span>{t.soldOn}{DAY(r.sold_at)}</span>
                      {r.condition && <span>{t.condition}{r.condition.replace(/^grade\s*/i, '')}</span>}
                    </div>
                    <p className="mt-1 text-center text-base font-semibold uppercase tracking-[0.2em] text-gray-900">{r.brand || '—'}</p>
                    <p className="line-clamp-2 min-h-[2.5rem] text-center text-gray-600">{r.title}</p>
                    <div className="mt-auto grid grid-cols-2 border-t border-gray-100 pt-2">
                      <div>
                        <p className="text-xs uppercase text-gray-400">{t.startPrice}</p>
                        <p className="text-base font-medium text-gray-700">{r.source === 'auction' && r.start_price != null ? EUR(r.start_price) : '—'}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs uppercase text-gray-400">{t.finalPrice}</p>
                        <p className="text-lg font-semibold text-gray-900">{EUR(r.final_price)}</p>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {filtered.length > 0 && pager}
          {openIndex !== null && (
            <MarketResultDetail lang={lang} rows={filtered} index={openIndex} onIndexChange={setOpenIndex} onClose={() => setOpenIndex(null)} />
          )}
        </>
      )}
    </div>
  );
};

export default MarketResults;
