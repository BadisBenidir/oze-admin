import React from 'react';
import { AlertTriangle, Radio } from 'lucide-react';
import { Card, CardContent } from '../../ui/Card';
import { euros, FEE_VAT_LABEL, parisDate, type FeeVatMode, type LiveTotals } from '../../../services/livesWhatnotApi';

interface Props {
  lives: LiveTotals[];
  onFeeVatModeChange: (liveId: string, mode: FeeVatMode) => void;
  saving: string | null;
}

const Stat: React.FC<{ label: string; value: string; hint?: string; tone?: 'loss' | 'gain' | 'muted' }> = ({ label, value, hint, tone }) => (
  <div>
    <p className="text-xs text-gray-500">{label}</p>
    <p className={`text-sm font-semibold ${tone === 'loss' ? 'text-red-600' : tone === 'gain' ? 'text-green-700' : tone === 'muted' ? 'text-gray-500' : 'text-gray-900'}`}>
      {value}
    </p>
    {hint && <p className="text-[11px] text-gray-400">{hint}</p>}
  </div>
);

/** Un encart par live Whatnot : CA, TVA, frais, versement, coût, bénéfice, marge. */
export const WhatnotLivesPanel: React.FC<Props> = ({ lives, onFeeVatModeChange, saving }) => {
  if (lives.length === 0) return null;
  return (
    <section className="mb-8 space-y-4">
      <div className="flex items-center gap-2">
        <Radio className="h-4 w-4 text-indigo-600" />
        <h4 className="text-sm font-semibold text-gray-900 uppercase tracking-wide">Lives Whatnot</h4>
      </div>
      {lives.map((l) => {
        const profitKnown = l.profit_cents !== null;
        const reste = l.ca_ht_cents - l.whatnot_fees_cost_cents;
        return (
          <Card key={l.live_id}>
            <CardContent className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-gray-900">{l.title}</p>
                  <p className="text-xs text-gray-500">
                    {parisDate(l.show_date, false)} · {l.sales_count} vente{l.sales_count > 1 ? 's' : ''}
                    {l.cancelled_count > 0 && ` · ${l.cancelled_count} annulée${l.cancelled_count > 1 ? 's' : ''} (hors totaux)`}
                  </p>
                </div>
                <label className="flex items-center gap-2 text-xs text-gray-600">
                  TVA sur les frais Whatnot
                  <select
                    value={l.fee_vat_mode}
                    disabled={saving === l.live_id}
                    onChange={(e) => onFeeVatModeChange(l.live_id, e.target.value as FeeVatMode)}
                    className="px-2 py-1 border border-gray-200 rounded-md text-xs focus:border-gray-400 focus:outline-none"
                    title={FEE_VAT_LABEL[l.fee_vat_mode]}
                  >
                    <option value="a_confirmer">À confirmer (non déduite)</option>
                    <option value="oui">Oui, récupérable</option>
                    <option value="non">Non récupérable</option>
                  </select>
                </label>
              </div>

              <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-x-4 gap-y-3">
                <Stat label="CA TTC" value={euros(l.ca_ttc_cents)} />
                <Stat label="CA HT" value={euros(l.ca_ht_cents)} />
                <Stat label="TVA collectée" value={euros(l.tva_collectee_cents)} />
                <Stat
                  label={l.fee_vat_mode === 'oui' ? 'Frais Whatnot HT' : 'Frais Whatnot TTC'}
                  value={euros(l.whatnot_fees_cost_cents)}
                  hint={l.fees_estimated_count > 0 ? `${l.fees_estimated_count} estimé${l.fees_estimated_count > 1 ? 's' : ''}` : 'réels'}
                />
                <Stat label="Versement attendu" value={euros(l.payout_expected_cents)} />
                <Stat label="Reste avant coût" value={euros(reste)} />
                <Stat
                  label="Coût des sacs"
                  value={l.to_match_count >= l.sales_count && l.sales_count > 0 ? '—' : euros(l.cost_cents)}
                  hint={
                    l.to_match_count > 0
                      ? `${l.to_match_count} vente${l.to_match_count > 1 ? 's' : ''} sans sac`
                      : l.cost_estimated_count > 0
                        ? 'transport/douane estimés'
                        : undefined
                  }
                  tone={l.to_match_count > 0 ? 'muted' : undefined}
                />
                <Stat
                  label="Bénéfice · marge"
                  value={profitKnown ? `${euros(l.profit_cents)}${l.margin_pct !== null ? ` · ${String(l.margin_pct).replace('.', ',')} %` : ''}` : 'Incomplet'}
                  tone={profitKnown ? ((l.profit_cents ?? 0) < 0 ? 'loss' : 'gain') : 'muted'}
                  hint={profitKnown ? 'marge en % du coût' : `connu : ${euros(l.profit_known_cents)}`}
                />
              </div>

              {(l.to_match_count > 0 || l.incomplete_count > 0 || l.stock_check_count > 0 || l.loss_count > 0) && (
                <div className="mt-3 flex flex-wrap gap-2 text-xs">
                  {l.to_match_count > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-amber-800">
                      <AlertTriangle className="h-3 w-3" /> {l.to_match_count} vente{l.to_match_count > 1 ? 's' : ''} à associer : bénéfice incomplet
                    </span>
                  )}
                  {l.loss_count > 0 && (
                    <span className="rounded-full bg-red-50 border border-red-200 px-2 py-0.5 text-red-700">
                      {l.loss_count} vente{l.loss_count > 1 ? 's' : ''} à perte
                    </span>
                  )}
                  {l.stock_check_count > 0 && (
                    <span className="rounded-full bg-orange-50 border border-orange-200 px-2 py-0.5 text-orange-800">
                      {l.stock_check_count} annulation{l.stock_check_count > 1 ? 's' : ''} à vérifier (sac resté « vendu »)
                    </span>
                  )}
                </div>
              )}
              {l.fee_vat_mode === 'a_confirmer' && (
                <p className="mt-2 text-[11px] text-gray-400">
                  TVA sur les frais à confirmer : elle n’est pas déduite de la TVA à mettre de côté et elle est comptée comme un coût.
                </p>
              )}
            </CardContent>
          </Card>
        );
      })}
    </section>
  );
};
