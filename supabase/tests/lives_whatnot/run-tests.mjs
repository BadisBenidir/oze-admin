// Tests Lives Whatnot — HORS PRODUCTION.
// Base Postgres locale en mémoire (PGlite) : schéma minimal (stubs.sql) +
// migration 0322, fausses réponses Whatnot, aucun accès réseau.
//
//   PGLITE_DIR=<dossier contenant node_modules/@electric-sql/pglite> \
//   node supabase/tests/lives_whatnot/run-tests.mjs [chemin/export-whatnot.csv]
//
// Le CSV réel (données d'acheteurs) n'est JAMAIS versionné : il est passé en
// argument ; sans lui, les tests qui en dépendent sont signalés « ignorés ».
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const pgliteEntry = process.env.PGLITE_DIR
  ? pathToFileURL(path.join(process.env.PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href
  : '@electric-sql/pglite';
const { PGlite } = await import(pgliteEntry);
const { buildCsvPreview } = await import(pathToFileURL(path.join(repo, 'src/lib/whatnotCsv.ts')).href);
const core = await import(pathToFileURL(path.join(repo, 'supabase/functions/whatnot-sync/core.ts')).href);
const csvPath = process.argv[2];

const ADMIN = '00000000-0000-0000-0000-00000000a001';
const CUSTOMER = '00000000-0000-0000-0000-00000000c001';
const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');

let passed = 0;
let failed = 0;
let skipped = 0;
const results = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  OK    ${name}`);
  } catch (e) {
    if (e && e.skip) {
      skipped++;
      results.push(`  --    ${name} (ignoré : ${e.message})`);
      return;
    }
    failed++;
    results.push(`  ÉCHEC ${name}\n        ${String(e && e.message ? e.message : e).split('\n').join('\n        ')}`);
  }
}
const skip = (m) => Object.assign(new Error(m), { skip: true });
function eq(actual, expected, label) {
  const a = typeof actual === 'bigint' ? Number(actual) : actual;
  if (a !== expected && !(a != null && expected != null && Number(a) === Number(expected) && typeof expected === 'number')) {
    throw new Error(`${label} : attendu ${JSON.stringify(expected)}, obtenu ${JSON.stringify(a)}`);
  }
}
async function rejects(promise, pattern, label) {
  try {
    await promise;
  } catch (e) {
    if (pattern && !pattern.test(e.message)) throw new Error(`${label} : erreur inattendue « ${e.message} »`);
    return;
  }
  throw new Error(`${label} : aurait dû être refusé`);
}

// ---------------------------------------------------------------------------
const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];
const as = async (who) => db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [who ?? '']);
const asServer = () => as('');
const asAdmin = () => as(ADMIN);
const asCustomer = () => as(CUSTOMER);

await test('Migration 0322 : application, retour arrière, réapplication', async () => {
  await db.exec(read('supabase/tests/lives_whatnot/stubs.sql'));
  await db.exec(read('supabase/migrations/0322_lives_whatnot.sql'));
  await db.exec(read('supabase/rollbacks/0322_lives_whatnot_down.sql'));
  const left = await q(`select tablename from pg_tables where schemaname = 'public' and (tablename like 'live_%' or tablename like 'whatnot_%')`);
  eq(left.length, 0, 'tables restantes après retour arrière');
  await db.exec(read('supabase/migrations/0322_lives_whatnot.sql'));
});

// Jeu de données (imitation de la production).
await db.exec(`
  insert into public.profiles (id, role) values ('${ADMIN}', 'admin'), ('${CUSTOMER}', 'customer');
  insert into public.brands (id, name) values
    ('10000000-0000-0000-0000-000000000001', 'Louis Vuitton'),
    ('10000000-0000-0000-0000-000000000002', 'Céline'),
    ('10000000-0000-0000-0000-000000000003', 'Chanel');
  insert into public.products (id, name, brand_id, purchase_price, sale_price, status, reference, condition, images, sale_archived_at) values
    ('20000000-0000-0000-0000-000000000655', 'LOUIS VUITTON Mini Speedy', '10000000-0000-0000-0000-000000000001', 190.35, 290, 'for-auction-live', 'OZ-LV-655', 'B', '["https://img/655.jpg"]', null),
    ('20000000-0000-0000-0000-000000000654', 'LOUIS VUITTON Turam GM', '10000000-0000-0000-0000-000000000001', 120.00, 180, 'for-auction-live', 'OZ-LV-654', 'AB', '[]', null),
    ('20000000-0000-0000-0000-000000000663', 'LOUIS VUITTON Hampstead PM', '10000000-0000-0000-0000-000000000001', 150.00, 250, 'for-auction-live', 'OZ-LV-663', 'B', '[]', null),
    ('20000000-0000-0000-0000-000000000010', 'CELINE Macadam', '10000000-0000-0000-0000-000000000002', 80.00, 125, 'for-auction-live', 'OZ-CLI-010', 'B', '[]', null),
    ('20000000-0000-0000-0000-000000000100', 'CHANEL Wallet', '10000000-0000-0000-0000-000000000003', 136.00, 250, 'for-auction-live', 'OZ-CHA-100', 'A', '[]', null),
    ('20000000-0000-0000-0000-000000000900', 'LOUIS VUITTON sans prix d''achat', '10000000-0000-0000-0000-000000000001', null, 100, 'for-auction-live', 'OZ-LV-900', 'C', '[]', null),
    ('20000000-0000-0000-0000-000000000901', 'LOUIS VUITTON offert', '10000000-0000-0000-0000-000000000001', 50.00, 0, 'for-auction-live', 'OZ-LV-901', 'C', '[]', null),
    ('20000000-0000-0000-0000-000000000a01', 'Monogram Pochette Porto Monet', '10000000-0000-0000-0000-000000000001', 33.61, 61.07, 'sold-auction', 'OZ-LV-L001', null, '[]', '2026-11-11 19:05:00+01');
`);
const pid = async (ref) => (await one(`select id from public.products where reference = $1`, [ref])).id;
const product = async (ref) => one(`select status, sale_price::float8 as sale_price from public.products where reference = $1`, [ref]);
const fig = async (saleId) => one(`select * from public.live_sales_figures(null) where sale_id = $1`, [saleId]);

// --- API (fausses réponses Whatnot) --------------------------------------
const money = (a) => ({ amount: a, currency: 'EUR' });
const apiOrder = (id, created, items, status = 'completed', show = 'show-A', shipping = '0.00') => ({
  id, status, show_id: show, transaction_type: 'auction', created_at: created, updated_at: created,
  amounts: { subtotal: money(items.reduce((s, i) => s + Number(i.p), 0).toFixed(2)), shipping: money(shipping), total: money((items.reduce((s, i) => s + Number(i.p), 0) + Number(shipping)).toFixed(2)) },
  items: items.map((i, k) => ({ id: `${id}-i${k + 1}`, quantity: 1, unit_price: money(i.p), price_includes_tax: true, purchased_item: { title: i.t, sku: i.sku ?? '' } })),
});
const ingest = async (payload) => {
  await asServer();
  return (await one(`select public.whatnot_ingest($1::jsonb) as r`, [JSON.stringify(payload)])).r;
};
const saleOf = async (order) => one(`select * from public.live_sales where whatnot_order_id = $1 order by whatnot_item_id`, [order]);

await test('Commande 252,00 € (LV #23) — TVA des frais récupérable : 8 montants exacts', async () => {
  await ingest({ shows: [{ id: 'show-A', title: 'Live test API', status: 'ended', scheduled_start_at: '2026-12-20T18:00:00Z' }], orders: [apiOrder('T-1', '2026-12-20T19:00:00Z', [{ p: '252.00', t: 'LV #23' }])] });
  await asServer();
  await db.exec(`update public.live_shows set fee_vat_recoverable = 'oui' where whatnot_show_id = 'show-A'`);
  const f = await fig((await saleOf('T-1')).id);
  eq(f.commission_ht_cents, 1681, 'commission HT');
  eq(f.processing_ht_cents, 635, 'frais de paiement HT');
  eq(f.commission_tax_cents, 336, 'TVA sur commission');
  eq(f.processing_tax_cents, 127, 'TVA sur paiement');
  eq(f.payout_expected_cents, 22421, 'gains nets');
  eq(f.ca_ht_cents, 21000, 'CA HT');
  eq(f.tva_collectee_cents, 4200, 'TVA collectée');
  eq(f.tva_nette_cents, 3737, 'TVA nette');
  eq(f.reste_avant_cout_cents, 18684, 'reste avant coût');
});

await test('Même commande — TVA des frais « non » puis « à confirmer » : 42,00 € / 182,21 €', async () => {
  for (const mode of ['non', 'a_confirmer']) {
    await db.exec(`update public.live_shows set fee_vat_recoverable = '${mode}' where whatnot_show_id = 'show-A'`);
    const f = await fig((await saleOf('T-1')).id);
    eq(f.tva_nette_cents, 4200, `TVA nette (${mode})`);
    eq(f.reste_avant_cout_cents, 18221, `reste (${mode})`);
  }
  await db.exec(`update public.live_shows set fee_vat_recoverable = 'oui' where whatnot_show_id = 'show-A'`);
});

await test('Coût fictif 136 € → bénéfice 50,84 € ; 200 € → perte 13,16 € (en rouge)', async () => {
  const id = (await saleOf('T-1')).id;
  await db.exec(`update public.live_sales set cost_override_cents = 13600 where id = '${id}'`);
  let f = await fig(id);
  eq(f.profit_cents, 5084, 'bénéfice à 136 €');
  eq(f.loss, false, 'pas de perte');
  await db.exec(`update public.live_sales set cost_override_cents = 20000 where id = '${id}'`);
  f = await fig(id);
  eq(f.profit_cents, -1316, 'perte à 200 €');
  eq(f.loss, true, 'perte signalée');
  await db.exec(`update public.live_sales set cost_override_cents = null where id = '${id}'`);
});

await test('Commande de 2 articles : 0,25 € compté une fois, réparti au centime', async () => {
  await ingest({ shows: [], orders: [apiOrder('T-2', '2026-12-20T19:10:00Z', [{ p: '100.00', t: 'LV #30' }, { p: '200.00', t: 'LV #31' }])] });
  const rows = await q(`select f.processing_ht_cents from public.live_sales_figures(null) f join public.live_sales s on s.id = f.sale_id where s.whatnot_order_id = 'T-2' order by s.price_ttc_cents`);
  // 300 € × 2,42 % = 7,26 € + 0,25 € = 7,51 € → 2,50 € / 5,01 €
  eq(rows[0].processing_ht_cents, 250, 'article à 100 €');
  eq(rows[1].processing_ht_cents, 501, 'article à 200 €');
  eq(Number(rows[0].processing_ht_cents) + Number(rows[1].processing_ht_cents), 751, 'total commande');
});

await test('Article offert (0 €) : son coût reste compté', async () => {
  await ingest({ shows: [], orders: [apiOrder('T-3', '2026-12-20T19:20:00Z', [{ p: '0.00', t: 'Cadeau', sku: 'OZ-LV-901' }], 'completed')] });
  const f = await fig((await saleOf('T-3')).id);
  eq(f.product_reference, 'OZ-LV-901', 'associé par SKU');
  eq(f.cost_cents, 5742, 'coût 50 € + 6,36 + 1,06 estimés');
  eq(f.profit_cents, -5742, 'bénéfice = − coût');
  eq(f.cost_estimated, true, 'mention « estimé »');
});

await test('Coût manquant : jamais 0 €, bénéfice « incomplet » + liste', async () => {
  await ingest({ shows: [], orders: [apiOrder('T-4', '2026-12-20T19:30:00Z', [{ p: '150.00', t: 'LV #40', sku: 'OZ-LV-900' }])] });
  const f = await fig((await saleOf('T-4')).id);
  eq(f.cost_missing, true, 'coût manquant');
  eq(f.profit_cents, null, 'bénéfice de la vente');
  const t = await one(`select * from public.live_show_totals(null) where whatnot_show_id = 'show-A'`);
  eq(t.profit_cents, null, 'bénéfice du live');
  eq(t.incomplete_titles.includes('LV #40'), true, 'vente listée');
});

await test('Deux synchronisations : aucun doublon, saisie manuelle conservée', async () => {
  const before = Number((await one(`select count(*) n from public.live_sales`)).n);
  await asAdmin();
  const id = (await saleOf('T-1')).id;
  await one(`select public.live_sale_save($1::jsonb)`, [JSON.stringify({ id, title: 'LV #23 (corrigé)' })]);
  await ingest({ shows: [], orders: [apiOrder('T-1', '2026-12-20T19:00:00Z', [{ p: '252.00', t: 'LV #23' }])] });
  await ingest({ shows: [], orders: [apiOrder('T-1', '2026-12-20T19:00:00Z', [{ p: '252.00', t: 'LV #23' }])] });
  eq(Number((await one(`select count(*) n from public.live_sales`)).n), before, 'nombre de ventes');
  eq((await saleOf('T-1')).title, 'LV #23 (corrigé)', 'titre saisi conservé');
});

await test('Commande annulée après association : le sac reste vendu, « à vérifier »', async () => {
  await ingest({ shows: [], orders: [apiOrder('T-5', '2026-12-20T19:40:00Z', [{ p: '180.00', t: 'LV #41', sku: 'OZ-LV-654' }])] });
  eq((await product('OZ-LV-654')).status, 'sold-auction', 'sac vendu');
  await ingest({ shows: [], orders: [apiOrder('T-5', '2026-12-20T19:40:00Z', [{ p: '180.00', t: 'LV #41', sku: 'OZ-LV-654' }], 'cancelled')] });
  const s = await saleOf('T-5');
  eq(s.status, 'cancelled', 'statut');
  eq(s.stock_check_needed, true, 'à vérifier');
  eq((await product('OZ-LV-654')).status, 'sold-auction', 'pas de retour automatique en stock');
  const f = await fig(s.id);
  eq(f.active, false, 'hors totaux');
});

await test('Commande antérieure au 17/12/2026 : ignorée', async () => {
  const r = await ingest({ shows: [], orders: [apiOrder('T-OLD', '2026-07-10T19:00:00Z', [{ p: '61.07', t: 'LV #1' }])] });
  eq(r.skipped_before_start, 1, 'ignorée');
  eq(await saleOf('T-OLD'), undefined, 'absente');
});

await test('Sac déjà « vendu en live » (ventes archivées) : jamais réassocié', async () => {
  await ingest({ shows: [], orders: [apiOrder('T-6', '2026-12-20T19:50:00Z', [{ p: '61.07', t: 'LV #42', sku: 'OZ-LV-L001' }])] });
  const s = await saleOf('T-6');
  eq(s.product_id, null, 'non associée');
  eq(s.match_issue, 'statut_incompatible:sold-auction', 'raison');
  await asAdmin();
  await rejects(q(`select public.live_sale_link($1, $2)`, [s.id, await pid('OZ-LV-L001')]), /ne peut pas être vendu en live/, 'association manuelle');
});

// --- Faux serveur Whatnot (fonction de synchro) ----------------------------
const TOKEN = 'wn_pat_tk_TEST_SECRET_123';
function fakeWhatnot(routes) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const u = new URL(url);
    const p = u.pathname.replace('/seller-api/rest/v2', '');
    calls.push({ method: init.method, path: p, auth: init.headers.Authorization });
    const h = routes(init.method, p, u.searchParams, init);
    return new Response(JSON.stringify(h.body ?? {}), { status: h.status ?? 200, headers: h.headers ?? {} });
  };
  return { fetchFn, calls };
}
const noSleep = async () => {};

await test('Jeton invalide : message clair, jeton jamais affiché', async () => {
  const fw = fakeWhatnot(() => ({ status: 401, body: { detail: `bad token ${TOKEN}` } }));
  const client = new core.WhatnotClient({ token: TOKEN, fetchFn: fw.fetchFn, sleep: noSleep, minIntervalMs: 0 });
  const r = await core.runSync({ client, rpc: async () => null, state: { full_history_synced_at: null, pending_report_id: null, pending_report_requested_at: null, pending_report_full: false, last_report_at: null, full_report_imported_at: null, import_from: '2026-12-16T23:00:00Z' } });
  eq(r.status, 'error', 'statut');
  eq(/Jeton Whatnot invalide/.test(r.error), true, 'message');
  eq(JSON.stringify(r).includes(TOKEN), false, 'jeton absent du résultat');
});

await test('Lecture seule : tout appel hors liste est refusé avant d\'atteindre Whatnot', async () => {
  const fw = fakeWhatnot(() => ({ body: {} }));
  const client = new core.WhatnotClient({ token: TOKEN, fetchFn: fw.fetchFn, sleep: noSleep, minIntervalMs: 0 });
  await rejects(client.request('POST', '/orders/1/cancel'), /lecture seule/, 'annulation');
  await rejects(client.request('POST', '/shipments'), /lecture seule/, 'étiquette');
  await rejects(client.request('GET', '/products/abc'), /lecture seule/, 'inventaire non demandé');
  eq(fw.calls.length, 0, 'aucun appel parti');
});

await test('Synchro complète sur faux Whatnot : limite 429 respectée, arrêt au 17/12, rapport demandé', async () => {
  let n429 = 0;
  const orders = [
    apiOrder('W-2', '2026-12-18T19:39:32Z', [{ p: '252.00', t: 'LV #23' }], 'pending_fulfillment', 'show-W'),
    apiOrder('W-1', '2026-12-18T18:39:38Z', [{ p: '145.00', t: 'LV #13' }], 'cancelled', 'show-W'),
    apiOrder('W-0', '2026-07-01T10:00:00Z', [{ p: '61.07', t: 'LV #1' }], 'completed', 'show-OLD'),
  ];
  const fw = fakeWhatnot((method, p, sp) => {
    if (p === '/users/me') return { body: { id: 'u', seller_currency: 'EUR' } };
    if (p === '/orders') {
      if (n429++ === 0) return { status: 429, headers: { 'Retry-After': '1' }, body: { type: 'rate-limited' } };
      return sp.get('cursor') ? { body: { data: [orders[2]], next_cursor: null } } : { body: { data: orders.slice(0, 2), next_cursor: 'c2' } };
    }
    const m = p.match(/^\/orders\/([^/]+)\/items$/);
    if (m) return { body: { data: orders.find((o) => o.id === m[1]).items, next_cursor: null } };
    if (p === '/shows/show-W') return { body: { id: 'show-W', title: 'Live du jeudi', status: 'ended', scheduled_start_at: '2026-12-18T17:30:00Z' } };
    if (p === '/shows') return { body: { data: [], next_cursor: null } };
    if (p === '/reports' && method === 'POST') return { body: { id: 'rep-1', status: 'pending' } };
    return { status: 404, body: {} };
  });
  const client = new core.WhatnotClient({ token: TOKEN, fetchFn: fw.fetchFn, sleep: noSleep, minIntervalMs: 0 });
  const rpc = async (fn, args) => {
    await asServer();
    if (fn === 'whatnot_known_orders') return q(`select * from public.whatnot_known_orders($1)`, [args.p_ids]);
    const names = Object.keys(args);
    const sql = `select public.${fn}(${names.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
    const rows = await q(sql, names.map((k) => (typeof args[k] === 'object' && args[k] !== null && !Array.isArray(args[k]) ? JSON.stringify(args[k]) : args[k])));
    return rows[0].r;
  };
  const r = await core.runSync({ client, rpc, state: { full_history_synced_at: null, pending_report_id: null, pending_report_requested_at: null, pending_report_full: false, last_report_at: null, full_report_imported_at: null, import_from: '2026-12-16T23:00:00Z' } });
  eq(r.status, 'ok', `statut (${r.error})`);
  eq(n429 >= 2, true, '429 réessayé');
  eq(fw.calls.some((c) => c.path === '/orders/W-0/items'), false, 'commande de juillet non lue');
  eq(fw.calls.every((c) => c.auth === `Bearer ${TOKEN}`), true, 'jeton envoyé seulement à Whatnot');
  eq(fw.calls.filter((c) => c.method === 'POST').map((c) => c.path).join(','), '/reports', 'seul POST : rapport');
  eq(r.statePatch.pending_report_id, 'rep-1', 'rapport en attente');
  eq((await saleOf('W-2')).status, 'paid', 'vente importée');
  eq((await saleOf('W-1')).status, 'cancelled', 'annulée importée');
  eq(await saleOf('W-0'), undefined, 'juillet absent');
});

// --- Import CSV réel + écran « À associer » --------------------------------
let csvLive = null;
let csvPreview = null;
await test('CSV réel du 17/12 : aperçu (18 lignes, 1 annulée, heures de Paris)', async () => {
  if (!csvPath || !fs.existsSync(csvPath)) throw skip('CSV non fourni');
  csvPreview = buildCsvPreview(fs.readFileSync(csvPath, 'utf8'));
  eq(csvPreview.missingColumns.length, 0, 'colonnes');
  eq(csvPreview.lines.length, 18, 'lignes');
  eq(csvPreview.totals.active, 17, 'ventes');
  eq(csvPreview.totals.cancelled, 1, 'annulée');
  eq(csvPreview.totals.caTtcCents, 275700, 'CA TTC');
  eq(csvPreview.totals.feesTtcCents, 30714, 'frais TTC');
  const lv23 = csvPreview.lines.find((l) => l.orderId === '1659894248');
  eq(lv23.soldAt.toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }), '17/12/2026 20:39:32', 'heure de Paris (UTC + 1 h)');
  eq(JSON.stringify(csvPreview.payload).includes('Penalver'), false, 'nom de l\'acheteur non envoyé');
  eq(JSON.stringify(csvPreview.payload).includes('Mouettes'), false, 'adresse non envoyée');
});

await test('CSV réel : import → contrôle du live du 17/12 (17 ventes, 2 757,00 € …)', async () => {
  if (!csvPreview) throw skip('CSV non fourni');
  await asAdmin();
  const r = (await one(`select public.whatnot_import_orders_csv($1::jsonb) as r`, [JSON.stringify(csvPreview.payload)])).r;
  eq(r.sales_new, 18, 'nouvelles ventes');
  csvLive = r.live_ids[0];
  eq(r.live_ids.length, 1, 'un seul live');
  const t = await one(`select * from public.live_show_totals($1)`, [csvLive]);
  eq(t.fee_vat_mode, 'a_confirmer', 'TVA des frais à confirmer');
  eq(t.sales_count, 17, 'ventes');
  eq(t.cancelled_count, 1, 'annulée');
  eq(t.ca_ttc_cents, 275700, 'CA TTC 2 757,00');
  eq(t.ca_ht_cents, 229752, 'CA HT 2 297,52');
  eq(t.tva_collectee_cents, 45948, 'TVA 459,48');
  eq(t.whatnot_fees_cost_cents, 30714, 'frais TTC 307,14');
  eq(t.payout_expected_cents, 244986, 'versement attendu 2 449,86');
  eq(Number(t.ca_ht_cents) - Number(t.whatnot_fees_cost_cents), 199038, 'reste avant coût 1 990,38');
  eq(t.to_match_count, 17, 'toutes à associer');
  const s13 = await one(`select * from public.live_sales where order_ref = '1659749870'`);
  eq(s13.status, 'cancelled', 'LV #13 annulée');
  eq(s13.raw.csv['buyer address name'], undefined, 'nom non stocké');
  const s23 = await saleOf('1659894248');
  eq(new Date(s23.sold_at).toISOString(), '2026-12-17T19:39:32.000Z', 'date réelle (UTC)');
});

await test('CSV réimporté : aucun doublon ; puis API : reprise des lignes CSV sans doublon', async () => {
  if (!csvPreview) throw skip('CSV non fourni');
  await asAdmin();
  const before = Number((await one(`select count(*) n from public.live_sales`)).n);
  const r = (await one(`select public.whatnot_import_orders_csv($1::jsonb) as r`, [JSON.stringify(csvPreview.payload)])).r;
  eq(r.sales_new, 0, 'aucune nouvelle');
  await ingest({ shows: [{ id: 'show-REAL', title: 'Live jeudi', status: 'ended', scheduled_start_at: '2026-12-17T17:30:00Z' }], orders: [apiOrder('1659894248', '2026-12-17T19:39:32Z', [{ p: '252.00', t: 'LV #23' }], 'pending_fulfillment', 'show-REAL')] });
  eq(Number((await one(`select count(*) n from public.live_sales`)).n), before, 'toujours le même nombre');
  const s = await saleOf('1659894248');
  eq(s.whatnot_item_id, '1659894248-i1', 'n° d\'article repris');
  eq(s.fee_commission_ht_cents, 1681, 'frais réels du CSV conservés');
  eq(Number((await one(`select count(*) n from public.live_shows where (show_date at time zone 'Europe/Paris')::date = '2026-12-17'`)).n), 1, 'un seul live le 17/12');
});

await test('« À associer » : sacs de la même marque, recherche par référence', async () => {
  if (!csvPreview) throw skip('CSV non fourni');
  await asAdmin();
  const lv14 = await saleOf('1659922915');
  const c1 = await q(`select * from public.live_match_candidates($1)`, [lv14.id]);
  eq(c1.length > 0 && c1.every((c) => c.brand_name === 'Louis Vuitton'), true, 'LV #14 → Louis Vuitton seulement');
  eq(c1.some((c) => c.reference === 'OZ-LV-L001'), false, 'ventes archivées exclues');
  const celine = await saleOf('1659821233');
  const c2 = await q(`select * from public.live_match_candidates($1)`, [celine.id]);
  eq(c2.map((c) => c.reference).join(','), 'OZ-CLI-010', 'Céline #5 → Céline');
  const vu1 = await saleOf('1659875640');
  const c3 = await q(`select * from public.live_match_candidates($1)`, [vu1.id]);
  eq(new Set(c3.map((c) => c.brand_name)).size > 1, true, '« Article vu en live #1 » → toutes marques');
  const c4 = await q(`select * from public.live_match_candidates($1, 'OZ-CHA')`, [lv14.id]);
  eq(c4.map((c) => c.reference).join(','), 'OZ-CHA-100', 'recherche par référence (toutes marques)');
  const top = c1[0];
  eq(top.cost_cents != null && top.image !== undefined, true, 'coût et photo fournis');
});

await test('Association en 1 clic : sac vendu au prix réel, coût repris ; annulation : tout revient', async () => {
  if (!csvPreview) throw skip('CSV non fourni');
  await asAdmin();
  const s = await saleOf('1659894248');
  await q(`select public.live_sale_link($1, $2)`, [s.id, await pid('OZ-LV-655')]);
  let p = await product('OZ-LV-655');
  eq(p.status, 'sold-auction', 'sac vendu');
  eq(p.sale_price, 252, 'prix réel');
  const f = await fig(s.id);
  eq(f.cost_cents, 19035 + 636 + 106, 'coût 190,35 + 7,42 estimés');
  eq(f.profit_cents, 18221 - (19035 + 742), 'bénéfice = reste − coût');
  eq(Number(f.margin_pct).toFixed(2), (((18221 - 19777) * 100) / 19777).toFixed(2), 'marge en % du coût');
  // Double vente impossible
  const other = await saleOf('1659793038');
  await rejects(q(`select public.live_sale_link($1, $2)`, [other.id, await pid('OZ-LV-655')]), /déjà associé/, 'double vente');
  // Annuler l'association
  await q(`select public.live_sale_unlink($1)`, [s.id]);
  p = await product('OZ-LV-655');
  eq(p.status, 'for-auction-live', 'statut d\'avant');
  eq(p.sale_price, 290, 'prix d\'avant');
  const s2 = await saleOf('1659894248');
  eq(s2.product_id, null, 'revenue dans « À associer »');
  eq(s2.locked_fields.includes('product_id'), true, 'plus d\'association automatique');
});

await test('Commande annulée (LV #13) associée : le sac n\'est PAS marqué vendu', async () => {
  if (!csvPreview) throw skip('CSV non fourni');
  await asAdmin();
  const s13 = await one(`select * from public.live_sales where order_ref = '1659749870'`);
  await q(`select public.live_sale_link($1, $2)`, [s13.id, await pid('OZ-LV-663')]);
  eq((await product('OZ-LV-663')).status, 'for-auction-live', 'reste à vendre');
  await q(`select public.live_sale_unlink($1)`, [s13.id]);
});

await test('Comptabilité : ventes du live comptées une fois, annulée et archivées exclues', async () => {
  if (!csvPreview) throw skip('CSV non fourni');
  await asAdmin();
  const s = await saleOf('1659894248');
  await q(`select public.live_sale_link($1, $2)`, [s.id, await pid('OZ-LV-655')]);
  const rows = await q(`select * from public.accounting_live_sales(null)`);
  eq(rows.filter((r) => r.name === 'LOUIS VUITTON Mini Speedy').length, 1, 'sac associé compté une fois');
  eq(rows.some((r) => r.name === 'Monogram Pochette Porto Monet'), false, 'vente archivée exclue');
  const d1712 = rows.filter((r) => new Date(r.sold_at).toISOString().startsWith('2026-12-17'));
  eq(d1712.length, 17, '17 ventes le 17/12');
  eq(Math.round(d1712.reduce((a, r) => a + Number(r.sale_price), 0) * 100), 275700, 'CA 2 757,00');
});

await test('Accès : un client connecté ne peut ni importer ni lire', async () => {
  await asCustomer();
  await rejects(q(`select public.whatnot_import_orders_csv('[]'::jsonb)`), /Accès refusé/, 'import CSV');
  await rejects(q(`select * from public.live_match_candidates(gen_random_uuid())`), /Accès refusé/, 'candidats');
  await rejects(q(`select public.whatnot_ingest('{}'::jsonb)`), /Réservé/, 'synchro');
  await asServer();
});

console.log(`\nTests Lives Whatnot (base locale PGlite, aucune production)\n${results.join('\n')}\n\n${passed} réussis, ${failed} en échec, ${skipped} ignorés`);
process.exit(failed ? 1 : 0);
