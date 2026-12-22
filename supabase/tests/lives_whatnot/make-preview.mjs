// Prépare les données de l'APERÇU LOCAL de l'écran « Live enchères »
// (src/dev/LivesPreview.tsx), calculées par la vraie migration 0322 dans une
// base locale PGlite. Rien n'est écrit en production.
//
// Entrées (dossier .local/, ignoré par Git) :
//   products.json : sacs « à vendre en live » (extrait en lecture seule)
//   l'export CSV Whatnot passé en argument
// Sortie : .local/preview.json (deux états : avant / après une association
// de démonstration LV #23 → OZ-LV-655).
//
//   PGLITE_DIR=<…> node supabase/tests/lives_whatnot/make-preview.mjs <export.csv>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const local = path.join(here, '.local');
const pgliteEntry = process.env.PGLITE_DIR
  ? pathToFileURL(path.join(process.env.PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href
  : '@electric-sql/pglite';
const { PGlite } = await import(pgliteEntry);
const { buildCsvPreview } = await import(pathToFileURL(path.join(repo, 'src/lib/whatnotCsv.ts')).href);

const csvText = fs.readFileSync(process.argv[2], 'utf8');
const products = JSON.parse(fs.readFileSync(path.join(local, 'products.json'), 'utf8'));
const ADMIN = '00000000-0000-0000-0000-00000000a001';

const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
await db.exec(fs.readFileSync(path.join(repo, 'supabase/tests/lives_whatnot/stubs.sql'), 'utf8'));
await db.exec(fs.readFileSync(path.join(repo, 'supabase/migrations/0322_lives_whatnot.sql'), 'utf8'));
await db.exec(`insert into public.profiles (id, role) values ('${ADMIN}', 'admin')`);
await q(`select set_config('request.jwt.claim.sub', $1, false)`, [ADMIN]);

const brands = new Map(products.filter((p) => p.brand_id).map((p) => [p.brand_id, p.brand_name]));
for (const [id, name] of brands) await q(`insert into public.brands (id, name) values ($1, $2)`, [id, name]);
const exp = (await q(`insert into public.expenses (label, category, amount) values ('Répartition', 'Achat marchandise', 0) returning id`))[0].id;
for (const p of products) {
  await q(
    `insert into public.products (id, name, brand_id, purchase_price, sale_price, status, reference, condition, images, main_image_index, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 0, $10)`,
    [p.id, p.name, p.brand_id, p.purchase_price, p.sale_price, p.status, p.reference, p.condition, JSON.stringify(p.images ?? []), p.created_at]
  );
  for (const a of p.allocs ?? []) {
    await q(`insert into public.expense_cost_allocations (expense_id, product_id, amount, expense_category_before) values ($1, $2, 0, $3)`, [exp, p.id, a.cat]);
  }
}
const preview = buildCsvPreview(csvText);
await q(`select public.whatnot_import_orders_csv($1::jsonb)`, [JSON.stringify(preview.payload)]);

const num = (rows) =>
  rows.map((r) => {
    const o = {};
    for (const [k, v] of Object.entries(r)) o[k] = typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.toISOString() : v;
    return o;
  });

async function snapshot() {
  const productsNow = num(
    await q(`select p.id, p.name, p.reference, null as barcode, p.images, p.main_image_index, p.sale_price::float8 as sale_price,
                    p.purchase_price::float8 as purchase_price, p.status, p.condition, p.created_at, json_build_object('name', b.name) as brand
             from public.products p left join public.brands b on b.id = p.brand_id
             where p.status in ('for-auction-live', 'sold-auction') and p.sale_archived_at is null order by p.created_at desc`)
  );
  const totals = num(await q(`select * from public.live_show_totals(null)`));
  const figures = num(await q(`select * from public.live_sales_figures(null)`));
  const candidates = {};
  for (const f of figures.filter((x) => x.active && !x.product_id)) {
    candidates[f.sale_id] = num(await q(`select * from public.live_match_candidates($1)`, [f.sale_id]));
  }
  const any = figures.find((x) => x.active && !x.product_id);
  const searchable = any ? num(await q(`select * from public.live_match_candidates($1, 'OZ')`, [any.sale_id])) : [];
  return { products: productsNow, totals, figures, candidates, searchable };
}

const before = await snapshot();
const lv23 = (await q(`select id from public.live_sales where order_ref = '1659894248'`))[0].id;
const p655 = (await q(`select id from public.products where reference = 'OZ-LV-655'`))[0]?.id;
if (p655) await q(`select public.live_sale_link($1, $2)`, [lv23, p655]);
const after = await snapshot();

fs.writeFileSync(path.join(local, 'preview.json'), JSON.stringify({ generatedAt: new Date().toISOString(), csvText, before, after }));
console.log(`preview.json : ${before.figures.length} ventes, ${before.products.length} sacs, démo ${p655 ? 'LV #23 → OZ-LV-655' : 'aucune'}`);
console.log(JSON.stringify(before.totals.map((t) => ({ title: t.title, ventes: t.sales_count, ttc: t.ca_ttc_cents, ht: t.ca_ht_cents, tva: t.tva_collectee_cents, frais: t.whatnot_fees_cost_cents, versement: t.payout_expected_cents })), null, 1));
