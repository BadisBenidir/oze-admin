import React, { useState } from 'react';
import { FileUp, X } from 'lucide-react';
import { buildCsvPreview, parisDateTime, type CsvPreview } from '../../../lib/whatnotCsv';
import { euros, type CsvImportResult, type LivesApi } from '../../../services/livesWhatnotApi';

interface Props {
  api: LivesApi;
  isOpen: boolean;
  onClose: () => void;
  onImported: (result: CsvImportResult) => void;
  /** Aperçu de développement : contenu CSV déjà chargé. */
  initialText?: string;
}

const STATUS_LABEL: Record<string, string> = {
  pending: 'En attente',
  paid: 'Payée',
  completed: 'Terminée',
  cancelled: 'Annulée',
  refunded: 'Remboursée',
  failed: 'Échouée',
};

/** Import de l'export « commandes » Whatnot : aperçu, puis enregistrement. */
export const WhatnotCsvImportModal: React.FC<Props> = ({ api, isOpen, onClose, onImported, initialText }) => {
  const [preview, setPreview] = useState<CsvPreview | null>(() => (initialText ? buildCsvPreview(initialText) : null));
  const [known, setKnown] = useState<Set<string>>(new Set());
  const [fileName, setFileName] = useState<string>(initialText ? 'seller-report.csv' : '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!isOpen) return null;

  const reset = () => {
    setPreview(null);
    setKnown(new Set());
    setFileName('');
    setError(null);
  };

  const onFile = async (file: File | undefined) => {
    reset();
    if (!file) return;
    setFileName(file.name);
    try {
      const p = buildCsvPreview(await file.text());
      if (p.missingColumns.length) {
        setError(`Ce fichier n’est pas un export de commandes Whatnot (colonnes manquantes : ${p.missingColumns.join(', ')}).`);
        return;
      }
      setPreview(p);
      const ids = p.lines.map((l) => l.orderId).filter(Boolean);
      setKnown(new Set(await api.knownOrderIds(ids)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const confirm = async () => {
    if (!preview) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api.importCsv(preview.payload);
      onImported(r);
      reset();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const close = () => {
    if (saving) return;
    reset();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="fixed inset-0 bg-black bg-opacity-50" onClick={close} />
      <div className="flex items-start justify-center min-h-full p-4">
        <div className="relative bg-white rounded-lg shadow-xl w-full max-w-5xl my-6" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between p-4 border-b border-gray-200">
            <h3 className="text-lg font-semibold text-gray-900">Importer les ventes Whatnot (CSV)</h3>
            <button onClick={close} className="p-1 text-gray-400 hover:text-gray-600">
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="p-4 space-y-4">
            <label className="flex items-center gap-3 rounded-lg border-2 border-dashed border-gray-300 p-4 cursor-pointer hover:border-gray-400">
              <FileUp className="h-6 w-6 text-gray-400" />
              <span className="text-sm text-gray-700">
                {fileName || 'Choisir l’export « commandes » téléchargé depuis Whatnot (.csv)'}
              </span>
              <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
            <p className="text-xs text-gray-500">
              Heures converties en heure de Paris. Le nom et l’adresse des acheteurs ne sont pas enregistrés. Une commande déjà
              importée est mise à jour, jamais dupliquée ; tes corrections ne sont pas écrasées.
            </p>
            {error && <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}

            {preview && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm">
                  <div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">Ventes</p><p className="font-semibold">{preview.totals.active}</p></div>
                  <div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">Annulées</p><p className="font-semibold">{preview.totals.cancelled}</p></div>
                  <div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">CA TTC</p><p className="font-semibold">{euros(preview.totals.caTtcCents)}</p></div>
                  <div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">Frais Whatnot TTC</p><p className="font-semibold">{euros(preview.totals.feesTtcCents)}</p></div>
                  <div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">Déjà importées</p><p className="font-semibold">{known.size}</p></div>
                </div>
                <div className="max-h-[45vh] overflow-auto rounded-lg border border-gray-200">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-50 text-xs text-gray-500 sticky top-0">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">Vendu le (Paris)</th>
                        <th className="px-3 py-2 text-left font-medium">Annonce</th>
                        <th className="px-3 py-2 text-left font-medium">Commande</th>
                        <th className="px-3 py-2 text-left font-medium">Statut</th>
                        <th className="px-3 py-2 text-right font-medium">Prix TTC</th>
                        <th className="px-3 py-2 text-right font-medium">Frais TTC</th>
                        <th className="px-3 py-2 text-left font-medium" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {preview.lines.map((l, i) => (
                        <tr key={`${l.orderId}-${i}`} className={l.active ? '' : 'text-gray-400'}>
                          <td className="px-3 py-1.5 whitespace-nowrap">{l.soldAt ? parisDateTime(l.soldAt) : '—'}</td>
                          <td className="px-3 py-1.5">{l.title}</td>
                          <td className="px-3 py-1.5 font-mono text-xs">{l.orderId}</td>
                          <td className="px-3 py-1.5">
                            <span className={l.active ? 'text-gray-700' : 'line-through'}>{STATUS_LABEL[l.status]}</span>
                          </td>
                          <td className="px-3 py-1.5 text-right">{euros(l.priceCents)}</td>
                          <td className="px-3 py-1.5 text-right">{l.active ? euros(l.feesTtcCents) : '—'}</td>
                          <td className="px-3 py-1.5 text-xs">
                            {l.problem ? <span className="text-red-600">{l.problem}</span> : known.has(l.orderId) ? <span className="text-gray-500">déjà importée</span> : <span className="text-green-700">nouvelle</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex justify-end gap-2">
                  <button onClick={close} disabled={saving} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 disabled:opacity-50">
                    Annuler
                  </button>
                  <button
                    onClick={confirm}
                    disabled={saving || api.preview}
                    title={api.preview ? 'Aperçu local : rien n’est enregistré' : undefined}
                    className="px-4 py-2 text-sm text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {saving ? 'Import…' : `Importer ${preview.payload.length} ligne${preview.payload.length > 1 ? 's' : ''}`}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
