// Accès aux données « Live enchères » + ventes Whatnot (0322).
// Une seule interface pour l'écran réel (Supabase) et l'aperçu local de
// développement (données figées, aucune base) : voir src/dev/LivesPreview.tsx.
import { supabase } from '../lib/supabase';

export type FeeVatMode = 'oui' | 'non' | 'a_confirmer';

export interface LiveProduct {
  id: string;
  name: string;
  reference: string | null;
  barcode: string | null;
  images: string[];
  main_image_index: number;
  sale_price: number;
  purchase_price: number | null;
  status: 'for-auction-live' | 'sold-auction';
  condition: string | null;
  created_at: string;
  brand?: { name: string } | null;
}

/** Ligne de live_sales_figures (montants en centimes). */
export interface SaleFigure {
  sale_id: string;
  live_id: string | null;
  whatnot_order_id: string | null;
  order_ref: string | null;
  sold_at: string;
  title: string;
  sku: string | null;
  status: string;
  active: boolean;
  source: string;
  product_id: string | null;
  product_reference: string | null;
  product_name: string | null;
  price_ttc_cents: number;
  fees_estimated: boolean;
  fee_vat_mode: FeeVatMode;
  cost_cents: number | null;
  cost_estimated: boolean;
  cost_missing: boolean;
  ca_ht_cents: number;
  tva_collectee_cents: number;
  whatnot_fees_ht_cents: number;
  whatnot_fees_tax_cents: number;
  whatnot_fees_cost_cents: number;
  reste_avant_cout_cents: number;
  profit_cents: number | null;
  margin_pct: number | null;
  payout_expected_cents: number;
  loss: boolean;
  stock_check_needed: boolean;
  match_issue: string | null;
}

/** Ligne de live_show_totals (montants en centimes). */
export interface LiveTotals {
  live_id: string;
  whatnot_show_id: string | null;
  title: string;
  show_date: string | null;
  fee_vat_mode: FeeVatMode;
  sales_count: number;
  cancelled_count: number;
  loss_count: number;
  to_match_count: number;
  stock_check_count: number;
  fees_estimated_count: number;
  cost_estimated_count: number;
  incomplete_count: number;
  ca_ttc_cents: number;
  ca_ht_cents: number;
  whatnot_fees_cost_cents: number;
  fees_total_cents: number;
  cost_cents: number;
  profit_cents: number | null;
  profit_known_cents: number;
  margin_pct: number | null;
  tva_collectee_cents: number;
  tva_nette_cents: number;
  payout_expected_cents: number;
}

export interface MatchCandidate {
  product_id: string;
  reference: string | null;
  name: string;
  brand_name: string | null;
  condition: string | null;
  image: string | null;
  status: string;
  planned_price: number | null;
  cost_cents: number | null;
  cost_estimated: boolean;
  brand_match: boolean;
  price_gap_cents: number | null;
}

export interface CsvImportResult {
  rows: number;
  sales_new: number;
  sales_updated: number;
  skipped_invalid: number;
  skipped_before_start: number;
  lives_new: number;
  auto_linked: number;
  cancelled: number;
  to_match: number;
}

export interface LivesApi {
  /** true = aperçu local (aucune écriture). */
  preview: boolean;
  listLiveProducts(): Promise<LiveProduct[]>;
  liveTotals(): Promise<LiveTotals[]>;
  salesFigures(): Promise<SaleFigure[]>;
  candidates(saleId: string, search?: string): Promise<MatchCandidate[]>;
  link(saleId: string, productId: string): Promise<void>;
  unlink(saleId: string): Promise<void>;
  setFeeVatMode(liveId: string, mode: FeeVatMode): Promise<void>;
  importCsv(rows: Record<string, string>[]): Promise<CsvImportResult>;
  knownOrderIds(ids: string[]): Promise<string[]>;
  markSold(productId: string, price: number): Promise<void>;
}

// Les montants bigint arrivent parfois en texte : tout est ramené en nombres.
const NUMERIC_KEYS = /(_cents|_count|margin_pct|planned_price|sale_price|purchase_price)$/;
const toNumbers = <T,>(rows: unknown[]): T[] =>
  (rows || []).map((r) => {
    const o = { ...(r as Record<string, unknown>) };
    for (const k of Object.keys(o)) {
      if (NUMERIC_KEYS.test(k) && o[k] !== null && o[k] !== undefined) o[k] = Number(o[k]);
    }
    return o as T;
  });

const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};

export const supabaseLivesApi: LivesApi = {
  preview: false,
  async listLiveProducts() {
    const { data, error } = await supabase
      .from('products')
      .select('id, name, reference, barcode, images, main_image_index, sale_price, purchase_price, status, condition, created_at, brand:brands(name)')
      .in('status', ['for-auction-live', 'sold-auction'])
      .is('sale_archived_at', null)
      .order('created_at', { ascending: false });
    fail(error);
    return toNumbers<LiveProduct>(data || []);
  },
  async liveTotals() {
    const { data, error } = await supabase.rpc('live_show_totals', { p_live_id: null });
    fail(error);
    return toNumbers<LiveTotals>(data || []);
  },
  async salesFigures() {
    const { data, error } = await supabase.rpc('live_sales_figures', { p_live_id: null });
    fail(error);
    return toNumbers<SaleFigure>(data || []);
  },
  async candidates(saleId, search) {
    const { data, error } = await supabase.rpc('live_match_candidates', { p_sale_id: saleId, p_search: search || null });
    fail(error);
    return toNumbers<MatchCandidate>(data || []);
  },
  async link(saleId, productId) {
    const { error } = await supabase.rpc('live_sale_link', { p_sale_id: saleId, p_product_id: productId });
    fail(error);
  },
  async unlink(saleId) {
    const { error } = await supabase.rpc('live_sale_unlink', { p_sale_id: saleId, p_restore_status: true });
    fail(error);
  },
  async setFeeVatMode(liveId, mode) {
    const { error } = await supabase.rpc('live_show_save', { p: { id: liveId, fee_vat_recoverable: mode } });
    fail(error);
  },
  async importCsv(rows) {
    const { data, error } = await supabase.rpc('whatnot_import_orders_csv', { p_rows: rows });
    fail(error);
    return data as CsvImportResult;
  },
  async knownOrderIds(ids) {
    if (ids.length === 0) return [];
    const { data, error } = await supabase.from('live_sales').select('whatnot_order_id').in('whatnot_order_id', ids);
    fail(error);
    return Array.from(new Set((data || []).map((r: { whatnot_order_id: string }) => r.whatnot_order_id)));
  },
  async markSold(productId, price) {
    const { error } = await supabase.from('products').update({ status: 'sold-auction', sale_price: price }).eq('id', productId);
    fail(error);
  },
};

// ---------------------------------------------------------------------------
// Affichage
// ---------------------------------------------------------------------------
export const euros = (cents: number | null | undefined) =>
  cents === null || cents === undefined
    ? '—'
    : (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

export const parisDate = (iso: string | null | undefined, withTime = true) =>
  iso
    ? new Date(iso).toLocaleString('fr-FR', {
        timeZone: 'Europe/Paris',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
      })
    : '—';

export const FEE_VAT_LABEL: Record<FeeVatMode, string> = {
  oui: 'TVA des frais récupérable',
  non: 'TVA des frais non récupérable',
  a_confirmer: 'TVA des frais à confirmer',
};
