import React, { useEffect, useRef, useState } from 'react';
import { X, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Package } from 'lucide-react';
import { ZoomableImage } from '../../ui/ZoomableImage';
import { supabase } from '../../../lib/supabase';

export interface MarketResultRow {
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

interface Detail {
  images: string[];
  reference: string | null;
  description: string | null;
  defects: string | null;
  material: string | null;
  colors: unknown;
  genre: string | null;
  session: string | null;
}

const TXT = {
  fr: {
    soldDate: 'Date de vente', auctionSale: 'Vente aux enchères', model: 'Modèle', brand: 'Marque', category: 'Catégorie',
    reference: 'Référence', material: 'Matière', colors: 'Couleurs', title: 'Détail de la vente', first: 'Première vente',
    prev: 'Vente précédente', next: 'Vente suivante', last: 'Dernière vente', close: 'Fermer', auction: 'Enchère', drop: 'Drop',
    sold: 'Vendu', condition: 'État', startPrice: 'Prix de départ', finalPrice: 'Prix final', remarks: 'Remarques', loading: 'Chargement…',
  },
  en: {
    soldDate: 'Sale date', auctionSale: 'Auction', model: 'Model', brand: 'Brand', category: 'Category',
    reference: 'Reference', material: 'Material', colors: 'Colours', title: 'Sale details', first: 'First sale',
    prev: 'Previous sale', next: 'Next sale', last: 'Last sale', close: 'Close', auction: 'Auction', drop: 'Drop',
    sold: 'Sold', condition: 'Grade', startPrice: 'Starting price', finalPrice: 'Final price', remarks: 'Notes', loading: 'Loading…',
  },
};

const colorsText = (colors: unknown): string | null => {
  if (!Array.isArray(colors) || colors.length === 0) return null;
  return colors.map((c) => (typeof c === 'string' ? c : (c as { name?: string })?.name)).filter(Boolean).join(', ') || null;
};

interface Props {
  /** Page publique /ventes en anglais ; français par défaut (espace pro). */
  lang?: 'fr' | 'en';
  rows: MarketResultRow[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}

/**
 * Fiche d'une vente (façon « market price detail ») : galerie, état, prix de
 * départ / prix final, puis caractéristiques et remarques
 * (get_market_result_detail, 0250). Flèches pour passer à la vente
 * précédente / suivante de la liste filtrée.
 */
export const MarketResultDetail: React.FC<Props> = ({ lang = 'fr', rows, index, onIndexChange, onClose }) => {
  const t = TXT[lang];
  const EUR = (n: number) =>
    lang === 'en'
      ? `€${(Number(n) || 0).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
      : (Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' €';
  const DAY = (iso: string) =>
    new Date(iso).toLocaleDateString(lang === 'en' ? 'en-GB' : 'fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
  const row = rows[index];
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [photo, setPhoto] = useState(0);
  // Photo affichée en plein écran (clic sur la photo principale).
  const [lightbox, setLightbox] = useState(false);
  const imageCount = useRef(0);

  useEffect(() => {
    if (!row) return;
    let cancelled = false;
    setLoading(true);
    setDetail(null);
    setPhoto(0);
    setLightbox(false);
    supabase.rpc('get_market_result_detail', { p_source: row.source, p_id: row.id }).then(({ data }) => {
      if (cancelled) return;
      setDetail((data as Detail) || null);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [row?.id, row?.source]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (lightbox) {
        const n = imageCount.current || 1;
        if (e.key === 'Escape') setLightbox(false);
        if (e.key === 'ArrowRight') setPhoto((p) => (p + 1) % n);
        if (e.key === 'ArrowLeft') setPhoto((p) => (p - 1 + n) % n);
        return;
      }
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && index < rows.length - 1) onIndexChange(index + 1);
      if (e.key === 'ArrowLeft' && index > 0) onIndexChange(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, rows.length, onClose, onIndexChange, lightbox]);

  if (!row) return null;

  const images = (detail?.images?.length ? detail.images : row.image ? [row.image] : []).filter(Boolean);
  const current = images[Math.min(photo, Math.max(images.length - 1, 0))];
  imageCount.current = images.length;
  const isAuction = row.source === 'auction';
  const condition = row.condition?.replace(/^grade\s*/i, '') || '—';
  const remarks = [detail?.description, detail?.defects].filter((t) => t && t.trim()).join('\n');

  const navButton = 'flex h-9 w-9 items-center justify-center rounded-md bg-gray-800 text-white hover:bg-gray-700 disabled:opacity-30';
  const infoRows: [string, React.ReactNode][] = [
    [t.soldDate, DAY(row.sold_at)],
    ...(isAuction && detail?.session ? [[t.auctionSale, detail.session] as [string, React.ReactNode]] : []),
    [t.model, row.title || '—'],
    [t.brand, <span className="uppercase tracking-[0.2em]">{row.brand || '—'}</span>],
    [t.category, row.category || '—'],
    [t.reference, detail?.reference || '—'],
    ...(detail?.material ? [[t.material, detail.material] as [string, React.ReactNode]] : []),
    ...(colorsText(detail?.colors) ? [[t.colors, colorsText(detail?.colors)] as [string, React.ReactNode]] : []),
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-2 sm:p-6" onClick={onClose}>
      <div className="relative w-full max-w-6xl rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-xl bg-gray-100 px-4 py-2.5">
          <h3 className="text-base font-semibold text-gray-900">{t.title}</h3>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => onIndexChange(0)} disabled={index === 0} className={navButton} title={t.first}>
              <ChevronsLeft className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => onIndexChange(index - 1)} disabled={index === 0} className={navButton} title={t.prev}>
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-3 text-sm text-gray-700">
              {index + 1} / {rows.length}
            </span>
            <button type="button" onClick={() => onIndexChange(index + 1)} disabled={index >= rows.length - 1} className={navButton} title={t.next}>
              <ChevronRight className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => onIndexChange(rows.length - 1)} disabled={index >= rows.length - 1} className={navButton} title={t.last}>
              <ChevronsRight className="h-4 w-4" />
            </button>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-200" title={t.close}>
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <div>
            <div className="relative aspect-square overflow-hidden rounded-lg bg-gray-50">
              {current ? (
                <ZoomableImage src={current} alt={row.title || ''} onOpen={() => setLightbox(true)} />
              ) : (
                <div className="flex h-full items-center justify-center">
                  <Package className="h-10 w-10 text-gray-300" />
                </div>
              )}
              {images.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => setPhoto((p) => (p - 1 + images.length) % images.length)}
                    className="absolute left-0 top-1/2 z-10 flex h-14 w-11 -translate-y-1/2 items-center justify-center bg-gray-800/60 text-white hover:bg-gray-800/80"
                  >
                    <ChevronLeft className="h-6 w-6" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPhoto((p) => (p + 1) % images.length)}
                    className="absolute right-0 top-1/2 z-10 flex h-14 w-11 -translate-y-1/2 items-center justify-center bg-gray-800/60 text-white hover:bg-gray-800/80"
                  >
                    <ChevronRight className="h-6 w-6" />
                  </button>
                </>
              )}
            </div>
            {images.length > 1 && (
              <div className="mt-2 grid max-h-48 grid-cols-6 gap-1 overflow-y-auto">
                {images.map((src, i) => (
                  <button
                    key={`${src}-${i}`}
                    type="button"
                    onClick={() => setPhoto(i)}
                    className={`aspect-square overflow-hidden rounded border-2 ${i === photo ? 'border-gray-900' : 'border-transparent'}`}
                  >
                    <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div className="grid grid-cols-3 overflow-hidden rounded-lg border border-gray-200">
              <div className={`px-4 py-2 text-xs font-semibold uppercase tracking-[0.15em] ${isAuction ? 'bg-violet-200 text-violet-900' : 'bg-gray-300 text-gray-900'}`}>{isAuction ? t.auction : t.drop}</div>
              <div className="bg-amber-200 px-4 py-2 text-xs font-semibold uppercase tracking-[0.15em] text-amber-900">{row.category || '—'}</div>
              <div className="bg-rose-200 px-4 py-2 text-xs font-semibold uppercase tracking-[0.15em] text-rose-800">{t.sold}</div>
              <div className="bg-white px-4 py-3">
                <p className="text-[11px] font-medium uppercase tracking-[0.15em] text-gray-500">{t.condition}</p>
                <p className="mt-1 text-2xl font-semibold tracking-tight text-gray-900">{condition}</p>
              </div>
              <div className="border-l border-gray-200 bg-sky-100 px-4 py-3 text-sky-900">
                <p className="text-[11px] font-medium uppercase tracking-[0.15em] opacity-70">{t.startPrice}</p>
                <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{isAuction && row.start_price != null ? EUR(row.start_price) : '—'}</p>
              </div>
              <div className="border-l border-gray-200 bg-indigo-100 px-4 py-3 text-indigo-900">
                <p className="text-[11px] font-medium uppercase tracking-[0.15em] opacity-70">{t.finalPrice}</p>
                <p className="mt-1 text-2xl font-bold tracking-tight tabular-nums">{EUR(row.final_price)}</p>
              </div>
            </div>

            <table className="w-full border-collapse text-sm">
              <tbody>
                {infoRows.map(([label, value]) => (
                  <tr key={label} className="border border-gray-200">
                    <th className="w-40 bg-gray-50 px-3 py-2 text-left font-medium text-gray-600">{label}</th>
                    <td className="px-3 py-2 text-gray-900">{value}</td>
                  </tr>
                ))}
                <tr className="border border-gray-200">
                  <th className="w-40 bg-gray-50 px-3 py-2 text-left align-top font-medium text-gray-600">{t.remarks}</th>
                  <td className="whitespace-pre-line px-3 py-2 text-gray-900">{loading ? t.loading : remarks || '—'}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {lightbox && current && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90"
          onClick={(e) => {
            e.stopPropagation();
            setLightbox(false);
          }}
        >
          <img src={current} alt={row.title || ''} className="max-h-[92vh] max-w-[92vw] select-none object-contain" onClick={(e) => e.stopPropagation()} />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLightbox(false);
            }}
            className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
            title={t.close}
          >
            <X className="h-6 w-6" />
          </button>
          {images.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPhoto((p) => (p - 1 + images.length) % images.length);
                }}
                className="absolute left-4 top-1/2 flex h-14 w-14 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
              >
                <ChevronLeft className="h-8 w-8" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPhoto((p) => (p + 1) % images.length);
                }}
                className="absolute right-4 top-1/2 flex h-14 w-14 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
              >
                <ChevronRight className="h-8 w-8" />
              </button>
              <span className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-white/10 px-3 py-1 text-sm text-white">
                {Math.min(photo, images.length - 1) + 1} / {images.length}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default MarketResultDetail;
