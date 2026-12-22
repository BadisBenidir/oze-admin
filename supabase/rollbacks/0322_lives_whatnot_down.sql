-- Annulation de 0322_lives_whatnot.sql (à n'exécuter qu'avec l'accord d'OZË,
-- APRÈS une sauvegarde complète). Supprime uniquement ce que 0322 a créé.
--
-- Étape 1 (facultative, à décider) : remettre les sacs passés « vendus en
-- live » par une vente Whatnot dans leur statut d'avant. Sans cette étape,
-- ils restent en 'sold-auction' (comme une vente saisie à la main).
--
-- update public.products p set status = s.product_status_before,
--   sale_price = coalesce(s.product_sale_price_before, p.sale_price)
-- from public.live_sales s
-- where s.product_id = p.id and p.status = 'sold-auction'
--   and s.product_status_before is not null and s.product_status_before <> 'sold-auction';

-- Étape 2 : fonctions puis tables.
drop function if exists public.live_sale_save(jsonb);
drop function if exists public.live_cost_delete(uuid);
drop function if exists public.live_cost_save(jsonb);
drop function if exists public.live_show_set_compta(uuid, boolean);
drop function if exists public.live_show_save(jsonb);
drop function if exists public.whatnot_settings_save(jsonb);
drop function if exists public.live_match_candidates(uuid, text, integer);
drop function if exists public.live_title_brand(text);
drop function if exists public.whatnot_import_orders_csv(jsonb);
drop function if exists public.live_extract_reference(text);
drop function if exists public.whatnot_csv_order_status(text);
drop function if exists public.whatnot_first_order_at();
drop function if exists public.whatnot_known_orders(text[]);
drop function if exists public.whatnot_sync_finish(text, text, jsonb, jsonb);
drop function if exists public.whatnot_sync_claim(boolean, interval);
drop function if exists public.whatnot_ingest_ledger(jsonb);
drop function if exists public.whatnot_csv_cents(text);
drop function if exists public.whatnot_ingest(jsonb);
drop function if exists public.whatnot_order_status(text);
drop function if exists public.whatnot_money_cents(jsonb);
drop function if exists public.live_sale_unlink(uuid, boolean);
drop function if exists public.live_sale_link(uuid, uuid);
drop function if exists public.live_sale_auto_link(uuid);
drop function if exists public.live_sale_link_internal(uuid, uuid, text);
drop function if exists public.live_linkable_status(text, boolean);
drop function if exists public.accounting_live_sales(timestamptz);
drop function if exists public.live_legacy_diff(uuid);
drop function if exists public.live_prep(uuid, numeric, bigint);
drop function if exists public.live_monthly_totals();
drop function if exists public.live_show_totals(uuid);
drop function if exists public.live_sales_figures(uuid);
drop function if exists public.live_target_price_cents(bigint, bigint, numeric, numeric, numeric, bigint, numeric, text);
drop function if exists public.live_product_cost(uuid, bigint, bigint);
drop function if exists public.live_calc(boolean, bigint, numeric, bigint, bigint, bigint, bigint, text, bigint, bigint, bigint);
drop type if exists public.live_calc_result;
drop function if exists public.live_alloc_cents(bigint, bigint[]);
drop function if exists public.live_round(numeric);

drop table if exists public.whatnot_ledger_lines;
drop table if exists public.live_sales;
drop table if exists public.live_show_costs;
drop trigger if exists live_shows_defaults on public.live_shows;
drop table if exists public.live_shows;
drop function if exists public.live_shows_defaults();
drop table if exists public.whatnot_settings;

notify pgrst, 'reload schema';
