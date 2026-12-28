import React, { useMemo, useState } from 'react';
import { Boxes, X } from 'lucide-react';
import { supabase } from '../../../lib/supabase';

/** Article candidat : produit + n° fournisseur + colis actuel. */
export interface ParcelCandidate {
  productId: string;
  sourceReference: string | null;
  inboundParcel: string | null;
}

// « 894-36193 », « 894 36193 » et « 89436193 » désignent le même n°.
const refKey = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s./_-]+/g, '');

/**
 * Colis fournisseurs (0328) : on colle la liste des n° fournisseurs d'un colis,
 * on lui donne un nom, et les articles correspondants y sont rattachés
 * (products.inbound_parcel). Les Demandes de livraison se filtrent ensuite
 * par composition : uniquement tel colis, ou mélange.
 */
export const InboundParcelsPanel: React.FC<{
  candidates: ParcelCandidate[];
  activeParcel: string | null;
  onSelectParcel: (label: string | null) => void;
  onChanged: () => Promise<void> | void;
}> = ({ candidates, activeParcel, onSelectParcel, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [refs, setRefs] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: string | null; missing: string[]; error: string | null } | null>(null);

  const parcels = useMemo(() => {
    const counts = new Map<string, Set<string>>();
    for (const c of candidates) {
      if (!c.inboundParcel) continue;
      if (!counts.has(c.inboundParcel)) counts.set(c.inboundParcel, new Set());
      counts.get(c.inboundParcel)!.add(c.productId);
    }
    return [...counts.entries()].map(([name, ids]) => ({ name, count: ids.size })).sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
  }, [candidates]);

  const terms = useMemo(
    () => Array.from(new Set(refs.split(/[\n\r\t;,]+/).map((t) => t.trim()).filter(Boolean))),
    [refs]
  );

  const assign = async () => {
    const name = label.trim();
    if (!name || terms.length === 0 || busy) return;
    const byRef = new Map<string, Set<string>>();
    for (const c of candidates) {
      if (!c.sourceReference) continue;
      const k = refKey(c.sourceReference);
      if (!byRef.has(k)) byRef.set(k, new Set());
      byRef.get(k)!.add(c.productId);
    }
    const ids = new Set<string>();
    const missing: string[] = [];
    for (const t of terms) {
      const found = byRef.get(refKey(t));
      if (found) found.forEach((id) => ids.add(id));
      else missing.push(t);
    }
    // Déjà dans un autre colis : on prévient avant de déplacer.
    const moved = candidates.filter((c) => ids.has(c.productId) && c.inboundParcel && c.inboundParcel !== name);
    if (moved.length > 0) {
      const from = Array.from(new Set(moved.map((c) => c.inboundParcel))).join(', ');
      if (!window.confirm(`${moved.length} article(s) sont déjà dans « ${from} ». Les déplacer dans « ${name} » ?`)) return;
    }
    if (ids.size === 0) {
      setResult({ ok: null, missing, error: 'Aucun n° fournisseur reconnu parmi les articles à livrer.' });
      return;
    }
    setBusy(true);
    const { data, error } = await supabase.rpc('admin_set_inbound_parcel', { p_product_ids: [...ids], p_label: name });
    setBusy(false);
    if (error) {
      setResult({ ok: null, missing, error: error.message });
      return;
    }
    const n = Number(data || 0);
    setResult({ ok: `${n} article${n > 1 ? 's' : ''} rattaché${n > 1 ? 's' : ''} à « ${name} ».`, missing, error: null });
    setRefs('');
    await onChanged();
  };

  const clearParcel = async (name: string) => {
    const ids = Array.from(new Set(candidates.filter((c) => c.inboundParcel === name).map((c) => c.productId)));
    if (!window.confirm(`Vider « ${name} » ? Ses ${ids.length} article(s) ne seront plus rattachés à aucun colis.`)) return;
    setBusy(true);
    const { error } = await supabase.rpc('admin_set_inbound_parcel', { p_product_ids: ids, p_label: null });
    setBusy(false);
    if (error) {
      setResult({ ok: null, missing: [], error: error.message });
      return;
    }
    if (activeParcel === name) onSelectParcel(null);
    await onChanged();
  };

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Boxes className="h-4 w-4 text-gray-500" />
        <span className="text-sm font-medium text-gray-900">Colis fournisseurs</span>
        {parcels.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSelectParcel(null)}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${activeParcel === null ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
            >
              Tous
            </button>
            {parcels.map((p) => (
              <span
                key={p.name}
                className={`inline-flex items-center rounded-full border text-xs font-medium ${activeParcel === p.name ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 text-gray-600'}`}
              >
                <button type="button" onClick={() => onSelectParcel(activeParcel === p.name ? null : p.name)} className="py-1 pl-3 pr-1.5">
                  {p.name} <span className={activeParcel === p.name ? 'text-gray-300' : 'text-gray-400'}>{p.count}</span>
                </button>
                <button type="button" onClick={() => clearParcel(p.name)} disabled={busy} title="Vider ce colis" className="py-1 pr-2 opacity-60 hover:opacity-100">
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="ml-auto rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
        >
          {open ? 'Fermer' : 'Rattacher des articles à un colis'}
        </button>
      </div>

      {open && (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap gap-2">
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              list="inbound-parcel-names"
              placeholder="Nom du colis (ex. Colis 1)"
              className="w-56 rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-gray-400 focus:outline-none"
            />
            <datalist id="inbound-parcel-names">
              {parcels.map((p) => (
                <option key={p.name} value={p.name} />
              ))}
            </datalist>
          </div>
          <textarea
            value={refs}
            onChange={(e) => setRefs(e.target.value)}
            rows={6}
            placeholder={'N° fournisseurs du colis, un par ligne\n894-36193\n894-36201\n…'}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-sm focus:border-gray-400 focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={assign}
              disabled={busy || !label.trim() || terms.length === 0}
              className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-40"
            >
              {busy ? 'En cours…' : `Rattacher ${terms.length || ''} n° à ${label.trim() ? `« ${label.trim()} »` : 'ce colis'}`}
            </button>
            <span className="text-xs text-gray-500">Seuls les articles à livrer (pas encore expédiés) sont rattachés.</span>
          </div>
        </div>
      )}

      {result && (
        <div className="mt-3 space-y-1 text-sm">
          {result.ok && <p className="text-green-700">{result.ok}</p>}
          {result.error && <p className="text-red-700">{result.error}</p>}
          {result.missing.length > 0 && (
            <p className="text-amber-800">
              Introuvable{result.missing.length > 1 ? 's' : ''} ({result.missing.length}) :{' '}
              <span className="font-mono">{result.missing.join(' · ')}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
};
