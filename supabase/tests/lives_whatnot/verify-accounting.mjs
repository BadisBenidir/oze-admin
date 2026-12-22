// Contrôle LOCAL de la comptabilité avant la mise en ligne de 0322 (aucune
// production) : les VRAIS calculs de l'admin (src/utils/accountingCalc.ts,
// chargés par Vite) sur des données de test, à 5 étapes :
//   S0 avant migration (ancienne lecture des ventes live)
//   S1 après migration, rien importé
//   S2 après import du CSV du 17/12
//   S3 après association des 17 ventes à 17 sacs (local uniquement)
//   S4 après « Annuler l'association » d'une vente
//
//   PGLITE_DIR=<…> node supabase/tests/lives_whatnot/verify-accounting.mjs <export.csv>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const pgliteEntry = process.env.PGLITE_DIR
  ? pathToFileURL(path.join(process.env.PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href
  : '@electric-sql/pglite';
const { PGlite } = await import(pgliteEntry);
const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);

// Base locale démarrée AVANT le faux « window » (sinon PGlite se croit dans un navigateur).
const db = new PGlite();
await db.waitReady;
// Le client Supabase de l'admin est chargé mais jamais appelé.
globalThis.window = globalThis.window ?? { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: { href: 'http://localhost/', hash: '', search: '' }, addEventListener: () => {}, removeEventListener: () => {} };
const vite = await createServer({ root: repo, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
const calc = await vite.ssrLoadModule('/src/utils/accountingCalc.ts');
const { buildCsvPreview } = await vite.ssrLoadModule('/src/lib/whatnotCsv.ts');

const csvText = fs.readFileSync(process.argv[2], 'utf8');
const products = JSON.parse(fs.readFileSync(path.join(here, '.local/products.json'), 'utf8'));
// Réglages TVA de la production (vat_settings).
const VAT = { regime: 'reel', liability_start_at: '2026-05-19T22:00:00Z', vat_start_at: '2026-11-06T19:11:00Z', vat_rate: 20, advances_vat_on_receipt: false };
const ADMIN = '00000000-0000-0000-0000-00000000a001';

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
await db.exec(fs.readFileSync(path.join(repo, 'supabase/tests/lives_whatnot/stubs.sql'), 'utf8'));
await db.exec(`insert into public.profiles (id, role) values ('${ADMIN}', 'admin')`);
await q(`select set_config('request.jwt.claim.sub', $1, false)`, [ADMIN]);
const brands = new Map(products.filter((p) => p.brand_id).map((p) => [p.brand_id, p.brand_name]));
for (const [id, name] of brands) await q(`insert into public.brands (id, name) values ($1, $2)`, [id, name]);
for (const p of products) {
  await q(`insert into public.products (id, name, brand_id, purchase_price, sale_price, status, reference, condition, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [p.id, p.name, p.brand_id, p.purchase_price, p.sale_price, p.status, p.reference, p.condition, p.created_at]);
}
// 27 anciennes ventes archivées (le 11/11) + 1 vente live saisie à la main en
// novembre (« Marquer comme vendu », non archivée) : cas de l'ancienne lecture.
await db.exec(`
  insert into public.products (name, purchase_price, sale_price, status, reference, sale_archived_at)
  select 'Archivée ' || g, 40, 70, 'sold-auction', 'OZ-ARC-' || g, '2026-11-11 19:05:00+01' from generate_series(1, 27) g;
  insert into public.products (name, purchase_price, sale_price, status, reference) values ('Vente live manuelle', 100, 180, 'sold-auction', 'OZ-MAN-1');
  alter table public.products disable trigger update_products_updated_at;
  update public.products set updated_at = '2026-11-20 21:00:00+01' where reference = 'OZ-MAN-1';
  alter table public.products enable trigger update_products_updated_at;
`);

// Autres canaux (identiques à toutes les étapes) : web, B2B dont enchères B2B (AUC-), abonnements, autres revenus.
const order = (id, channel, at, total, cost, num) => ({
  id, order_number: num ?? id, order_channel: channel, status: 'confirmed', payment_status: 'paid', total_amount: total, shipping_cost: 0,
  created_at: at, email: 'x', customer_name: null, reseller_id: null, company_name: null, requester_name: null,
  order_items: [{ id: `${id}-1`, line_total: total, quantity: 1, status: 'active', product_snapshot: { purchase_price: cost, name: 'Sac' }, product: { brand: { name: 'Louis Vuitton' } } }],
});
const others = {
  orders: [
    order('w-oct', 'web', '2026-10-12T10:00:00Z', 450, 300), order('w-nov', 'web', '2026-11-15T10:00:00Z', 620, 410),
    order('w-dec', 'web', '2026-12-03T10:00:00Z', 380, 250), order('b-nov', 'b2b', '2026-11-20T10:00:00Z', 1500, 1100),
    order('b-dec', 'b2b', '2026-12-10T10:00:00Z', 2100, 1600), order('auc-dec', 'b2b', '2026-12-12T20:00:00Z', 900, 640, 'AUC-0042'),
  ],
  sourcingAdvances: [], pendingAdvances: [], giftRewards: [],
  subscriptionPayments: [{ paid_at: '2026-12-01T09:00:00Z', amount: 89.9, source: 'clients' }],
  subscriptionSources: ['clients'],
  shippingCharges: [{ date: '2026-12-05T12:00:00Z', amount: 35 }],
  deliveryPayments: [], manualRevenues: [],
};

const legacyLiveSales = async () =>
  (await q(`select id::text, name, sale_price::float8, purchase_price::float8, updated_at from public.products where status = 'sold-auction' and sale_archived_at is null`))
    .map((r) => ({ id: r.id, name: r.name, sale_price: r.sale_price, purchase_price: r.purchase_price, brand_name: null, sold_at: new Date(r.updated_at).toISOString() }));
const rpcLiveSales = async () =>
  (await q(`select * from public.accounting_live_sales('2024-12-01'::timestamptz)`))
    .map((r) => ({ id: r.id, name: r.name, sale_price: Number(r.sale_price), purchase_price: r.purchase_price === null ? null : Number(r.purchase_price), brand_name: r.brand_name, sold_at: new Date(r.sold_at).toISOString() }));

const months = ['2026-10', '2026-11', '2026-12'];
const monthRange = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return { start: new Date(y, m - 1, 1), end: new Date(y, m, 0, 23, 59, 59, 999) };
};
const r2 = (n) => Math.round(n * 100) / 100;
function measure(liveSales) {
  const data = { ...others, liveSales };
  const ht = calc.toHtData(data, VAT);
  const globalData = { ...ht, liveSales: [], vatSales: ht.vatSales.filter((s) => s.source !== 'live') }; // = Accounting.tsx
  const out = {};
  for (const ym of months) {
    const range = monthRange(ym);
    const g = calc.computeGlobalTotals(globalData, range);
    const lives = calc.computeLiveTotals(ht.liveSales, range);
    const livesTtc = calc.computeLiveTotals(data.liveSales, range);
    out[ym] = {
      dashboardGlobal_CA_HT: r2(g.global.revenue), dashboardGlobal_marge: r2(g.global.margin), web_HT: r2(g.web.revenue), b2b_dont_encheres_HT: r2(g.b2b.revenue),
      ongletLives_CA_TTC: r2(livesTtc.revenue), ongletLives_CA_HT: r2(lives.revenue), ongletLives_cout: r2(lives.cogs), ongletLives_ventes: lives.count,
      TVA_collectee_totale: r2(calc.computeVatCollected(ht.vatSales, range)), TVA_collectee_lives: r2(calc.computeVatCollected(ht.vatSales.filter((s) => s.source === 'live'), range)),
    };
  }
  out.ytd = calc.computeYtdRevenue(data, VAT, new Date('2026-12-22T12:00:00Z'));
  out.ytd = { ht: r2(out.ytd.ht), ttc: r2(out.ytd.ttc), tva: r2(out.ytd.vatCollected) };
  return out;
}

const states = {};
states.S0 = measure(await legacyLiveSales());
await db.exec(fs.readFileSync(path.join(repo, 'supabase/migrations/0322_lives_whatnot.sql'), 'utf8'));
await q(`select set_config('request.jwt.claim.sub', $1, false)`, [ADMIN]);
states.S1 = measure(await rpcLiveSales());
await q(`select public.whatnot_import_orders_csv($1::jsonb)`, [JSON.stringify(buildCsvPreview(csvText).payload)]);
states.S2 = measure(await rpcLiveSales());
const sales = await q(`select id from public.live_sales where status in ('pending','paid','completed') order by sold_at`);
const bags = await q(`select id from public.products where status = 'for-auction-live' order by reference limit ${sales.length}`);
for (let i = 0; i < sales.length; i++) await q(`select public.live_sale_link($1, $2)`, [sales[i].id, bags[i].id]);
states.S3 = measure(await rpcLiveSales());
await q(`select public.live_sale_unlink($1)`, [sales[0].id]);
states.S4 = measure(await rpcLiveSales());
const legacyRowsInRpc = (await q(`select count(*)::int n from public.accounting_live_sales(null) where source = 'legacy'`))[0].n;
await vite.close();

// ---------------------------------------------------------------------------
const checks = [];
const check = (label, ok, detail = '') => checks.push(`${ok ? '  OK   ' : '  ÉCART'} ${label}${detail ? ` — ${detail}` : ''}`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const diff = (a, b, k, ym) => r2(b[ym][k] - a[ym][k]);

check('S1 = S0 : la migration seule ne change aucun total (tous mois, tous onglets)', same(states.S0, states.S1));
check('Décembre, onglet Lives : CA TTC +2 757,00 € après import', diff(states.S1, states.S2, 'ongletLives_CA_TTC', '2026-12') === 2757, `+${diff(states.S1, states.S2, 'ongletLives_CA_TTC', '2026-12')}`);
check('Décembre, onglet Lives : CA HT +2 297,52 €', diff(states.S1, states.S2, 'ongletLives_CA_HT', '2026-12') === 2297.52, `+${diff(states.S1, states.S2, 'ongletLives_CA_HT', '2026-12')}`);
check('Décembre, TVA collectée +459,48 €', diff(states.S1, states.S2, 'TVA_collectee_totale', '2026-12') === 459.48, `+${diff(states.S1, states.S2, 'TVA_collectee_totale', '2026-12')}`);
check('Décembre : 17 ventes live de plus', diff(states.S1, states.S2, 'ongletLives_ventes', '2026-12') === 17);
for (const k of ['ongletLives_CA_TTC', 'ongletLives_CA_HT', 'TVA_collectee_totale', 'ongletLives_ventes']) {
  check(`Après association des 17 ventes : ${k} inchangé (compté une seule fois)`, states.S3['2026-12'][k] === states.S2['2026-12'][k], `${states.S2['2026-12'][k]} → ${states.S3['2026-12'][k]}`);
  check(`Après « Annuler l'association » : ${k} inchangé`, states.S4['2026-12'][k] === states.S3['2026-12'][k], `${states.S3['2026-12'][k]} → ${states.S4['2026-12'][k]}`);
}
check('Sacs associés : jamais recomptés comme ancienne vente « vendu en live »', legacyRowsInRpc === 1, `${legacyRowsInRpc} ancienne vente comptée (la vente manuelle de novembre)`);
for (const ym of ['2026-10', '2026-11']) check(`${ym} : identique à toutes les étapes`, [states.S1, states.S2, states.S3, states.S4].every((s) => same(s[ym], states.S0[ym])));
check('Dashboard Global (hors lives, choix du 14/11) : identique à toutes les étapes', months.every((ym) => [states.S2, states.S3, states.S4].every((s) => s[ym].dashboardGlobal_CA_HT === states.S0[ym].dashboardGlobal_CA_HT && s[ym].dashboardGlobal_marge === states.S0[ym].dashboardGlobal_marge)));
check('Web et B2B (dont enchères B2B AUC-) : identiques à toutes les étapes', months.every((ym) => [states.S2, states.S3, states.S4].every((s) => s[ym].web_HT === states.S0[ym].web_HT && s[ym].b2b_dont_encheres_HT === states.S0[ym].b2b_dont_encheres_HT)));
check('CA de l\'année (accueil, hors lives) : identique', [states.S2, states.S3, states.S4].every((s) => s.ytd.ht === states.S0.ytd.ht && s.ytd.ttc === states.S0.ytd.ttc));

console.log('\nContrôle comptable local (vrais calculs de l\'admin, aucune production)\n');
console.log(checks.join('\n'));
console.log('\nDécembre à chaque étape :');
for (const s of ['S0', 'S1', 'S2', 'S3', 'S4']) {
  const d = states[s]['2026-12'];
  console.log(`  ${s}  Lives TTC ${d.ongletLives_CA_TTC}  HT ${d.ongletLives_CA_HT}  coût ${d.ongletLives_cout}  ventes ${d.ongletLives_ventes} | TVA ${d.TVA_collectee_totale} (lives ${d.TVA_collectee_lives}) | Dashboard Global HT ${d.dashboardGlobal_CA_HT} marge ${d.dashboardGlobal_marge}`);
}
process.exit(checks.some((c) => c.includes('ÉCART')) ? 1 : 0);
