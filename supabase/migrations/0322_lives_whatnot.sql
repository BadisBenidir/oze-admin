-- ============================================================================
-- 0322 — Lives Whatnot : ventes importées par l'API Whatnot (REST v2),
-- CA, bénéfice réel et TVA à reverser, par live et par mois.
--
-- Uniquement des NOUVELLES tables et fonctions (annulation :
-- supabase/rollbacks/0322_lives_whatnot_down.sql). Aucune donnée existante
-- supprimée ; seul products.status passe en 'sold-auction' quand une vente
-- est associée à un sac (comme le bouton « Vendu » de Live enchères), le
-- statut d'avant est gardé (live_sales.product_status_before).
--
-- Montants en CENTIMES (bigint), arrondis au centime (round numeric : demi
-- loin de zéro). Tous les calculs sont ici, côté serveur :
--   - live_calc(...)          : calcul d'UNE vente (fonction partagée) ;
--   - live_sales_figures(...) : toutes les ventes calculées (estime les frais
--                               Whatnot manquants, répartit les frais d'une
--                               commande de plusieurs articles au centime) ;
--   - live_show_totals / live_monthly_totals / live_prep : tableaux de bord
--     et préparation, tous construits sur live_sales_figures / live_calc.
--
-- Règles (validées avec OZË) :
--   - prix Whatnot TTC ; CA HT = TTC / (1 + taux) ; TVA collectée = TTC − HT ;
--   - frais Whatnot réels (rapport financier) sinon estimés avec les taux du
--     live (commission % × prix ; paiement % × total commande + fixe, le fixe
--     une seule fois par commande, réparti entre ses articles) ;
--   - TVA sur frais Whatnot : réglage par live 'oui' | 'non' | 'a_confirmer'.
--     Hors 'oui', elle n'est pas déduite et devient un coût ;
--   - livraison payée par l'acheteur : affichée à part, hors CA et bénéfice
--     (« à confirmer » tant que le premier rapport réel n'a pas tranché) ;
--   - coût du sac = achat + transport + douane HT : frais d'approche réels
--     s'ils sont répartis (0290, déjà dans products.purchase_price), sinon
--     estimation par sac du live (mention « estimé ») ;
--   - coût manquant : jamais 0 € — bénéfice null, vente signalée ;
--   - vente annulée / remboursée : hors totaux de vente, frais non remboursés
--     comptés, sac NON remis en stock (signalé « à vérifier ») ;
--   - pas de TVA sur la marge ; TVA à l'import neutre (non comptée).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Réglages et état de la synchronisation (une seule ligne, PAS de jeton :
--    le jeton est le secret Supabase WHATNOT_API_KEY).
-- ---------------------------------------------------------------------------
create table if not exists public.whatnot_settings (
  id boolean primary key default true check (id),
  token_expires_at date,
  default_commission_rate numeric(7,4) not null default 6.67,
  default_payment_rate numeric(7,4) not null default 2.42,
  default_payment_fixed_cents integer not null default 25,
  default_vat_rate numeric(5,2) not null default 20,
  default_profit_target numeric(6,2) not null default 37,
  default_fee_vat_recoverable text not null default 'a_confirmer'
    check (default_fee_vat_recoverable in ('oui', 'non', 'a_confirmer')),
  -- Frais d'approche estimés par sac (centimes) quand ils ne sont pas répartis.
  landed_transport_estimate_cents integer not null default 636 check (landed_transport_estimate_cents >= 0),
  landed_customs_estimate_cents integer not null default 106 check (landed_customs_estimate_cents >= 0),
  -- Début de l'import : rien d'antérieur n'est repris (premier live : jeudi 17/12/2026).
  import_from timestamptz not null default '2026-12-17 00:00:00+01',
  last_sync_at timestamptz,
  last_sync_finished_at timestamptz,
  last_sync_status text,
  last_sync_error text,
  last_sync_stats jsonb,
  sync_lock_until timestamptz,
  full_history_synced_at timestamptz,
  pending_report_id text,
  pending_report_requested_at timestamptz,
  pending_report_full boolean not null default false,
  last_report_at timestamptz,
  full_report_imported_at timestamptz,
  last_report_error text,
  seller_currency text,
  updated_at timestamptz not null default now()
);
insert into public.whatnot_settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Lives
-- ---------------------------------------------------------------------------
create table if not exists public.live_shows (
  id uuid primary key default gen_random_uuid(),
  whatnot_show_id text unique,
  platform text not null default 'whatnot',
  title text not null,
  show_date timestamptz,
  status text not null default 'scheduled',
  notes text,
  commission_rate numeric(7,4) not null,
  payment_rate numeric(7,4) not null,
  payment_fixed_cents integer not null,
  vat_rate numeric(5,2) not null,
  profit_target numeric(6,2) not null,
  fee_vat_recoverable text not null check (fee_vat_recoverable in ('oui', 'non', 'a_confirmer')),
  landed_transport_estimate_cents integer not null,
  landed_customs_estimate_cents integer not null,
  payout_received_cents bigint,
  payout_received_at date,
  payout_bank_transaction_id uuid,
  -- Compté en comptabilité (CA global, TVA). Oui par défaut : aucune ancienne
  -- vente n'est reprise (import à partir du 17/12/2026), donc rien à basculer.
  compta_active boolean not null default true,
  compta_activated_at timestamptz,
  locked_fields text[] not null default '{}',
  whatnot_raw jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Taux du live figés à la création (copiés des réglages) : changer les
-- réglages ne modifie jamais l'historique.
create or replace function public.live_shows_defaults()
returns trigger language plpgsql set search_path = public as $$
declare s public.whatnot_settings;
begin
  select * into s from public.whatnot_settings where id;
  new.commission_rate := coalesce(new.commission_rate, s.default_commission_rate, 6.67);
  new.payment_rate := coalesce(new.payment_rate, s.default_payment_rate, 2.42);
  new.payment_fixed_cents := coalesce(new.payment_fixed_cents, s.default_payment_fixed_cents, 25);
  new.vat_rate := coalesce(new.vat_rate, s.default_vat_rate, 20);
  new.profit_target := coalesce(new.profit_target, s.default_profit_target, 37);
  new.fee_vat_recoverable := coalesce(new.fee_vat_recoverable, s.default_fee_vat_recoverable, 'a_confirmer');
  new.landed_transport_estimate_cents := coalesce(new.landed_transport_estimate_cents, s.landed_transport_estimate_cents, 0);
  new.landed_customs_estimate_cents := coalesce(new.landed_customs_estimate_cents, s.landed_customs_estimate_cents, 0);
  return new;
end $$;
drop trigger if exists live_shows_defaults on public.live_shows;
create trigger live_shows_defaults before insert on public.live_shows
  for each row execute function public.live_shows_defaults();

-- Frais du live saisis à la main (pub, emballage, port, autre), HT + TVA.
-- expense_id : lien vers la charge déjà importée de Qonto (évite de la
-- ressaisir et de la compter deux fois).
create table if not exists public.live_show_costs (
  id uuid primary key default gen_random_uuid(),
  live_id uuid not null references public.live_shows(id) on delete cascade,
  kind text not null check (kind in ('publicite', 'emballage', 'port', 'autre')),
  label text,
  amount_ht_cents bigint not null check (amount_ht_cents >= 0),
  vat_cents bigint not null default 0 check (vat_cents >= 0),
  expense_id uuid references public.expenses(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists live_show_costs_live_idx on public.live_show_costs (live_id);

-- ---------------------------------------------------------------------------
-- 3. Ventes (une ligne par article de commande)
-- ---------------------------------------------------------------------------
create table if not exists public.live_sales (
  id uuid primary key default gen_random_uuid(),
  live_id uuid references public.live_shows(id) on delete restrict,
  source text not null check (source in ('whatnot_api', 'csv', 'manual')),
  whatnot_order_id text,
  whatnot_item_id text,
  order_ref text,
  title text not null default '',
  sku text,
  quantity integer not null default 1 check (quantity >= 0),
  sold_at timestamptz not null,
  currency text not null default 'EUR',
  price_ttc_cents bigint not null default 0 check (price_ttc_cents >= 0),
  buyer_shipping_cents bigint not null default 0,
  order_total_cents bigint,
  vat_rate numeric(5,2),
  price_includes_tax boolean,
  buyer_country text,
  seller_shipping_ht_cents bigint,
  seller_shipping_vat_cents bigint,
  -- Frais Whatnot RÉELS (rapport financier), déjà répartis sur la ligne.
  fee_commission_ht_cents bigint,
  fee_commission_tax_cents bigint,
  fee_processing_ht_cents bigint,
  fee_processing_tax_cents bigint,
  fees_real_at timestamptz,
  refunded_cents bigint not null default 0,
  status text not null default 'paid'
    check (status in ('pending', 'paid', 'completed', 'cancelled', 'refunded', 'failed')),
  whatnot_status text,
  whatnot_transaction_type text,
  product_id uuid references public.products(id) on delete set null,
  product_status_before text,
  -- Prix de vente prévu du sac avant l'association (restauré par « Annuler l'association »).
  product_sale_price_before numeric,
  link_mode text check (link_mode in ('auto', 'manual')),
  linked_at timestamptz,
  cost_purchase_cents bigint,
  cost_transport_cents bigint,
  cost_transport_estimated boolean,
  cost_customs_cents bigint,
  cost_customs_estimated boolean,
  cost_override_cents bigint check (cost_override_cents is null or cost_override_cents >= 0),
  stock_check_needed boolean not null default false,
  match_issue text,
  locked_fields text[] not null default '{}',
  notes text,
  raw jsonb,
  synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Une commande Whatnot importée = une ligne par article, jamais de doublon.
create unique index if not exists live_sales_whatnot_item_key
  on public.live_sales (whatnot_order_id, whatnot_item_id)
  where whatnot_order_id is not null and whatnot_item_id is not null;
-- Un sac ne peut être lié qu'à UNE vente active (pas de double vente).
create unique index if not exists live_sales_product_active_key
  on public.live_sales (product_id)
  where product_id is not null and status in ('pending', 'paid', 'completed');
create index if not exists live_sales_live_idx on public.live_sales (live_id);
create index if not exists live_sales_order_idx on public.live_sales (whatnot_order_id);
-- Une commande importée par CSV (sans n° d'article) n'existe qu'une fois.
create unique index if not exists live_sales_csv_order_key
  on public.live_sales (whatnot_order_id)
  where whatnot_order_id is not null and whatnot_item_id is null;

-- Lignes du rapport financier Whatnot (seller_financial_report), telles
-- quelles. Source des frais réels, remboursements et pays de l'acheteur.
-- Le nom de l'acheteur n'est PAS conservé (inutile aux calculs).
create table if not exists public.whatnot_ledger_lines (
  ledger_transaction_id text primary key,
  transaction_type text,
  order_id text,
  sku text,
  listing_title text,
  livestream_id text,
  livestream_title text,
  buyer_country text,
  transaction_currency text,
  transaction_amount_cents bigint,
  buyer_paid_cents bigint,
  original_item_price_cents bigint,
  seller_shipping_charge_cents bigint,
  commission_fee_cents bigint,
  commission_tax_cents bigint,
  processing_fee_cents bigint,
  processing_fee_tax_cents bigint,
  transaction_completed_at timestamptz,
  order_placed_at timestamptz,
  raw jsonb,
  imported_at timestamptz not null default now()
);
create index if not exists whatnot_ledger_order_idx on public.whatnot_ledger_lines (order_id);

-- ---------------------------------------------------------------------------
-- 4. RLS : réservé à l'équipe admin (is_admin : propriétaire ou employé actif).
-- ---------------------------------------------------------------------------
alter table public.whatnot_settings enable row level security;
alter table public.live_shows enable row level security;
alter table public.live_show_costs enable row level security;
alter table public.live_sales enable row level security;
alter table public.whatnot_ledger_lines enable row level security;

drop policy if exists whatnot_settings_admin_read on public.whatnot_settings;
create policy whatnot_settings_admin_read on public.whatnot_settings for select using (public.is_admin());
drop policy if exists live_shows_admin_read on public.live_shows;
create policy live_shows_admin_read on public.live_shows for select using (public.is_admin());
drop policy if exists live_show_costs_admin_read on public.live_show_costs;
create policy live_show_costs_admin_read on public.live_show_costs for select using (public.is_admin());
drop policy if exists live_sales_admin_read on public.live_sales;
create policy live_sales_admin_read on public.live_sales for select using (public.is_admin());
drop policy if exists whatnot_ledger_admin_read on public.whatnot_ledger_lines;
create policy whatnot_ledger_admin_read on public.whatnot_ledger_lines for select using (public.is_admin());
-- Écritures : uniquement par les fonctions ci-dessous (security definer).

-- ---------------------------------------------------------------------------
-- 5. Outils de calcul
-- ---------------------------------------------------------------------------
create or replace function public.live_round(x numeric) returns bigint
language sql immutable as $$ select round(x)::bigint $$;

-- Répartit p_total centimes selon des poids, au centime près (plus forts
-- restes ; à égalité, ordre des poids). Poids tous nuls : parts égales.
create or replace function public.live_alloc_cents(p_total bigint, p_weights bigint[])
returns bigint[] language plpgsql immutable as $$
declare
  n int := coalesce(array_length(p_weights, 1), 0);
  w bigint[] := p_weights;
  wsum numeric := 0;
  res bigint[] := '{}';
  rem numeric[] := '{}';
  given bigint := 0;
  left_over bigint;
  i int; j int; best int;
  used boolean[] := '{}';
begin
  if n = 0 then return '{}'; end if;
  for i in 1..n loop wsum := wsum + greatest(coalesce(w[i], 0), 0); end loop;
  if wsum = 0 then
    w := array_fill(1::bigint, array[n]);
    wsum := n;
  end if;
  for i in 1..n loop
    res := res || floor(p_total::numeric * greatest(coalesce(w[i], 0), 0) / wsum)::bigint;
    rem := rem || (p_total::numeric * greatest(coalesce(w[i], 0), 0) / wsum - res[i]);
    used := used || false;
    given := given + res[i];
  end loop;
  left_over := p_total - given;
  for j in 1..left_over loop
    best := null;
    for i in 1..n loop
      if not used[i] and (best is null or rem[i] > rem[best]) then best := i; end if;
    end loop;
    exit when best is null;
    res[best] := res[best] + 1;
    used[best] := true;
  end loop;
  return res;
end $$;

-- Résultat du calcul d'une vente.
do $$ begin
  create type public.live_calc_result as (
    ca_ht_cents bigint,
    tva_collectee_cents bigint,
    whatnot_fees_ht_cents bigint,
    whatnot_fees_tax_cents bigint,
    whatnot_fees_cost_cents bigint,
    fee_vat_recoverable_cents bigint,
    reste_avant_cout_cents bigint,
    profit_cents bigint,
    margin_pct numeric,
    tva_recuperable_cents bigint,
    tva_nette_cents bigint,
    payout_expected_cents bigint
  );
exception when duplicate_object then null; end $$;

-- LA fonction de calcul d'une vente (partagée par tout le reste).
--   p_active : vente comptée (non annulée / remboursée) ;
--   frais en HT + taxe, déjà répartis sur la ligne ;
--   p_fee_vat_mode : 'oui' (TVA des frais récupérable) | 'non' | 'a_confirmer'
--                    (hors 'oui' : pas déduite, comptée en coût) ;
--   p_cost_cents : coût du sac HT complet, null si inconnu (bénéfice null).
create or replace function public.live_calc(
  p_active boolean,
  p_price_ttc_cents bigint,
  p_vat_rate numeric,
  p_commission_ht_cents bigint,
  p_commission_tax_cents bigint,
  p_processing_ht_cents bigint,
  p_processing_tax_cents bigint,
  p_fee_vat_mode text,
  p_shipping_ht_cents bigint,
  p_shipping_vat_cents bigint,
  p_cost_cents bigint
) returns public.live_calc_result
language plpgsql immutable as $$
declare
  r public.live_calc_result;
  price bigint := case when p_active then coalesce(p_price_ttc_cents, 0) else 0 end;
  fees_ht bigint := coalesce(p_commission_ht_cents, 0) + coalesce(p_processing_ht_cents, 0);
  fees_tax bigint := coalesce(p_commission_tax_cents, 0) + coalesce(p_processing_tax_cents, 0);
  ship_ht bigint := coalesce(p_shipping_ht_cents, 0);
  ship_vat bigint := coalesce(p_shipping_vat_cents, 0);
begin
  r.ca_ht_cents := public.live_round(price * 100.0 / (100 + coalesce(p_vat_rate, 0)));
  r.tva_collectee_cents := price - r.ca_ht_cents;
  r.whatnot_fees_ht_cents := fees_ht;
  r.whatnot_fees_tax_cents := fees_tax;
  if p_fee_vat_mode = 'oui' then
    r.fee_vat_recoverable_cents := fees_tax;
    r.whatnot_fees_cost_cents := fees_ht;
  else
    r.fee_vat_recoverable_cents := 0;
    r.whatnot_fees_cost_cents := fees_ht + fees_tax;
  end if;
  r.reste_avant_cout_cents := r.ca_ht_cents - r.whatnot_fees_cost_cents - ship_ht;
  if p_active then
    r.profit_cents := case when p_cost_cents is null then null else r.reste_avant_cout_cents - p_cost_cents end;
  else
    -- Annulée / remboursée : plus de vente ni de sac vendu, frais restants comptés.
    r.profit_cents := r.reste_avant_cout_cents;
  end if;
  r.margin_pct := case when p_active and p_cost_cents is not null and p_cost_cents > 0 and r.profit_cents is not null
                       then round(r.profit_cents * 100.0 / p_cost_cents, 2) end;
  r.tva_recuperable_cents := r.fee_vat_recoverable_cents + ship_vat;
  r.tva_nette_cents := r.tva_collectee_cents - r.tva_recuperable_cents;
  r.payout_expected_cents := price - fees_ht - fees_tax;
  return r;
end $$;

-- Coût complet d'un sac (achat + transport + douane, HT). Frais d'approche
-- RÉELS s'ils ont été répartis (0290 : déjà ajoutés à purchase_price, trace
-- dans expense_cost_allocations selon la catégorie d'origine), sinon
-- estimation par sac. Prix d'achat inconnu : total null.
create or replace function public.live_product_cost(
  p_product_id uuid,
  p_transport_estimate_cents bigint,
  p_customs_estimate_cents bigint
) returns table (
  purchase_cents bigint,
  transport_cents bigint,
  transport_estimated boolean,
  customs_cents bigint,
  customs_estimated boolean,
  total_cents bigint
) language plpgsql stable security definer set search_path = public as $$
declare
  v_price numeric;
  v_transport_real boolean;
  v_customs_real boolean;
begin
  select p.purchase_price into v_price from public.products p where p.id = p_product_id;
  select
    coalesce(bool_or(a.expense_category_before = 'Frais d''approche OGATE'), false),
    coalesce(bool_or(a.expense_category_before in ('Logistique hors Sendcloud', 'Frais de douane')), false)
  into v_transport_real, v_customs_real
  from public.expense_cost_allocations a where a.product_id = p_product_id;
  purchase_cents := case when v_price is null then null else public.live_round(v_price * 100) end;
  transport_estimated := not v_transport_real;
  customs_estimated := not v_customs_real;
  transport_cents := case when v_transport_real then 0 else coalesce(p_transport_estimate_cents, 0) end;
  customs_cents := case when v_customs_real then 0 else coalesce(p_customs_estimate_cents, 0) end;
  total_cents := case when purchase_cents is null then null else purchase_cents + transport_cents + customs_cents end;
  return next;
end $$;

-- Prix de vente TTC pour gagner p_objective % sur le coût (0 % = prix
-- minimum sans perte). Formule OZË :
--   (coût HT × (1 + objectif) + port HT + fixe) / (1/(1+TVA) − commission − paiement)
-- Si la TVA des frais n'est pas récupérable, les frais coûtent TTC : leurs
-- termes sont multipliés par (1 + TVA). Arrondi au centime SUPÉRIEUR (jamais
-- en dessous de l'objectif).
create or replace function public.live_target_price_cents(
  p_cost_cents bigint,
  p_port_ht_cents bigint,
  p_objective_pct numeric,
  p_commission_rate numeric,
  p_payment_rate numeric,
  p_payment_fixed_cents bigint,
  p_vat_rate numeric,
  p_fee_vat_mode text
) returns bigint language plpgsql immutable as $$
declare
  k numeric := case when p_fee_vat_mode = 'oui' then 1 else 1 + p_vat_rate / 100 end;
  denom numeric := 1 / (1 + p_vat_rate / 100) - (p_commission_rate / 100 + p_payment_rate / 100) * k;
begin
  if p_cost_cents is null or denom <= 0 then return null; end if;
  return ceil((p_cost_cents * (1 + p_objective_pct / 100) + coalesce(p_port_ht_cents, 0) + p_payment_fixed_cents * k) / denom)::bigint;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Toutes les ventes calculées (estimation des frais manquants comprise)
-- ---------------------------------------------------------------------------
create or replace function public.live_sales_figures(p_live_id uuid default null)
returns table (
  sale_id uuid,
  live_id uuid,
  order_key text,
  whatnot_order_id text,
  order_ref text,
  sold_at timestamptz,
  title text,
  sku text,
  status text,
  active boolean,
  source text,
  product_id uuid,
  product_reference text,
  product_name text,
  vat_rate numeric,
  price_ttc_cents bigint,
  buyer_shipping_cents bigint,
  fees_estimated boolean,
  commission_ht_cents bigint,
  commission_tax_cents bigint,
  processing_ht_cents bigint,
  processing_tax_cents bigint,
  fee_vat_mode text,
  seller_shipping_ht_cents bigint,
  seller_shipping_vat_cents bigint,
  cost_cents bigint,
  cost_purchase_cents bigint,
  cost_transport_cents bigint,
  cost_customs_cents bigint,
  cost_estimated boolean,
  cost_missing boolean,
  ca_ht_cents bigint,
  tva_collectee_cents bigint,
  whatnot_fees_ht_cents bigint,
  whatnot_fees_tax_cents bigint,
  whatnot_fees_cost_cents bigint,
  fee_vat_recoverable_cents bigint,
  reste_avant_cout_cents bigint,
  profit_cents bigint,
  margin_pct numeric,
  tva_recuperable_cents bigint,
  tva_nette_cents bigint,
  payout_expected_cents bigint,
  loss boolean,
  buyer_country text,
  foreign_buyer boolean,
  shipping_to_confirm boolean,
  stock_check_needed boolean,
  match_issue text,
  refunded_cents bigint,
  locked_fields text[],
  notes text
) language plpgsql stable security definer set search_path = public as $$
declare
  o record;
  l record;
  ids uuid[];
  weights bigint[];
  proc_alloc bigint[];
  i int;
  v_proc_total bigint;
  v_comm_ht bigint; v_comm_tax bigint; v_proc_ht bigint; v_proc_tax bigint;
  v_cost bigint;
  v_active boolean;
  v_rate numeric;
  c public.live_calc_result;
begin
  if not public.is_admin() and auth.uid() is not null then
    raise exception 'Accès refusé';
  end if;
  -- Une commande = ses articles (clé : commande Whatnot, sinon n° saisi, sinon la vente).
  for o in
    select coalesce(s.whatnot_order_id, nullif(s.order_ref, ''), s.id::text) as k, s.live_id as lid
    from public.live_sales s
    where p_live_id is null or s.live_id = p_live_id
    group by 1, 2
  loop
    select array_agg(s.id order by s.id), array_agg(case when s.status in ('pending', 'paid', 'completed') then s.price_ttc_cents else 0 end order by s.id)
      into ids, weights
    from public.live_sales s
    where coalesce(s.whatnot_order_id, nullif(s.order_ref, ''), s.id::text) = o.k
      and s.live_id is not distinct from o.lid;

    -- Frais de paiement estimés de la commande : % du total payé + fixe, une
    -- seule fois, répartis entre les articles actifs selon leur prix.
    select
      case when bool_or(s.status in ('pending', 'paid', 'completed')) and coalesce(max(s.order_total_cents), sum(s.price_ttc_cents) filter (where s.status in ('pending', 'paid', 'completed'))) > 0
        then public.live_round(coalesce(max(s.order_total_cents), sum(s.price_ttc_cents) filter (where s.status in ('pending', 'paid', 'completed'))) * coalesce(max(ls.payment_rate), 2.42) / 100)
             + coalesce(max(ls.payment_fixed_cents), 25)
        else 0 end
      into v_proc_total
    from public.live_sales s left join public.live_shows ls on ls.id = s.live_id
    where s.id = any(ids);
    proc_alloc := public.live_alloc_cents(v_proc_total, weights);

    for i in 1..array_length(ids, 1) loop
      select s.*, ls.commission_rate as l_comm, ls.vat_rate as l_vat, ls.fee_vat_recoverable as l_mode,
             ls.landed_transport_estimate_cents as l_tr, ls.landed_customs_estimate_cents as l_cu,
             p.reference as p_ref, p.name as p_name
        into l
      from public.live_sales s
      left join public.live_shows ls on ls.id = s.live_id
      left join public.products p on p.id = s.product_id
      where s.id = ids[i];

      v_active := l.status in ('pending', 'paid', 'completed');
      v_rate := coalesce(l.vat_rate, l.l_vat, 20);

      if l.fees_real_at is not null then
        v_comm_ht := coalesce(l.fee_commission_ht_cents, 0);
        v_comm_tax := coalesce(l.fee_commission_tax_cents, 0);
        v_proc_ht := coalesce(l.fee_processing_ht_cents, 0);
        v_proc_tax := coalesce(l.fee_processing_tax_cents, 0);
      elsif v_active then
        v_comm_ht := public.live_round(l.price_ttc_cents * coalesce(l.l_comm, 6.67) / 100);
        v_proc_ht := proc_alloc[i];
        v_comm_tax := public.live_round(v_comm_ht * coalesce(l.l_vat, 20) / 100);
        v_proc_tax := public.live_round(v_proc_ht * coalesce(l.l_vat, 20) / 100);
      else
        -- Annulée sans rapport réel : aucun frais connu.
        v_comm_ht := 0; v_comm_tax := 0; v_proc_ht := 0; v_proc_tax := 0;
      end if;

      v_cost := case
        when l.cost_override_cents is not null then l.cost_override_cents
        when l.cost_purchase_cents is null then null
        else l.cost_purchase_cents + coalesce(l.cost_transport_cents, 0) + coalesce(l.cost_customs_cents, 0)
      end;

      c := public.live_calc(v_active, l.price_ttc_cents, v_rate, v_comm_ht, v_comm_tax, v_proc_ht, v_proc_tax,
                            coalesce(l.l_mode, 'a_confirmer'), l.seller_shipping_ht_cents, l.seller_shipping_vat_cents, v_cost);

      sale_id := l.id; live_id := l.live_id; order_key := o.k; whatnot_order_id := l.whatnot_order_id; order_ref := l.order_ref;
      sold_at := l.sold_at; title := l.title; sku := l.sku; status := l.status; active := v_active; source := l.source;
      product_id := l.product_id; product_reference := l.p_ref; product_name := l.p_name;
      vat_rate := v_rate; price_ttc_cents := l.price_ttc_cents; buyer_shipping_cents := l.buyer_shipping_cents;
      fees_estimated := l.fees_real_at is null;
      commission_ht_cents := v_comm_ht; commission_tax_cents := v_comm_tax; processing_ht_cents := v_proc_ht; processing_tax_cents := v_proc_tax;
      fee_vat_mode := coalesce(l.l_mode, 'a_confirmer');
      seller_shipping_ht_cents := coalesce(l.seller_shipping_ht_cents, 0); seller_shipping_vat_cents := coalesce(l.seller_shipping_vat_cents, 0);
      cost_cents := case when v_active then v_cost end;
      cost_purchase_cents := l.cost_purchase_cents; cost_transport_cents := l.cost_transport_cents; cost_customs_cents := l.cost_customs_cents;
      cost_estimated := l.cost_override_cents is null and (coalesce(l.cost_transport_estimated, false) or coalesce(l.cost_customs_estimated, false));
      cost_missing := v_active and v_cost is null;
      ca_ht_cents := c.ca_ht_cents; tva_collectee_cents := c.tva_collectee_cents;
      whatnot_fees_ht_cents := c.whatnot_fees_ht_cents; whatnot_fees_tax_cents := c.whatnot_fees_tax_cents;
      whatnot_fees_cost_cents := c.whatnot_fees_cost_cents; fee_vat_recoverable_cents := c.fee_vat_recoverable_cents;
      reste_avant_cout_cents := c.reste_avant_cout_cents; profit_cents := c.profit_cents; margin_pct := c.margin_pct;
      tva_recuperable_cents := c.tva_recuperable_cents; tva_nette_cents := c.tva_nette_cents; payout_expected_cents := c.payout_expected_cents;
      loss := c.profit_cents is not null and c.profit_cents < 0;
      buyer_country := l.buyer_country;
      foreign_buyer := l.buyer_country is not null and upper(l.buyer_country) not in ('FR', 'FRA', 'FRANCE');
      shipping_to_confirm := coalesce(l.buyer_shipping_cents, 0) > 0;
      stock_check_needed := l.stock_check_needed; match_issue := l.match_issue; refunded_cents := l.refunded_cents;
      locked_fields := l.locked_fields; notes := l.notes;
      return next;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Tableaux de bord
-- ---------------------------------------------------------------------------
create or replace function public.live_show_totals(p_live_id uuid default null)
returns table (
  live_id uuid,
  whatnot_show_id text,
  title text,
  show_date timestamptz,
  status text,
  compta_active boolean,
  fee_vat_mode text,
  sales_count bigint,
  cancelled_count bigint,
  loss_count bigint,
  to_match_count bigint,
  stock_check_count bigint,
  foreign_count bigint,
  fees_estimated_count bigint,
  cost_estimated_count bigint,
  incomplete_count bigint,
  incomplete_titles text[],
  ca_ttc_cents bigint,
  ca_ht_cents bigint,
  whatnot_fees_cost_cents bigint,
  seller_shipping_ht_cents bigint,
  live_costs_ht_cents bigint,
  fees_total_cents bigint,
  cost_cents bigint,
  profit_cents bigint,
  profit_known_cents bigint,
  margin_pct numeric,
  tva_collectee_cents bigint,
  tva_recuperable_cents bigint,
  tva_nette_cents bigint,
  buyer_shipping_cents bigint,
  payout_expected_cents bigint,
  payout_received_cents bigint,
  payout_gap_cents bigint
) language sql stable security definer set search_path = public as $$
  with f as (select * from public.live_sales_figures(p_live_id)),
  agg as (
    select f.live_id,
      count(*) filter (where f.active) as sales_count,
      count(*) filter (where not f.active) as cancelled_count,
      count(*) filter (where f.loss) as loss_count,
      count(*) filter (where f.product_id is null and f.active) as to_match_count,
      count(*) filter (where f.stock_check_needed) as stock_check_count,
      count(*) filter (where f.foreign_buyer and f.active) as foreign_count,
      count(*) filter (where f.fees_estimated and f.active) as fees_estimated_count,
      count(*) filter (where f.cost_estimated and f.active) as cost_estimated_count,
      count(*) filter (where f.cost_missing) as incomplete_count,
      array_agg(f.title order by f.sold_at) filter (where f.cost_missing) as incomplete_titles,
      sum(case when f.active then f.price_ttc_cents else 0 end) as ca_ttc,
      sum(f.ca_ht_cents) as ca_ht,
      sum(f.whatnot_fees_cost_cents) as fees_cost,
      sum(f.seller_shipping_ht_cents) as ship_ht,
      sum(coalesce(f.cost_cents, 0)) as cost,
      sum(f.profit_cents) filter (where f.profit_cents is not null) as profit_known,
      sum(f.tva_collectee_cents) as tva_coll,
      sum(f.tva_recuperable_cents) as tva_recup,
      sum(case when f.active then f.buyer_shipping_cents else 0 end) as buyer_ship,
      sum(f.payout_expected_cents) as payout
    from f group by f.live_id
  ),
  costs as (
    select c.live_id, sum(c.amount_ht_cents) as ht, sum(c.vat_cents) as vat
    from public.live_show_costs c group by c.live_id
  )
  select
    ls.id, ls.whatnot_show_id, ls.title, ls.show_date, ls.status, ls.compta_active, ls.fee_vat_recoverable,
    coalesce(a.sales_count, 0), coalesce(a.cancelled_count, 0), coalesce(a.loss_count, 0), coalesce(a.to_match_count, 0),
    coalesce(a.stock_check_count, 0), coalesce(a.foreign_count, 0), coalesce(a.fees_estimated_count, 0),
    coalesce(a.cost_estimated_count, 0), coalesce(a.incomplete_count, 0), coalesce(a.incomplete_titles, '{}'),
    coalesce(a.ca_ttc, 0), coalesce(a.ca_ht, 0), coalesce(a.fees_cost, 0), coalesce(a.ship_ht, 0), coalesce(c.ht, 0),
    coalesce(a.fees_cost, 0) + coalesce(a.ship_ht, 0) + coalesce(c.ht, 0),
    coalesce(a.cost, 0),
    case when coalesce(a.incomplete_count, 0) > 0 then null else coalesce(a.profit_known, 0) - coalesce(c.ht, 0) end,
    coalesce(a.profit_known, 0) - coalesce(c.ht, 0),
    case when coalesce(a.incomplete_count, 0) = 0 and coalesce(a.cost, 0) > 0
      then round((coalesce(a.profit_known, 0) - coalesce(c.ht, 0)) * 100.0 / a.cost, 2) end,
    coalesce(a.tva_coll, 0), coalesce(a.tva_recup, 0) + coalesce(c.vat, 0),
    coalesce(a.tva_coll, 0) - coalesce(a.tva_recup, 0) - coalesce(c.vat, 0),
    coalesce(a.buyer_ship, 0),
    coalesce(a.payout, 0), ls.payout_received_cents,
    case when ls.payout_received_cents is null then null else ls.payout_received_cents - coalesce(a.payout, 0) end
  from public.live_shows ls
  left join agg a on a.live_id = ls.id
  left join costs c on c.live_id = ls.id
  where (p_live_id is null or ls.id = p_live_id)
    and (public.is_admin() or auth.uid() is null)
  order by ls.show_date desc nulls last;
$$;

-- Totaux par mois (date de vente réelle, heure de Paris). Les frais d'un
-- live sont rattachés au mois du live.
create or replace function public.live_monthly_totals()
returns table (
  month text,
  sales_count bigint,
  loss_count bigint,
  incomplete_count bigint,
  ca_ttc_cents bigint,
  ca_ht_cents bigint,
  fees_total_cents bigint,
  cost_cents bigint,
  profit_cents bigint,
  profit_known_cents bigint,
  margin_pct numeric,
  tva_collectee_cents bigint,
  tva_recuperable_cents bigint,
  tva_nette_cents bigint,
  buyer_shipping_cents bigint,
  payout_expected_cents bigint
) language sql stable security definer set search_path = public as $$
  with f as (select * from public.live_sales_figures(null)),
  s as (
    select to_char(f.sold_at at time zone 'Europe/Paris', 'YYYY-MM') as m,
      count(*) filter (where f.active) as n, count(*) filter (where f.loss) as losses,
      count(*) filter (where f.cost_missing) as inc,
      sum(case when f.active then f.price_ttc_cents else 0 end) as ttc, sum(f.ca_ht_cents) as ht,
      sum(f.whatnot_fees_cost_cents + f.seller_shipping_ht_cents) as fees, sum(coalesce(f.cost_cents, 0)) as cost,
      sum(f.profit_cents) filter (where f.profit_cents is not null) as profit,
      sum(f.tva_collectee_cents) as coll, sum(f.tva_recuperable_cents) as recup,
      sum(case when f.active then f.buyer_shipping_cents else 0 end) as ship, sum(f.payout_expected_cents) as payout
    from f group by 1
  ),
  c as (
    select to_char(coalesce(ls.show_date, ls.created_at) at time zone 'Europe/Paris', 'YYYY-MM') as m,
      sum(lc.amount_ht_cents) as ht, sum(lc.vat_cents) as vat
    from public.live_show_costs lc join public.live_shows ls on ls.id = lc.live_id group by 1
  ),
  months as (select m from s union select m from c)
  select months.m,
    coalesce(s.n, 0), coalesce(s.losses, 0), coalesce(s.inc, 0),
    coalesce(s.ttc, 0), coalesce(s.ht, 0), coalesce(s.fees, 0) + coalesce(c.ht, 0), coalesce(s.cost, 0),
    case when coalesce(s.inc, 0) > 0 then null else coalesce(s.profit, 0) - coalesce(c.ht, 0) end,
    coalesce(s.profit, 0) - coalesce(c.ht, 0),
    case when coalesce(s.inc, 0) = 0 and coalesce(s.cost, 0) > 0 then round((coalesce(s.profit, 0) - coalesce(c.ht, 0)) * 100.0 / s.cost, 2) end,
    coalesce(s.coll, 0), coalesce(s.recup, 0) + coalesce(c.vat, 0), coalesce(s.coll, 0) - coalesce(s.recup, 0) - coalesce(c.vat, 0),
    coalesce(s.ship, 0), coalesce(s.payout, 0)
  from months left join s on s.m = months.m left join c on c.m = months.m
  where public.is_admin() or auth.uid() is null
  order by months.m desc;
$$;

-- Préparation d'un live : pour chaque sac « à vendre en live », coût complet
-- et prix minimum (0 %) / prix objectif, avec les taux du live choisi (ou
-- les réglages par défaut si p_live_id est null).
create or replace function public.live_prep(p_live_id uuid default null, p_objective_pct numeric default null, p_port_ht_cents bigint default 0)
returns table (
  product_id uuid,
  reference text,
  name text,
  sale_price numeric,
  purchase_cents bigint,
  transport_cents bigint,
  transport_estimated boolean,
  customs_cents bigint,
  customs_estimated boolean,
  cost_cents bigint,
  min_price_cents bigint,
  target_price_cents bigint,
  objective_pct numeric
) language plpgsql stable security definer set search_path = public as $$
declare
  v_comm numeric; v_pay numeric; v_fixed bigint; v_vat numeric; v_obj numeric; v_mode text; v_tr bigint; v_cu bigint;
  p record; pc record;
begin
  if not public.is_admin() and auth.uid() is not null then raise exception 'Accès refusé'; end if;
  if p_live_id is not null then
    select commission_rate, payment_rate, payment_fixed_cents, vat_rate, profit_target, fee_vat_recoverable,
           landed_transport_estimate_cents, landed_customs_estimate_cents
      into v_comm, v_pay, v_fixed, v_vat, v_obj, v_mode, v_tr, v_cu
    from public.live_shows where id = p_live_id;
  else
    select default_commission_rate, default_payment_rate, default_payment_fixed_cents, default_vat_rate, default_profit_target,
           default_fee_vat_recoverable, landed_transport_estimate_cents, landed_customs_estimate_cents
      into v_comm, v_pay, v_fixed, v_vat, v_obj, v_mode, v_tr, v_cu
    from public.whatnot_settings where id;
  end if;
  v_obj := coalesce(p_objective_pct, v_obj, 37);
  for p in
    select pr.id, pr.reference, pr.name, pr.sale_price from public.products pr
    where pr.status = 'for-auction-live' order by pr.reference
  loop
    select * into pc from public.live_product_cost(p.id, v_tr, v_cu);
    product_id := p.id; reference := p.reference; name := p.name; sale_price := p.sale_price;
    purchase_cents := pc.purchase_cents; transport_cents := pc.transport_cents; transport_estimated := pc.transport_estimated;
    customs_cents := pc.customs_cents; customs_estimated := pc.customs_estimated; cost_cents := pc.total_cents;
    min_price_cents := public.live_target_price_cents(pc.total_cents, p_port_ht_cents, 0, v_comm, v_pay, v_fixed, v_vat, v_mode);
    target_price_cents := public.live_target_price_cents(pc.total_cents, p_port_ht_cents, v_obj, v_comm, v_pay, v_fixed, v_vat, v_mode);
    objective_pct := v_obj;
    return next;
  end loop;
end $$;

-- Ancien calcul (prix saisi sur la fiche produit, 0) vs nouveau (prix réel
-- payé, API) pour les ventes d'un live liées à des sacs déjà « vendus en
-- live » avant l'import : à montrer AVANT de basculer le live en compta.
create or replace function public.live_legacy_diff(p_live_id uuid)
returns table (
  sale_id uuid,
  title text,
  product_reference text,
  old_price_ttc_cents bigint,
  new_price_ttc_cents bigint,
  gap_cents bigint,
  new_status text
) language sql stable security definer set search_path = public as $$
  select s.id, s.title, p.reference,
    public.live_round(coalesce(p.sale_price, 0) * 100),
    case when s.status in ('pending', 'paid', 'completed') then s.price_ttc_cents else 0 end,
    case when s.status in ('pending', 'paid', 'completed') then s.price_ttc_cents else 0 end - public.live_round(coalesce(p.sale_price, 0) * 100),
    s.status
  from public.live_sales s join public.products p on p.id = s.product_id
  where s.live_id = p_live_id and s.product_status_before = 'sold-auction'
    and (public.is_admin() or auth.uid() is null)
  order by s.sold_at;
$$;

-- Source des ventes live pour la comptabilité (CA global, TVA), SANS double
-- comptage :
--   - ventes des lives basculés en compta (prix réel TTC, date réelle) ;
--   - anciennes ventes « vendu en live » (products) qui ne sont pas reprises
--     par un live basculé, ni associées à une nouvelle vente importée.
-- Coût = prix d'achat seul (comme avant) : les frais d'approche sont déjà
-- dans les charges du résultat global, jamais déduits deux fois.
create or replace function public.accounting_live_sales(p_since timestamptz default null)
returns table (
  id text,
  name text,
  sale_price numeric,
  purchase_price numeric,
  brand_name text,
  sold_at timestamptz,
  source text
) language sql stable security definer set search_path = public as $$
  select s.id::text, coalesce(p.name, s.title), s.price_ttc_cents / 100.0,
    case when s.cost_purchase_cents is null then null else s.cost_purchase_cents / 100.0 end,
    b.name, s.sold_at, 'whatnot'
  from public.live_sales s
  join public.live_shows ls on ls.id = s.live_id and ls.compta_active
  left join public.products p on p.id = s.product_id
  left join public.brands b on b.id = p.brand_id
  where s.status in ('pending', 'paid', 'completed')
    and (p_since is null or s.sold_at >= p_since)
    and public.is_admin()
  union all
  select p.id::text, p.name, p.sale_price, p.purchase_price, b.name, p.updated_at, 'legacy'
  from public.products p
  left join public.brands b on b.id = p.brand_id
  where p.status = 'sold-auction' and p.sale_archived_at is null
    and (p_since is null or p.updated_at >= p_since)
    and public.is_admin()
    -- Sac associé à une vente importée (même annulée ensuite) : compté par
    -- live_sales, jamais une seconde fois ici.
    and not exists (select 1 from public.live_sales s where s.product_id = p.id);
$$;

-- ---------------------------------------------------------------------------
-- 8. Association au stock
-- ---------------------------------------------------------------------------
-- Statuts d'un sac qui peut être vendu en live (sinon : « statut incompatible »).
create or replace function public.live_linkable_status(p_status text, p_allow_legacy boolean)
returns boolean language sql immutable as $$
  select p_status in ('for-auction-live', 'draft', 'draft-b2b', 'for-sale-online', 'for-sale-other-platform',
                      'for-sale-b2b', 'archived', 'archived-instant-b2b')
      or (p_allow_legacy and p_status = 'sold-auction');
$$;

-- Lie une vente à un sac (cœur commun à l'auto et au manuel). Retourne le
-- problème rencontré (null si lié).
create or replace function public.live_sale_link_internal(p_sale_id uuid, p_product_id uuid, p_mode text)
returns text language plpgsql security definer set search_path = public as $$
declare
  s public.live_sales;
  p record;
  ls public.live_shows;
  pc record;
begin
  select * into s from public.live_sales where id = p_sale_id for update;
  if not found then return 'vente_introuvable'; end if;
  if s.product_id is not null then return 'deja_associee'; end if;
  select id, status, reference, sale_price into p from public.products where id = p_product_id for update;
  if not found then return 'produit_introuvable'; end if;
  if exists (select 1 from public.live_sales o where o.product_id = p_product_id and o.id <> s.id
             and o.status in ('pending', 'paid', 'completed')) then
    return 'sac_deja_vendu';
  end if;
  -- Un sac déjà « vendu en live » (dont les 27 ventes archivées) n'est jamais réassocié.
  if not public.live_linkable_status(p.status, false) then return 'statut_incompatible:' || p.status; end if;
  select * into ls from public.live_shows where id = s.live_id;
  select * into pc from public.live_product_cost(p_product_id,
    coalesce(ls.landed_transport_estimate_cents, (select landed_transport_estimate_cents from public.whatnot_settings where id)),
    coalesce(ls.landed_customs_estimate_cents, (select landed_customs_estimate_cents from public.whatnot_settings where id)));
  update public.live_sales set
    product_id = p_product_id,
    product_status_before = p.status,
    product_sale_price_before = p.sale_price,
    link_mode = p_mode,
    linked_at = now(),
    cost_purchase_cents = pc.purchase_cents,
    cost_transport_cents = pc.transport_cents,
    cost_transport_estimated = pc.transport_estimated,
    cost_customs_cents = pc.customs_cents,
    cost_customs_estimated = pc.customs_estimated,
    match_issue = null,
    updated_at = now()
  where id = s.id;
  -- Vente active : le sac passe en vendu au prix réellement payé (il quitte
  -- « À vendre »). Une vente annulée ne touche jamais le sac.
  if s.status in ('pending', 'paid', 'completed') and p.status <> 'sold-auction' then
    update public.products set status = 'sold-auction', sale_price = s.price_ttc_cents / 100.0 where id = p_product_id;
  end if;
  return null;
end $$;

-- Association automatique par SKU = products.reference (exacte, sans casse
-- ni espaces). Rien si 0 ou plusieurs sacs correspondent.
create or replace function public.live_sale_auto_link(p_sale_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  s public.live_sales;
  v_ids uuid[];
  v_issue text;
begin
  select * into s from public.live_sales where id = p_sale_id;
  if s.product_id is not null or s.status not in ('pending', 'paid', 'completed') then return null; end if;
  if coalesce(btrim(s.sku), '') = '' then
    update public.live_sales set match_issue = 'sans_sku' where id = p_sale_id;
    return 'sans_sku';
  end if;
  select array_agg(id) into v_ids from public.products where lower(btrim(reference)) = lower(btrim(s.sku));
  if v_ids is null then
    v_issue := 'sku_inconnu';
  elsif array_length(v_ids, 1) > 1 then
    v_issue := 'sku_en_double';
  else
    v_issue := public.live_sale_link_internal(p_sale_id, v_ids[1], 'auto');
  end if;
  if v_issue is not null then update public.live_sales set match_issue = v_issue where id = p_sale_id; end if;
  return v_issue;
end $$;

-- Association manuelle (bouton « Associer »).
create or replace function public.live_sale_link(p_sale_id uuid, p_product_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_issue text;
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  v_issue := public.live_sale_link_internal(p_sale_id, p_product_id, 'manual');
  if v_issue is not null then
    raise exception '%', case
      when v_issue = 'sac_deja_vendu' then 'Ce sac est déjà associé à une autre vente active'
      when v_issue like 'statut_incompatible:%' then 'Ce sac ne peut pas être vendu en live (statut ' || split_part(v_issue, ':', 2) || ')'
      when v_issue = 'deja_associee' then 'Cette vente est déjà associée à un sac'
      else v_issue end;
  end if;
  update public.live_sales set locked_fields = array(select distinct unnest(locked_fields || array['product_id'])) where id = p_sale_id;
  return jsonb_build_object('ok', true);
end $$;

-- « Annuler l'association » : le sac retrouve son statut et son prix d'avant
-- (sauf p_restore_status = false), la vente revient dans « À associer » et ne
-- sera plus associée automatiquement.
create or replace function public.live_sale_unlink(p_sale_id uuid, p_restore_status boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.live_sales;
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  select * into s from public.live_sales where id = p_sale_id for update;
  if s.product_id is null then return jsonb_build_object('ok', true); end if;
  if p_restore_status and s.product_status_before is not null and s.product_status_before <> 'sold-auction' then
    update public.products set status = s.product_status_before,
      sale_price = case when s.product_sale_price_before is null then sale_price else s.product_sale_price_before end
    where id = s.product_id and status = 'sold-auction';
  end if;
  update public.live_sales set product_id = null, product_status_before = null, product_sale_price_before = null, link_mode = null, linked_at = null,
    cost_purchase_cents = null, cost_transport_cents = null, cost_transport_estimated = null,
    cost_customs_cents = null, cost_customs_estimated = null, stock_check_needed = false,
    locked_fields = array(select distinct unnest(locked_fields || array['product_id'])), updated_at = now()
  where id = p_sale_id;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 9. Import des données Whatnot (appelé par la fonction serveur whatnot-sync
--    avec la clé de service ; jamais par le navigateur).
--    p_payload = { "shows": [Show...], "orders": [Order + "items": [OrderItem...]] }
--    Champs Whatnot utilisés (doc REST v2) — Show : id, title, status,
--    scheduled_start_at, ended_at ; Order : id, status, show_id,
--    transaction_type, amounts.{subtotal,shipping,tax,total}, created_at,
--    cancelled_at ; OrderItem : id, purchased_item.{title,sku}, quantity,
--    unit_price, price_includes_tax.
--    Les champs que l'admin a modifiés (locked_fields) ne sont jamais écrasés.
-- ---------------------------------------------------------------------------
create or replace function public.whatnot_money_cents(p jsonb)
returns bigint language sql immutable as $$
  select case when p is null or jsonb_typeof(p) = 'null' or (p ->> 'amount') is null then null
              else round((p ->> 'amount')::numeric * 100)::bigint end;
$$;

create or replace function public.whatnot_order_status(p_status text)
returns text language sql immutable as $$
  select case p_status
    when 'pending' then 'pending'
    when 'pending_fulfillment' then 'paid'
    when 'completed' then 'completed'
    when 'cancelled' then 'cancelled'
    when 'failed' then 'failed'
    else 'pending' end;
$$;

create or replace function public.whatnot_ingest(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  sh jsonb; ord jsonb; it jsonb;
  v_live uuid;
  v_sale public.live_sales;
  v_id uuid;
  v_new_status text;
  v_price bigint;
  v_items jsonb;
  v_weights bigint[];
  v_ship_alloc bigint[];
  i int;
  stats jsonb := jsonb_build_object('shows_new', 0, 'shows_updated', 0, 'sales_new', 0, 'sales_updated', 0,
                                    'auto_linked', 0, 'to_match', 0, 'stock_check', 0);
  v_issue text;
  v_was_new boolean;
  v_exists boolean;
  v_from timestamptz := (select import_from from public.whatnot_settings where id);
begin
  if auth.uid() is not null then raise exception 'Réservé à la synchronisation serveur'; end if;
  stats := stats || jsonb_build_object('skipped_before_start', 0);

  for sh in select * from jsonb_array_elements(coalesce(p_payload -> 'shows', '[]'::jsonb)) loop
    -- Live antérieur au début de l'import : ignoré.
    if v_from is not null and coalesce((sh ->> 'scheduled_start_at')::timestamptz, (sh ->> 'ended_at')::timestamptz, (sh ->> 'created_at')::timestamptz) < v_from then
      continue;
    end if;
    -- Live déjà créé par un import CSV (même jour, heure de Paris) : il reçoit son n° Whatnot au lieu d'être dupliqué.
    if not exists (select 1 from public.live_shows where whatnot_show_id = sh ->> 'id') then
      update public.live_shows set whatnot_show_id = sh ->> 'id'
      where id = (select x.id from public.live_shows x where x.whatnot_show_id is null and x.show_date is not null
                    and (x.show_date at time zone 'Europe/Paris')::date
                        = (coalesce((sh ->> 'scheduled_start_at')::timestamptz, (sh ->> 'ended_at')::timestamptz) at time zone 'Europe/Paris')::date
                  order by x.created_at limit 1);
    end if;
    insert into public.live_shows (whatnot_show_id, title, show_date, status, whatnot_raw)
    values (sh ->> 'id', coalesce(nullif(sh ->> 'title', ''), 'Live Whatnot'),
            coalesce((sh ->> 'scheduled_start_at')::timestamptz, (sh ->> 'ended_at')::timestamptz),
            coalesce(sh ->> 'status', 'scheduled'), sh)
    on conflict (whatnot_show_id) do update set
      title = case when 'title' = any(live_shows.locked_fields) then live_shows.title else excluded.title end,
      show_date = case when 'show_date' = any(live_shows.locked_fields) then live_shows.show_date else coalesce(excluded.show_date, live_shows.show_date) end,
      status = case when 'status' = any(live_shows.locked_fields) then live_shows.status else excluded.status end,
      whatnot_raw = excluded.whatnot_raw,
      updated_at = now()
    returning (xmax = 0) into v_was_new;
    if v_was_new then stats := jsonb_set(stats, '{shows_new}', to_jsonb((stats ->> 'shows_new')::int + 1));
    else stats := jsonb_set(stats, '{shows_updated}', to_jsonb((stats ->> 'shows_updated')::int + 1)); end if;
  end loop;

  for ord in select * from jsonb_array_elements(coalesce(p_payload -> 'orders', '[]'::jsonb)) loop
    -- Commande antérieure au début de l'import : ignorée (jamais comptée).
    if v_from is not null and (ord ->> 'created_at')::timestamptz < v_from then
      stats := jsonb_set(stats, '{skipped_before_start}', to_jsonb((stats ->> 'skipped_before_start')::int + 1));
      continue;
    end if;
    v_live := null;
    if coalesce(ord ->> 'show_id', '') <> '' then
      select id into v_live from public.live_shows where whatnot_show_id = ord ->> 'show_id';
      if v_live is null then
        -- Live créé par un import CSV le même jour : repris.
        select x.id into v_live from public.live_shows x
        where x.whatnot_show_id is null and x.show_date is not null
          and (x.show_date at time zone 'Europe/Paris')::date = ((ord ->> 'created_at')::timestamptz at time zone 'Europe/Paris')::date
        order by x.created_at limit 1;
        if v_live is not null then
          update public.live_shows set whatnot_show_id = ord ->> 'show_id' where id = v_live;
        end if;
      end if;
      if v_live is null then
        -- Live pas encore lu : créé avec un titre provisoire, complété plus tard.
        insert into public.live_shows (whatnot_show_id, title, show_date, status)
        values (ord ->> 'show_id', 'Live Whatnot', (ord ->> 'created_at')::timestamptz, 'ended')
        returning id into v_live;
        stats := jsonb_set(stats, '{shows_new}', to_jsonb((stats ->> 'shows_new')::int + 1));
      end if;
    end if;
    v_new_status := public.whatnot_order_status(ord ->> 'status');
    v_items := coalesce(ord -> 'items', '[]'::jsonb);
    -- Livraison payée par l'acheteur : répartie sur les articles selon le prix (affichage seul).
    select array_agg(coalesce(public.whatnot_money_cents(x -> 'unit_price'), 0) * greatest(coalesce((x ->> 'quantity')::int, 1), 0) order by ord_idx)
      into v_weights from jsonb_array_elements(v_items) with ordinality as t(x, ord_idx);
    v_ship_alloc := public.live_alloc_cents(coalesce(public.whatnot_money_cents(ord -> 'amounts' -> 'shipping'), 0), coalesce(v_weights, '{}'));

    i := 0;
    for it in select * from jsonb_array_elements(v_items) loop
      i := i + 1;
      v_price := coalesce(public.whatnot_money_cents(it -> 'unit_price'), 0) * greatest(coalesce((it ->> 'quantity')::int, 1), 0);
      select * into v_sale from public.live_sales where whatnot_order_id = ord ->> 'id' and whatnot_item_id = it ->> 'id' for update;
      v_exists := found;
      if not v_exists then
        -- Commande déjà importée par CSV (sans n° d'article) : reprise, jamais dupliquée.
        select * into v_sale from public.live_sales
        where whatnot_order_id = ord ->> 'id' and whatnot_item_id is null order by created_at limit 1 for update;
        v_exists := found;
        if v_exists then
          update public.live_sales set whatnot_item_id = it ->> 'id', source = 'whatnot_api' where id = v_sale.id;
        end if;
      end if;
      if not v_exists then
        insert into public.live_sales (live_id, source, whatnot_order_id, whatnot_item_id, order_ref, title, sku, quantity,
          sold_at, currency, price_ttc_cents, buyer_shipping_cents, order_total_cents, price_includes_tax, status,
          whatnot_status, whatnot_transaction_type, raw, synced_at)
        values (v_live, 'whatnot_api', ord ->> 'id', it ->> 'id', ord ->> 'id',
          coalesce(it -> 'purchased_item' ->> 'title', ''), nullif(btrim(it -> 'purchased_item' ->> 'sku'), ''),
          coalesce((it ->> 'quantity')::int, 1), (ord ->> 'created_at')::timestamptz,
          coalesce(it -> 'unit_price' ->> 'currency', ord -> 'amounts' -> 'total' ->> 'currency', 'EUR'),
          v_price, coalesce(v_ship_alloc[i], 0), public.whatnot_money_cents(ord -> 'amounts' -> 'total'),
          (it ->> 'price_includes_tax')::boolean, v_new_status, ord ->> 'status', ord ->> 'transaction_type',
          jsonb_build_object('order', ord - 'items' - 'buyer', 'item', it), now())
        returning id into v_id;
        stats := jsonb_set(stats, '{sales_new}', to_jsonb((stats ->> 'sales_new')::int + 1));
        v_issue := public.live_sale_auto_link(v_id);
        if v_issue is null and (select product_id from public.live_sales where id = v_id) is not null then
          stats := jsonb_set(stats, '{auto_linked}', to_jsonb((stats ->> 'auto_linked')::int + 1));
        end if;
      else
        v_id := v_sale.id;
        update public.live_sales s set
          live_id = case when 'live_id' = any(s.locked_fields) then s.live_id else coalesce(v_live, s.live_id) end,
          title = case when 'title' = any(s.locked_fields) then s.title else coalesce(it -> 'purchased_item' ->> 'title', s.title) end,
          sku = case when 'sku' = any(s.locked_fields) then s.sku else nullif(btrim(it -> 'purchased_item' ->> 'sku'), '') end,
          quantity = case when 'quantity' = any(s.locked_fields) then s.quantity else coalesce((it ->> 'quantity')::int, s.quantity) end,
          sold_at = case when 'sold_at' = any(s.locked_fields) then s.sold_at else (ord ->> 'created_at')::timestamptz end,
          price_ttc_cents = case when 'price_ttc_cents' = any(s.locked_fields) then s.price_ttc_cents else v_price end,
          buyer_shipping_cents = case when 'buyer_shipping_cents' = any(s.locked_fields) then s.buyer_shipping_cents else coalesce(v_ship_alloc[i], 0) end,
          order_total_cents = public.whatnot_money_cents(ord -> 'amounts' -> 'total'),
          price_includes_tax = (it ->> 'price_includes_tax')::boolean,
          status = case when 'status' = any(s.locked_fields) then s.status
                        when s.status = 'refunded' and v_new_status in ('paid', 'completed') then s.status
                        else v_new_status end,
          whatnot_status = ord ->> 'status',
          whatnot_transaction_type = ord ->> 'transaction_type',
          raw = jsonb_build_object('order', ord - 'items' - 'buyer', 'item', it),
          synced_at = now(),
          updated_at = now()
        where s.id = v_id;
        stats := jsonb_set(stats, '{sales_updated}', to_jsonb((stats ->> 'sales_updated')::int + 1));
        -- Devenue annulée alors qu'un sac y est lié : le sac reste « vendu », à vérifier.
        if v_sale.status in ('pending', 'paid', 'completed') and v_new_status in ('cancelled', 'failed')
           and not ('status' = any(v_sale.locked_fields)) and v_sale.product_id is not null then
          update public.live_sales set stock_check_needed = true where id = v_id;
        end if;
        if v_sale.product_id is null and not ('product_id' = any(v_sale.locked_fields)) then
          perform public.live_sale_auto_link(v_id);
        end if;
      end if;
    end loop;
  end loop;

  select jsonb_set(jsonb_set(stats, '{to_match}', to_jsonb(count(*) filter (where product_id is null and status in ('pending', 'paid', 'completed')))),
                   '{stock_check}', to_jsonb(count(*) filter (where stock_check_needed)))
    into stats from public.live_sales;
  return stats;
end $$;

-- Lignes du rapport financier (CSV analysé par la fonction serveur, une
-- ligne = un objet aux noms de colonnes Whatnot). Puis, par commande :
-- frais réels (commission, paiement et leurs taxes), remboursements, pays
-- de l'acheteur, répartis sur les articles au centime près.
-- Signe des montants du rapport non documenté : la valeur absolue de la
-- somme nette par commande est utilisée (à vérifier sur le premier rapport).
create or replace function public.whatnot_csv_cents(p text)
returns bigint language plpgsql immutable as $$
declare v text := nullif(btrim(replace(replace(coalesce(p, ''), '€', ''), ' ', '')), '');
begin
  if v is null then return null; end if;
  if v ~ '^-?[0-9]+,[0-9]+$' then v := replace(v, ',', '.'); end if;
  v := replace(v, ',', '');
  return round(v::numeric * 100)::bigint;
exception when others then
  return null;
end $$;

create or replace function public.whatnot_ingest_ledger(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb;
  v_orders text[] := '{}';
  v_order text;
  agg record;
  ids uuid[]; weights bigint[];
  a_comm bigint[]; a_comm_tax bigint[]; a_proc bigint[]; a_proc_tax bigint[]; a_refund bigint[];
  i int;
  v_new int := 0; v_updated int := 0; v_orders_real int := 0; v_was_new boolean;
begin
  if auth.uid() is not null then raise exception 'Réservé à la synchronisation serveur'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    continue when coalesce(r ->> 'ledger_transaction_id', '') = '';
    insert into public.whatnot_ledger_lines (ledger_transaction_id, transaction_type, order_id, sku, listing_title, livestream_id,
      livestream_title, buyer_country, transaction_currency, transaction_amount_cents, buyer_paid_cents, original_item_price_cents,
      seller_shipping_charge_cents, commission_fee_cents, commission_tax_cents, processing_fee_cents, processing_fee_tax_cents,
      transaction_completed_at, order_placed_at, raw)
    values (r ->> 'ledger_transaction_id', r ->> 'transaction_type', nullif(r ->> 'order_id', ''), nullif(r ->> 'sku', ''),
      r ->> 'listing_title', nullif(r ->> 'livestream_id', ''), r ->> 'livestream_title', nullif(r ->> 'buyer_country', ''),
      r ->> 'transaction_currency', public.whatnot_csv_cents(r ->> 'transaction_amount'), public.whatnot_csv_cents(r ->> 'buyer_paid'),
      public.whatnot_csv_cents(r ->> 'original_item_price'), public.whatnot_csv_cents(r ->> 'seller_shipping_charge'),
      public.whatnot_csv_cents(r ->> 'commission_fee'), public.whatnot_csv_cents(r ->> 'commission_tax'),
      public.whatnot_csv_cents(r ->> 'processing_fee'), public.whatnot_csv_cents(r ->> 'processing_fee_tax'),
      nullif(r ->> 'transaction_completed_at_utc', '')::timestamptz, nullif(r ->> 'order_placed_at_utc', '')::timestamptz,
      r - 'buyer_name' - 'buyer_state')
    on conflict (ledger_transaction_id) do update set
      transaction_type = excluded.transaction_type, order_id = excluded.order_id, sku = excluded.sku,
      buyer_country = excluded.buyer_country, transaction_amount_cents = excluded.transaction_amount_cents,
      commission_fee_cents = excluded.commission_fee_cents, commission_tax_cents = excluded.commission_tax_cents,
      processing_fee_cents = excluded.processing_fee_cents, processing_fee_tax_cents = excluded.processing_fee_tax_cents,
      seller_shipping_charge_cents = excluded.seller_shipping_charge_cents, raw = excluded.raw, imported_at = now()
    returning (xmax = 0) into v_was_new;
    if v_was_new then v_new := v_new + 1; else v_updated := v_updated + 1; end if;
    if coalesce(r ->> 'order_id', '') <> '' and not (r ->> 'order_id' = any(v_orders)) then
      v_orders := v_orders || (r ->> 'order_id');
    end if;
  end loop;

  foreach v_order in array v_orders loop
    select
      abs(coalesce(sum(commission_fee_cents), 0)) as comm,
      abs(coalesce(sum(commission_tax_cents), 0)) as comm_tax,
      abs(coalesce(sum(processing_fee_cents), 0)) as proc,
      abs(coalesce(sum(processing_fee_tax_cents), 0)) as proc_tax,
      abs(coalesce(sum(transaction_amount_cents) filter (where transaction_type in ('ORDER_REFUND', 'APPEALED_ORDER_REFUND')), 0)) as refunded,
      max(buyer_country) as country
    into agg from public.whatnot_ledger_lines where order_id = v_order;

    select array_agg(id order by id), array_agg(price_ttc_cents order by id) into ids, weights
    from public.live_sales where whatnot_order_id = v_order;
    continue when ids is null;
    a_comm := public.live_alloc_cents(agg.comm, weights);
    a_comm_tax := public.live_alloc_cents(agg.comm_tax, weights);
    a_proc := public.live_alloc_cents(agg.proc, weights);
    a_proc_tax := public.live_alloc_cents(agg.proc_tax, weights);
    a_refund := public.live_alloc_cents(agg.refunded, weights);
    for i in 1..array_length(ids, 1) loop
      update public.live_sales s set
        fee_commission_ht_cents = case when 'fees' = any(s.locked_fields) then s.fee_commission_ht_cents else a_comm[i] end,
        fee_commission_tax_cents = case when 'fees' = any(s.locked_fields) then s.fee_commission_tax_cents else a_comm_tax[i] end,
        fee_processing_ht_cents = case when 'fees' = any(s.locked_fields) then s.fee_processing_ht_cents else a_proc[i] end,
        fee_processing_tax_cents = case when 'fees' = any(s.locked_fields) then s.fee_processing_tax_cents else a_proc_tax[i] end,
        fees_real_at = case when 'fees' = any(s.locked_fields) then s.fees_real_at else now() end,
        buyer_country = case when 'buyer_country' = any(s.locked_fields) then s.buyer_country else coalesce(agg.country, s.buyer_country) end,
        refunded_cents = a_refund[i],
        status = case when 'status' = any(s.locked_fields) then s.status
                      when agg.refunded > 0 and agg.refunded >= coalesce(s.order_total_cents, s.price_ttc_cents) and s.status in ('pending', 'paid', 'completed') then 'refunded'
                      else s.status end,
        stock_check_needed = s.stock_check_needed or (agg.refunded > 0 and agg.refunded >= coalesce(s.order_total_cents, s.price_ttc_cents) and s.product_id is not null and s.status in ('pending', 'paid', 'completed')),
        updated_at = now()
      where s.id = ids[i];
    end loop;
    v_orders_real := v_orders_real + 1;
  end loop;
  return jsonb_build_object('lines_new', v_new, 'lines_updated', v_updated, 'orders_with_real_fees', v_orders_real);
end $$;

-- Verrou de synchronisation (évite deux synchros en même temps et limite
-- les appels automatiques à une fois par p_min_interval).
create or replace function public.whatnot_sync_claim(p_force boolean, p_min_interval interval default interval '50 minutes')
returns boolean language plpgsql security definer set search_path = public as $$
declare ok boolean;
begin
  if auth.uid() is not null then raise exception 'Réservé à la synchronisation serveur'; end if;
  update public.whatnot_settings set sync_lock_until = now() + interval '10 minutes', last_sync_at = now()
  where id
    and (sync_lock_until is null or sync_lock_until < now())
    and (p_force or last_sync_at is null or last_sync_at < now() - p_min_interval)
  returning true into ok;
  return coalesce(ok, false);
end $$;

create or replace function public.whatnot_sync_finish(p_status text, p_error text, p_stats jsonb, p_state jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then raise exception 'Réservé à la synchronisation serveur'; end if;
  update public.whatnot_settings set
    sync_lock_until = null,
    last_sync_finished_at = now(),
    last_sync_status = p_status,
    last_sync_error = p_error,
    last_sync_stats = p_stats,
    full_history_synced_at = case when (p_state ->> 'full_history_done')::boolean then now() else full_history_synced_at end,
    pending_report_id = case when p_state ? 'pending_report_id' then p_state ->> 'pending_report_id' else pending_report_id end,
    pending_report_requested_at = case when p_state ? 'pending_report_id' then
      case when p_state ->> 'pending_report_id' is null then null else coalesce((p_state ->> 'pending_report_requested_at')::timestamptz, pending_report_requested_at) end
      else pending_report_requested_at end,
    pending_report_full = case when p_state ? 'pending_report_full' then (p_state ->> 'pending_report_full')::boolean else pending_report_full end,
    last_report_at = case when (p_state ->> 'report_imported')::boolean then now() else last_report_at end,
    full_report_imported_at = case when (p_state ->> 'full_report_imported')::boolean then now() else full_report_imported_at end,
    last_report_error = case when p_state ? 'report_error' then p_state ->> 'report_error' else last_report_error end,
    seller_currency = coalesce(p_state ->> 'seller_currency', seller_currency),
    updated_at = now()
  where id;
end $$;

-- Commandes déjà connues (et leur date de mise à jour Whatnot) : la synchro
-- ne relit les articles que des commandes nouvelles ou modifiées.
create or replace function public.whatnot_known_orders(p_ids text[])
returns table (order_id text, updated_at text) language sql stable security definer set search_path = public as $$
  select distinct on (s.whatnot_order_id) s.whatnot_order_id, s.raw -> 'order' ->> 'updated_at'
  from public.live_sales s
  where s.whatnot_order_id = any(p_ids) and auth.uid() is null
  order by s.whatnot_order_id, s.synced_at desc nulls last;
$$;

-- Plus ancienne commande connue (début du rapport financier complet).
create or replace function public.whatnot_first_order_at()
returns timestamptz language sql stable security definer set search_path = public as $$
  select greatest(min(sold_at), (select import_from from public.whatnot_settings where id))
  from public.live_sales where source = 'whatnot_api' and auth.uid() is null;
$$;

-- ---------------------------------------------------------------------------
-- 10. Saisies de l'admin (jamais écrasées par la synchro : locked_fields)
-- ---------------------------------------------------------------------------
create or replace function public.whatnot_settings_save(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  update public.whatnot_settings set
    token_expires_at = case when p ? 'token_expires_at' then nullif(p ->> 'token_expires_at', '')::date else token_expires_at end,
    default_commission_rate = coalesce((p ->> 'default_commission_rate')::numeric, default_commission_rate),
    default_payment_rate = coalesce((p ->> 'default_payment_rate')::numeric, default_payment_rate),
    default_payment_fixed_cents = coalesce((p ->> 'default_payment_fixed_cents')::int, default_payment_fixed_cents),
    default_vat_rate = coalesce((p ->> 'default_vat_rate')::numeric, default_vat_rate),
    default_profit_target = coalesce((p ->> 'default_profit_target')::numeric, default_profit_target),
    default_fee_vat_recoverable = coalesce(p ->> 'default_fee_vat_recoverable', default_fee_vat_recoverable),
    landed_transport_estimate_cents = coalesce((p ->> 'landed_transport_estimate_cents')::int, landed_transport_estimate_cents),
    landed_customs_estimate_cents = coalesce((p ->> 'landed_customs_estimate_cents')::int, landed_customs_estimate_cents),
    updated_at = now()
  where id;
  return jsonb_build_object('ok', true);
end $$;

-- Création (sans id) ou modification d'un live. Les champs modifiés sont
-- verrouillés contre la synchro (titre, date, statut).
create or replace function public.live_show_save(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid; v_locks text[] := '{}';
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  if v_id is null then
    insert into public.live_shows (title, show_date, status, notes, platform, commission_rate, payment_rate, payment_fixed_cents,
      vat_rate, profit_target, fee_vat_recoverable, landed_transport_estimate_cents, landed_customs_estimate_cents, locked_fields)
    values (coalesce(nullif(p ->> 'title', ''), 'Live'), (p ->> 'show_date')::timestamptz, coalesce(p ->> 'status', 'ended'), p ->> 'notes',
      coalesce(p ->> 'platform', 'whatnot'), (p ->> 'commission_rate')::numeric, (p ->> 'payment_rate')::numeric, (p ->> 'payment_fixed_cents')::int,
      (p ->> 'vat_rate')::numeric, (p ->> 'profit_target')::numeric, p ->> 'fee_vat_recoverable',
      (p ->> 'landed_transport_estimate_cents')::int, (p ->> 'landed_customs_estimate_cents')::int, array['title', 'show_date', 'status'])
    returning id into v_id;
    return v_id;
  end if;
  if p ? 'title' then v_locks := v_locks || 'title'::text; end if;
  if p ? 'show_date' then v_locks := v_locks || 'show_date'::text; end if;
  if p ? 'status' then v_locks := v_locks || 'status'::text; end if;
  update public.live_shows set
    title = coalesce(nullif(p ->> 'title', ''), title),
    show_date = case when p ? 'show_date' then (p ->> 'show_date')::timestamptz else show_date end,
    status = coalesce(p ->> 'status', status),
    notes = case when p ? 'notes' then p ->> 'notes' else notes end,
    commission_rate = coalesce((p ->> 'commission_rate')::numeric, commission_rate),
    payment_rate = coalesce((p ->> 'payment_rate')::numeric, payment_rate),
    payment_fixed_cents = coalesce((p ->> 'payment_fixed_cents')::int, payment_fixed_cents),
    vat_rate = coalesce((p ->> 'vat_rate')::numeric, vat_rate),
    profit_target = coalesce((p ->> 'profit_target')::numeric, profit_target),
    fee_vat_recoverable = coalesce(p ->> 'fee_vat_recoverable', fee_vat_recoverable),
    landed_transport_estimate_cents = coalesce((p ->> 'landed_transport_estimate_cents')::int, landed_transport_estimate_cents),
    landed_customs_estimate_cents = coalesce((p ->> 'landed_customs_estimate_cents')::int, landed_customs_estimate_cents),
    payout_received_cents = case when p ? 'payout_received_cents' then (p ->> 'payout_received_cents')::bigint else payout_received_cents end,
    payout_received_at = case when p ? 'payout_received_at' then nullif(p ->> 'payout_received_at', '')::date else payout_received_at end,
    locked_fields = array(select distinct unnest(locked_fields || v_locks)),
    updated_at = now()
  where id = v_id;
  return v_id;
end $$;

-- Bascule (ou retour arrière) d'un live dans la comptabilité.
create or replace function public.live_show_set_compta(p_live_id uuid, p_active boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  update public.live_shows set compta_active = p_active, compta_activated_at = case when p_active then now() end, updated_at = now()
  where id = p_live_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.live_cost_save(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid;
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  if v_id is null then
    insert into public.live_show_costs (live_id, kind, label, amount_ht_cents, vat_cents, expense_id)
    values ((p ->> 'live_id')::uuid, p ->> 'kind', p ->> 'label', (p ->> 'amount_ht_cents')::bigint,
            coalesce((p ->> 'vat_cents')::bigint, 0), nullif(p ->> 'expense_id', '')::uuid)
    returning id into v_id;
  else
    update public.live_show_costs set kind = coalesce(p ->> 'kind', kind), label = coalesce(p ->> 'label', label),
      amount_ht_cents = coalesce((p ->> 'amount_ht_cents')::bigint, amount_ht_cents),
      vat_cents = coalesce((p ->> 'vat_cents')::bigint, vat_cents),
      expense_id = case when p ? 'expense_id' then nullif(p ->> 'expense_id', '')::uuid else expense_id end
    where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function public.live_cost_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  delete from public.live_show_costs where id = p_id;
end $$;

-- Saisie manuelle (secours) ou correction d'une vente importée. Toute
-- valeur saisie est verrouillée : la synchro ne la remplacera plus.
create or replace function public.live_sale_save(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_locks text[] := '{}';
  k text;
  s public.live_sales;
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  if v_id is null then
    if coalesce(p ->> 'order_ref', '') <> '' and exists (
      select 1 from public.live_sales where order_ref = p ->> 'order_ref' and coalesce(title, '') = coalesce(p ->> 'title', '')
    ) then
      raise exception 'Cette commande (n° %) est déjà saisie', p ->> 'order_ref';
    end if;
    insert into public.live_sales (live_id, source, order_ref, title, sku, quantity, sold_at, price_ttc_cents, buyer_shipping_cents,
      order_total_cents, vat_rate, buyer_country, seller_shipping_ht_cents, seller_shipping_vat_cents, status, cost_override_cents, notes, locked_fields)
    values ((p ->> 'live_id')::uuid, 'manual', nullif(p ->> 'order_ref', ''), coalesce(p ->> 'title', ''), nullif(btrim(p ->> 'sku'), ''),
      coalesce((p ->> 'quantity')::int, 1), coalesce((p ->> 'sold_at')::timestamptz, now()), coalesce((p ->> 'price_ttc_cents')::bigint, 0),
      coalesce((p ->> 'buyer_shipping_cents')::bigint, 0), (p ->> 'order_total_cents')::bigint, (p ->> 'vat_rate')::numeric,
      nullif(p ->> 'buyer_country', ''), (p ->> 'seller_shipping_ht_cents')::bigint, (p ->> 'seller_shipping_vat_cents')::bigint,
      coalesce(p ->> 'status', 'paid'), (p ->> 'cost_override_cents')::bigint, p ->> 'notes',
      array['title', 'sku', 'price_ttc_cents', 'status', 'sold_at'])
    returning id into v_id;
    perform public.live_sale_auto_link(v_id);
    return v_id;
  end if;

  select * into s from public.live_sales where id = v_id for update;
  for k in select jsonb_object_keys(p) loop
    if k in ('title', 'sku', 'quantity', 'sold_at', 'price_ttc_cents', 'buyer_shipping_cents', 'vat_rate', 'buyer_country',
             'seller_shipping_ht_cents', 'seller_shipping_vat_cents', 'status', 'live_id') then
      v_locks := v_locks || k;
    end if;
    if k in ('fee_commission_ht_cents', 'fee_commission_tax_cents', 'fee_processing_ht_cents', 'fee_processing_tax_cents') then
      v_locks := v_locks || 'fees'::text;
    end if;
  end loop;
  update public.live_sales set
    title = coalesce(p ->> 'title', title),
    sku = case when p ? 'sku' then nullif(btrim(p ->> 'sku'), '') else sku end,
    quantity = coalesce((p ->> 'quantity')::int, quantity),
    sold_at = coalesce((p ->> 'sold_at')::timestamptz, sold_at),
    price_ttc_cents = coalesce((p ->> 'price_ttc_cents')::bigint, price_ttc_cents),
    buyer_shipping_cents = coalesce((p ->> 'buyer_shipping_cents')::bigint, buyer_shipping_cents),
    vat_rate = case when p ? 'vat_rate' then (p ->> 'vat_rate')::numeric else vat_rate end,
    buyer_country = case when p ? 'buyer_country' then nullif(p ->> 'buyer_country', '') else buyer_country end,
    seller_shipping_ht_cents = case when p ? 'seller_shipping_ht_cents' then (p ->> 'seller_shipping_ht_cents')::bigint else seller_shipping_ht_cents end,
    seller_shipping_vat_cents = case when p ? 'seller_shipping_vat_cents' then (p ->> 'seller_shipping_vat_cents')::bigint else seller_shipping_vat_cents end,
    status = coalesce(p ->> 'status', status),
    live_id = case when p ? 'live_id' then (p ->> 'live_id')::uuid else live_id end,
    cost_override_cents = case when p ? 'cost_override_cents' then (p ->> 'cost_override_cents')::bigint else cost_override_cents end,
    fee_commission_ht_cents = case when p ? 'fee_commission_ht_cents' then (p ->> 'fee_commission_ht_cents')::bigint else fee_commission_ht_cents end,
    fee_commission_tax_cents = case when p ? 'fee_commission_tax_cents' then (p ->> 'fee_commission_tax_cents')::bigint else fee_commission_tax_cents end,
    fee_processing_ht_cents = case when p ? 'fee_processing_ht_cents' then (p ->> 'fee_processing_ht_cents')::bigint else fee_processing_ht_cents end,
    fee_processing_tax_cents = case when p ? 'fee_processing_tax_cents' then (p ->> 'fee_processing_tax_cents')::bigint else fee_processing_tax_cents end,
    fees_real_at = case when 'fees' = any(v_locks) then coalesce(fees_real_at, now()) else fees_real_at end,
    stock_check_needed = case when p ? 'stock_check_needed' then (p ->> 'stock_check_needed')::boolean else stock_check_needed end,
    notes = case when p ? 'notes' then p ->> 'notes' else notes end,
    locked_fields = array(select distinct unnest(locked_fields || v_locks)),
    updated_at = now()
  where id = v_id;
  -- Vente rendue annulée à la main avec un sac lié : à vérifier.
  if s.status in ('pending', 'paid', 'completed') and (p ->> 'status') in ('cancelled', 'refunded', 'failed') and s.product_id is not null then
    update public.live_sales set stock_check_needed = true where id = v_id;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 10 bis. Import CSV (export « commandes » du vendeur Whatnot) et écran
--         « À associer ». En attendant le jeton API, et en secours ensuite.
-- Colonnes lues : order id, status, order date, order time (UTC : 1 h de
-- moins que la facture Whatnot en hiver → converties en heure de Paris à
-- l'affichage), listing title, listing description, style, gmv, order
-- currency, buyer address country, platform commission, payment processing
-- fee (frais HORS taxe ; TVA des frais = 20 % du montant, au centime).
-- Nom et adresse de l'acheteur : jamais enregistrés.
-- ---------------------------------------------------------------------------
create or replace function public.whatnot_csv_order_status(p text)
returns text language sql immutable as $$
  select case lower(btrim(coalesce(p, '')))
    when 'cancelled' then 'cancelled' when 'canceled' then 'cancelled'
    when 'failed' then 'failed'
    when 'refunded' then 'refunded'
    when 'completed' then 'completed' when 'delivered' then 'completed' when 'shipped' then 'completed'
    when 'pending' then 'pending'
    else 'paid' end;   -- processing, pending_fulfillment…
$$;

-- Référence OZË écrite dans un texte (SKU, titre, description), sinon null.
create or replace function public.live_extract_reference(p text)
returns text language sql immutable as $$
  select upper((regexp_match(coalesce(p, ''), '(OZ-[A-Za-z]{2,4}-[A-Za-z]?[0-9]{1,5})', 'i'))[1]);
$$;

create or replace function public.whatnot_import_orders_csv(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb;
  v_order text; v_at timestamptz; v_day date; v_live uuid; v_vat numeric;
  v_status text; v_active boolean; v_price bigint; v_comm bigint; v_proc bigint; v_sku text; v_country text;
  v_sale public.live_sales;
  v_id uuid;
  v_issue text;
  v_raw jsonb;
  v_lives uuid[] := '{}';
  v_from timestamptz := (select import_from from public.whatnot_settings where id);
  st jsonb := jsonb_build_object('rows', 0, 'sales_new', 0, 'sales_updated', 0, 'skipped_invalid', 0,
                                 'skipped_before_start', 0, 'lives_new', 0, 'auto_linked', 0, 'cancelled', 0, 'stock_check', 0);
  bump text;
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    st := jsonb_set(st, '{rows}', to_jsonb((st ->> 'rows')::int + 1));
    v_order := nullif(btrim(r ->> 'order id'), '');
    begin
      v_at := ((r ->> 'order date') || ' ' || coalesce(nullif(btrim(r ->> 'order time'), ''), '00:00:00'))::timestamp at time zone 'UTC';
    exception when others then v_at := null;
    end;
    v_price := public.whatnot_csv_cents(r ->> 'gmv');
    if v_order is null or v_at is null or v_price is null or v_price < 0 then
      st := jsonb_set(st, '{skipped_invalid}', to_jsonb((st ->> 'skipped_invalid')::int + 1));
      continue;
    end if;
    if v_from is not null and v_at < v_from then
      st := jsonb_set(st, '{skipped_before_start}', to_jsonb((st ->> 'skipped_before_start')::int + 1));
      continue;
    end if;

    v_status := public.whatnot_csv_order_status(r ->> 'status');
    v_active := v_status in ('pending', 'paid', 'completed');
    if not v_active then st := jsonb_set(st, '{cancelled}', to_jsonb((st ->> 'cancelled')::int + 1)); end if;
    v_country := nullif(upper(btrim(r ->> 'buyer address country')), '');
    v_sku := coalesce(nullif(btrim(r ->> 'sku'), ''), public.live_extract_reference(r ->> 'listing title'),
                      public.live_extract_reference(r ->> 'listing description'));
    v_comm := public.whatnot_csv_cents(r ->> 'platform commission');
    v_proc := public.whatnot_csv_cents(r ->> 'payment processing fee');
    -- Uniquement les colonnes utiles (pas de nom ni d'adresse).
    v_raw := jsonb_build_object('csv', jsonb_strip_nulls(jsonb_build_object(
      'order id', r -> 'order id', 'status', r -> 'status', 'order date', r -> 'order date', 'order time', r -> 'order time',
      'listing title', r -> 'listing title', 'style', r -> 'style', 'gmv', r -> 'gmv', 'order currency', r -> 'order currency',
      'buyer address country', r -> 'buyer address country', 'platform commission', r -> 'platform commission',
      'payment processing fee', r -> 'payment processing fee', 'sku', r -> 'sku')));

    -- Live du jour (heure de Paris) : repris s'il existe, sinon créé.
    v_day := (v_at at time zone 'Europe/Paris')::date;
    v_live := null;
    select x.id into v_live from public.live_shows x
    where x.show_date is not null and (x.show_date at time zone 'Europe/Paris')::date = v_day
    order by x.whatnot_show_id nulls last, x.created_at limit 1;
    if v_live is null then
      insert into public.live_shows (title, show_date, status)
      values ('Live Whatnot du ' || to_char(v_day, 'DD/MM/YYYY'), v_at, 'ended')
      returning id into v_live;
      st := jsonb_set(st, '{lives_new}', to_jsonb((st ->> 'lives_new')::int + 1));
    elsif (select whatnot_show_id is null and not ('show_date' = any(locked_fields)) and show_date > v_at from public.live_shows where id = v_live) then
      update public.live_shows set show_date = v_at, updated_at = now() where id = v_live;
    end if;
    if not (v_live = any(v_lives)) then v_lives := v_lives || v_live; end if;
    select vat_rate into v_vat from public.live_shows where id = v_live;

    select * into v_sale from public.live_sales where whatnot_order_id = v_order
    order by whatnot_item_id nulls first, created_at limit 1 for update;
    if not found then
      insert into public.live_sales (live_id, source, whatnot_order_id, order_ref, title, sku, quantity, sold_at, currency,
        price_ttc_cents, buyer_shipping_cents, order_total_cents, buyer_country,
        fee_commission_ht_cents, fee_commission_tax_cents, fee_processing_ht_cents, fee_processing_tax_cents, fees_real_at,
        status, whatnot_status, whatnot_transaction_type, raw, synced_at)
      values (v_live, 'csv', v_order, v_order, coalesce(nullif(btrim(r ->> 'listing title'), ''), 'Vente Whatnot'), v_sku, 1, v_at,
        coalesce(nullif(btrim(r ->> 'order currency'), ''), 'EUR'), v_price, 0, v_price, v_country,
        case when v_active then v_comm end, case when v_active and v_comm is not null then public.live_round(v_comm * v_vat / 100) end,
        case when v_active then v_proc end, case when v_active and v_proc is not null then public.live_round(v_proc * v_vat / 100) end,
        case when v_active and (v_comm is not null or v_proc is not null) then now() end,
        v_status, r ->> 'status', r ->> 'style', v_raw, now())
      returning id into v_id;
      st := jsonb_set(st, '{sales_new}', to_jsonb((st ->> 'sales_new')::int + 1));
      if v_active then
        v_issue := public.live_sale_auto_link(v_id);
        if v_issue is null and (select product_id from public.live_sales where id = v_id) is not null then
          st := jsonb_set(st, '{auto_linked}', to_jsonb((st ->> 'auto_linked')::int + 1));
        end if;
      end if;
    else
      v_id := v_sale.id;
      if v_sale.source = 'csv' then
        update public.live_sales s set
          live_id = case when 'live_id' = any(s.locked_fields) then s.live_id else v_live end,
          title = case when 'title' = any(s.locked_fields) then s.title else coalesce(nullif(btrim(r ->> 'listing title'), ''), s.title) end,
          sku = case when 'sku' = any(s.locked_fields) then s.sku else v_sku end,
          sold_at = case when 'sold_at' = any(s.locked_fields) then s.sold_at else v_at end,
          price_ttc_cents = case when 'price_ttc_cents' = any(s.locked_fields) then s.price_ttc_cents else v_price end,
          order_total_cents = v_price,
          status = case when 'status' = any(s.locked_fields) then s.status else v_status end,
          whatnot_status = r ->> 'status',
          raw = v_raw,
          synced_at = now(), updated_at = now()
        where s.id = v_id;
      end if;
      -- Frais réels (sauf si corrigés à la main) et pays, pour CSV comme API.
      if not ('fees' = any(v_sale.locked_fields)) then
        update public.live_sales s set
          fee_commission_ht_cents = case when v_active then v_comm end,
          fee_commission_tax_cents = case when v_active and v_comm is not null then public.live_round(v_comm * v_vat / 100) end,
          fee_processing_ht_cents = case when v_active then v_proc end,
          fee_processing_tax_cents = case when v_active and v_proc is not null then public.live_round(v_proc * v_vat / 100) end,
          fees_real_at = case when v_active and (v_comm is not null or v_proc is not null) then now() end
        where s.id = v_id and (s.source = 'csv' or s.fees_real_at is null);
      end if;
      update public.live_sales set buyer_country = coalesce(v_country, buyer_country) where id = v_id;
      st := jsonb_set(st, '{sales_updated}', to_jsonb((st ->> 'sales_updated')::int + 1));
      -- Devenue annulée avec un sac lié : le sac reste « vendu », à vérifier.
      if v_sale.status in ('pending', 'paid', 'completed') and not v_active and v_sale.product_id is not null
         and not ('status' = any(v_sale.locked_fields)) then
        update public.live_sales set stock_check_needed = true where id = v_id;
      end if;
      if v_active and v_sale.product_id is null and not ('product_id' = any(v_sale.locked_fields)) then
        perform public.live_sale_auto_link(v_id);
      end if;
    end if;
  end loop;

  select jsonb_set(jsonb_set(st, '{to_match}', to_jsonb(count(*) filter (where product_id is null and status in ('pending', 'paid', 'completed')))),
                   '{stock_check}', to_jsonb(count(*) filter (where stock_check_needed)))
    into st from public.live_sales where live_id = any(v_lives);
  return st || jsonb_build_object('live_ids', to_jsonb(v_lives));
end $$;

-- Marque déduite du titre Whatnot (« LV #14 », « Céline #5 »…) ; null si
-- absente (« Article vu en live #1 »).
create or replace function public.live_title_brand(p text)
returns text language sql immutable as $$
  select case
    when p ~* '^\s*(lv|louis\s*vuitton)\M' then 'louis vuitton'
    when p ~* 'c[eé]line' then 'celine'
    when p ~* 'chanel' or p ~* '^\s*cc\M' then 'chanel'
    when p ~* 'ysl|saint\s*laurent' then 'saint laurent'
    when p ~* 'dior' then 'dior'
    when p ~* 'gucci' then 'gucci'
    when p ~* 'herm[eè]s' then 'herm'
    when p ~* 'prada' then 'prada'
    when p ~* 'fendi' then 'fendi'
    when p ~* 'miu\s*miu' then 'miu miu'
    when p ~* 'loewe' then 'loewe'
    when p ~* 'goyard' then 'goyard'
    when p ~* 'bottega' then 'bottega'
    when p ~* 'burberry' then 'burberry'
    else null end;
$$;

-- Sacs proposés pour une vente « À associer » : par défaut les sacs « à
-- vendre en live » de la marque du titre (tous si la marque est inconnue),
-- les plus proches du prix payé en premier. Avec une recherche : tous les
-- sacs encore vendables dont la référence, le nom ou la marque correspond.
create or replace function public.live_match_candidates(p_sale_id uuid, p_search text default null, p_limit integer default 80)
returns table (
  product_id uuid,
  reference text,
  name text,
  brand_name text,
  condition text,
  image text,
  status text,
  planned_price numeric,
  cost_cents bigint,
  cost_estimated boolean,
  brand_match boolean,
  price_gap_cents bigint
) language plpgsql stable security definer set search_path = public as $$
declare
  s record;
  v_brand text;
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if not public.is_admin() then raise exception 'Accès refusé'; end if;
  select ls2.*, sh.landed_transport_estimate_cents as tr, sh.landed_customs_estimate_cents as cu
    into s
  from public.live_sales ls2 left join public.live_shows sh on sh.id = ls2.live_id
  where ls2.id = p_sale_id;
  if not found then raise exception 'Vente introuvable'; end if;
  v_brand := public.live_title_brand(s.title);
  return query
  with c as (
    select p.id, p.reference, p.name::text as pname, b.name as bname, p.condition::text as cond, p.status::text as pstatus, p.sale_price,
      case when jsonb_typeof(p.images) = 'array'
        then coalesce(p.images ->> coalesce(p.main_image_index, 0), p.images ->> 0) end as img,
      (v_brand is not null and lower(translate(coalesce(b.name, ''), 'éèêÉÈ', 'eeeEE')) like '%' || v_brand || '%') as bm
    from public.products p
    left join public.brands b on b.id = p.brand_id
    where not exists (select 1 from public.live_sales o where o.product_id = p.id and o.status in ('pending', 'paid', 'completed'))
      and (
        (v_search is null and p.status = 'for-auction-live')
        or (v_search is not null and public.live_linkable_status(p.status, false)
            and (p.reference ilike '%' || v_search || '%' or p.name ilike '%' || v_search || '%' or b.name ilike '%' || v_search || '%'))
      )
  )
  select c.id, c.reference, c.pname, c.bname, c.cond, c.img, c.pstatus, c.sale_price,
    pc.total_cents, (pc.transport_estimated or pc.customs_estimated), c.bm,
    case when c.sale_price is null then null else abs(public.live_round(c.sale_price * 100) - s.price_ttc_cents) end
  from c
  cross join lateral public.live_product_cost(c.id,
    coalesce(s.tr, (select landed_transport_estimate_cents from public.whatnot_settings where id)),
    coalesce(s.cu, (select landed_customs_estimate_cents from public.whatnot_settings where id))) pc
  where v_search is not null or v_brand is null or c.bm
  order by c.bm desc, 12 asc nulls last, c.reference
  limit greatest(coalesce(p_limit, 80), 1);
end $$;

-- ---------------------------------------------------------------------------
-- 11. Droits d'exécution
-- ---------------------------------------------------------------------------
revoke all on function public.whatnot_ingest(jsonb) from public, anon, authenticated;
revoke all on function public.whatnot_ingest_ledger(jsonb) from public, anon, authenticated;
revoke all on function public.whatnot_sync_claim(boolean, interval) from public, anon, authenticated;
revoke all on function public.whatnot_sync_finish(text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.live_sale_link_internal(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.live_sale_auto_link(uuid) from public, anon, authenticated;
revoke all on function public.whatnot_known_orders(text[]) from public, anon, authenticated;
revoke all on function public.whatnot_first_order_at() from public, anon, authenticated;
grant execute on function public.whatnot_known_orders(text[]) to service_role;
grant execute on function public.whatnot_first_order_at() to service_role;
grant execute on function public.whatnot_ingest(jsonb) to service_role;
grant execute on function public.whatnot_ingest_ledger(jsonb) to service_role;
grant execute on function public.whatnot_sync_claim(boolean, interval) to service_role;
grant execute on function public.whatnot_sync_finish(text, text, jsonb, jsonb) to service_role;

revoke all on function public.live_sales_figures(uuid) from public, anon;
revoke all on function public.live_show_totals(uuid) from public, anon;
revoke all on function public.live_monthly_totals() from public, anon;
revoke all on function public.live_prep(uuid, numeric, bigint) from public, anon;
revoke all on function public.live_legacy_diff(uuid) from public, anon;
revoke all on function public.accounting_live_sales(timestamptz) from public, anon;
revoke all on function public.live_sale_link(uuid, uuid) from public, anon;
revoke all on function public.live_sale_unlink(uuid, boolean) from public, anon;
revoke all on function public.whatnot_settings_save(jsonb) from public, anon;
revoke all on function public.live_show_save(jsonb) from public, anon;
revoke all on function public.live_show_set_compta(uuid, boolean) from public, anon;
revoke all on function public.live_cost_save(jsonb) from public, anon;
revoke all on function public.live_cost_delete(uuid) from public, anon;
revoke all on function public.live_sale_save(jsonb) from public, anon;
grant execute on function public.live_sales_figures(uuid) to authenticated, service_role;
grant execute on function public.live_show_totals(uuid) to authenticated, service_role;
grant execute on function public.live_monthly_totals() to authenticated, service_role;
grant execute on function public.live_prep(uuid, numeric, bigint) to authenticated, service_role;
grant execute on function public.live_legacy_diff(uuid) to authenticated, service_role;
grant execute on function public.accounting_live_sales(timestamptz) to authenticated;
grant execute on function public.live_sale_link(uuid, uuid) to authenticated;
grant execute on function public.live_sale_unlink(uuid, boolean) to authenticated;
grant execute on function public.whatnot_settings_save(jsonb) to authenticated;
grant execute on function public.live_show_save(jsonb) to authenticated;
grant execute on function public.live_show_set_compta(uuid, boolean) to authenticated;
grant execute on function public.live_cost_save(jsonb) to authenticated;
grant execute on function public.live_cost_delete(uuid) to authenticated;
grant execute on function public.live_sale_save(jsonb) to authenticated;
revoke all on function public.whatnot_import_orders_csv(jsonb) from public, anon;
revoke all on function public.live_match_candidates(uuid, text, integer) from public, anon;
grant execute on function public.whatnot_import_orders_csv(jsonb) to authenticated;
grant execute on function public.live_match_candidates(uuid, text, integer) to authenticated;

notify pgrst, 'reload schema';
