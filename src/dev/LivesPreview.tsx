// APERÇU LOCAL (développement uniquement, jamais dans le site en ligne) de
// l'écran « Live enchères » avec les ventes Whatnot, sans base ni connexion :
//   http://localhost:5199/?apercu=lives-whatnot[&etat=apres][&associer=<n° commande>][&csv=1]
// Données : supabase/tests/lives_whatnot/.local/preview.json (ignoré par Git),
// produit par make-preview.mjs avec la vraie migration 0322 en base locale.
import React, { useEffect, useMemo, useState } from 'react';
import { LiveAuctionPage } from '../components/products/LiveAuctionPage';
import type { LivesApi, LiveProduct, LiveTotals, MatchCandidate, SaleFigure } from '../services/livesWhatnotApi';

interface Snapshot {
  products: LiveProduct[];
  totals: LiveTotals[];
  figures: SaleFigure[];
  candidates: Record<string, MatchCandidate[]>;
  searchable: MatchCandidate[];
}
interface PreviewData {
  csvText: string;
  before: Snapshot;
  after: Snapshot;
}

const readOnly = async () => {
  throw new Error('Aperçu local : rien n’est enregistré.');
};

const makeApi = (snap: Snapshot): LivesApi => ({
  preview: true,
  listLiveProducts: async () => snap.products,
  liveTotals: async () => snap.totals,
  salesFigures: async () => snap.figures,
  candidates: async (saleId, search) => {
    if (!search) return snap.candidates[saleId] ?? [];
    const s = search.toLowerCase();
    return snap.searchable.filter((c) => [c.reference, c.name, c.brand_name].some((v) => (v ?? '').toLowerCase().includes(s)));
  },
  link: readOnly,
  unlink: readOnly,
  setFeeVatMode: readOnly,
  importCsv: readOnly,
  knownOrderIds: async () => [],
  markSold: readOnly,
});

export const LivesPreview: React.FC = () => {
  const params = new URLSearchParams(window.location.search);
  const [data, setData] = useState<PreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/supabase/tests/lives_whatnot/.local/preview.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`preview.json introuvable (${r.status}) : lancer make-preview.mjs`))))
      .then(setData)
      .catch((e) => setError(String(e.message ?? e)));
  }, []);

  const snap = data ? (params.get('etat') === 'apres' ? data.after : data.before) : null;
  const api = useMemo(() => (snap ? makeApi(snap) : null), [snap]);

  if (error) return <p className="p-6 text-red-600">{error}</p>;
  if (!api || !data) return <p className="p-6 text-gray-500">Chargement de l’aperçu…</p>;
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-amber-100 text-amber-900 text-xs text-center py-1">
        Aperçu local (données de test calculées hors production) — {params.get('etat') === 'apres' ? 'après l’association de démonstration LV #23 → OZ-LV-655' : 'après import du CSV du 17/12'}
      </div>
      <div className="max-w-7xl mx-auto">
        <LiveAuctionPage
          api={api}
          onView={() => {}}
          previewMatchOrderRef={params.get('associer') ?? undefined}
          previewCsvText={params.get('csv') ? data.csvText : undefined}
        />
      </div>
    </div>
  );
};

export default LivesPreview;
