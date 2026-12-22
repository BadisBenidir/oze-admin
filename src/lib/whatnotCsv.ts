// Lecture de l'export CSV « commandes » du vendeur Whatnot, côté navigateur :
// aperçu avant import, puis envoi à la base (whatnot_import_orders_csv) des
// SEULES colonnes utiles — jamais le nom ni l'adresse de l'acheteur.
//
// Les heures du CSV sont en UTC (1 h de moins que la facture Whatnot en
// hiver) : elles sont affichées en heure de Paris.

export const WHATNOT_CSV_REQUIRED = ['order id', 'status', 'order date', 'order time', 'listing title', 'gmv'] as const;

/** Colonnes envoyées à la base (les autres restent dans le navigateur). */
export const WHATNOT_CSV_KEPT = [
  'order id',
  'status',
  'order date',
  'order time',
  'listing title',
  'listing description',
  'style',
  'gmv',
  'order currency',
  'buyer address country',
  'platform commission',
  'payment processing fee',
  'sku',
] as const;

/** CSV (RFC 4180 : guillemets, guillemets doublés, retours à la ligne dans un champ). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((v) => v !== '')) rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    header.forEach((h, idx) => {
      obj[h] = (r[idx] ?? '').trim();
    });
    return obj;
  });
}

/** « €18.94 », « 18,94 », « 1,234.50 » → centimes ; null si vide ou illisible. */
export function csvCents(value: string | undefined): number | null {
  let v = (value ?? '').replace(/[€\s]/g, '');
  if (!v) return null;
  if (/^-?\d+,\d+$/.test(v)) v = v.replace(',', '.');
  v = v.replace(/,/g, '');
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

export type CsvStatus = 'pending' | 'paid' | 'completed' | 'cancelled' | 'refunded' | 'failed';

/** Même correspondance que whatnot_csv_order_status (0322). */
export function csvStatus(value: string | undefined): CsvStatus {
  switch ((value ?? '').trim().toLowerCase()) {
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    case 'failed':
      return 'failed';
    case 'refunded':
      return 'refunded';
    case 'completed':
    case 'delivered':
    case 'shipped':
      return 'completed';
    case 'pending':
      return 'pending';
    default:
      return 'paid';
  }
}

/** Date + heure UTC du CSV → instant (null si illisible). */
export function csvInstant(date: string | undefined, time: string | undefined): Date | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return null;
  const t = (time ?? '').trim() || '00:00:00';
  if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) return null;
  const d = new Date(`${date.trim()}T${t.length === 5 ? `${t}:00` : t.padStart(8, '0')}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const parisDateTime = (d: Date) =>
  d.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export interface CsvPreviewLine {
  orderId: string;
  title: string;
  status: CsvStatus;
  active: boolean;
  soldAt: Date | null;
  priceCents: number | null;
  commissionHtCents: number | null;
  processingHtCents: number | null;
  /** Frais Whatnot TTC (HT + 20 % au centime, comme en base). */
  feesTtcCents: number | null;
  country: string | null;
  problem: string | null;
}

export interface CsvPreview {
  missingColumns: string[];
  lines: CsvPreviewLine[];
  /** Lignes prêtes à envoyer (colonnes autorisées uniquement). */
  payload: Record<string, string>[];
  totals: { active: number; cancelled: number; invalid: number; caTtcCents: number; feesTtcCents: number };
}

const tax20 = (c: number | null) => (c === null ? 0 : Math.round((c * 20) / 100));

export function buildCsvPreview(text: string): CsvPreview {
  const rows = parseCsv(text);
  const header = rows.length ? Object.keys(rows[0]) : [];
  const missingColumns = WHATNOT_CSV_REQUIRED.filter((c) => !header.includes(c));
  const lines: CsvPreviewLine[] = [];
  const payload: Record<string, string>[] = [];
  const totals = { active: 0, cancelled: 0, invalid: 0, caTtcCents: 0, feesTtcCents: 0 };
  for (const r of rows) {
    const status = csvStatus(r['status']);
    const active = status === 'pending' || status === 'paid' || status === 'completed';
    const soldAt = csvInstant(r['order date'], r['order time']);
    const priceCents = csvCents(r['gmv']);
    const comm = csvCents(r['platform commission']);
    const proc = csvCents(r['payment processing fee']);
    const fees = comm === null && proc === null ? null : (comm ?? 0) + tax20(comm) + (proc ?? 0) + tax20(proc);
    const orderId = (r['order id'] ?? '').trim();
    const problem = !orderId ? 'n° de commande manquant' : !soldAt ? 'date illisible' : priceCents === null ? 'prix illisible' : null;
    lines.push({
      orderId,
      title: r['listing title'] || 'Vente Whatnot',
      status,
      active,
      soldAt,
      priceCents,
      commissionHtCents: comm,
      processingHtCents: proc,
      feesTtcCents: fees,
      country: (r['buyer address country'] || '').toUpperCase() || null,
      problem,
    });
    if (problem) {
      totals.invalid++;
      continue;
    }
    const kept: Record<string, string> = {};
    for (const k of WHATNOT_CSV_KEPT) if (r[k] !== undefined && r[k] !== '') kept[k] = r[k];
    payload.push(kept);
    if (active) {
      totals.active++;
      totals.caTtcCents += priceCents ?? 0;
      totals.feesTtcCents += fees ?? 0;
    } else totals.cancelled++;
  }
  return { missingColumns, lines, payload, totals };
}
