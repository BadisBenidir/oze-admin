-- Schéma MINIMAL imitant la production (colonnes réellement utilisées par
-- 0322), pour tester la migration hors production (PGlite, Postgres local).
-- Ne jamais exécuter sur la base de production.

do $$ begin
  create role anon; exception when duplicate_object then null; end $$;
do $$ begin
  create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin
  create role service_role; exception when duplicate_object then null; end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create table public.profiles (id uuid primary key, role text not null default 'customer');
create table public.staff_permissions (profile_id uuid primary key, active boolean, actions text[]);

-- Identique à la production (0208).
create or replace function public.is_admin()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    left join public.staff_permissions s on s.profile_id = p.id
    where p.id = auth.uid()
      and (p.role = 'admin' or (p.role = 'staff' and coalesce(s.active, false)))
  );
$$;

create table public.brands (id uuid primary key default gen_random_uuid(), name text not null);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  name varchar not null,
  brand_id uuid references public.brands(id),
  purchase_price numeric,
  sale_price numeric,
  status varchar not null default 'draft',
  reference text unique,
  condition varchar,
  images jsonb default '[]'::jsonb,
  main_image_index integer default 0,
  sale_archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint products_status_check check (status::text = any (array['draft', 'draft-b2b', 'sourced-b2b', 'drop-b2b', 'auction-b2b',
    'for-sale-online', 'for-sale-other-platform', 'sold-online', 'sold-other-platform', 'sold-display', 'for-auction-live',
    'sold-auction', 'for-sale-b2b', 'instant-b2b', 'archived-instant-b2b', 'reserved-b2b', 'sold-b2b', 'archived', 'cadeau',
    'cadeau-attribue', 'cadeau-livre', 'reserved-online']))
);
create or replace function public.update_updated_at_column() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger update_products_updated_at before update on public.products for each row execute function public.update_updated_at_column();

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  label text, category text, amount numeric, spent_at timestamptz default now(),
  vat_amount numeric, import_vat_amount numeric
);

create table public.expense_cost_allocations (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null references public.expenses(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  amount numeric(10, 2) not null,
  purchase_price_before numeric(10, 2),
  expense_category_before text,
  created_at timestamptz not null default now(),
  created_by uuid
);
