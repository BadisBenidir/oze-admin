-- Colis fournisseur d'un article (« Colis 1 », « Aucnet 28/12 »…) : l'admin
-- colle la liste des n° fournisseurs d'un colis reçu (onglet « Prêt à la
-- livraison ») ; les Demandes de livraison se filtrent ensuite par
-- composition (uniquement tel colis / mélange).
alter table public.products add column if not exists inbound_parcel text;
comment on column public.products.inbound_parcel is
  'Colis fournisseur d''arrivée (libellé libre saisi par l''admin), pour séparer les demandes de livraison par colis.';
create index if not exists idx_products_inbound_parcel on public.products (inbound_parcel) where inbound_parcel is not null;

-- p_label vide/null : retire les articles de leur colis.
create or replace function public.admin_set_inbound_parcel(p_product_ids uuid[], p_label text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int := 0;
begin
  if not public.is_admin() then
    raise exception 'Accès refusé';
  end if;
  update public.products
  set inbound_parcel = nullif(btrim(p_label), '')
  where id = any(coalesce(p_product_ids, '{}'));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.admin_set_inbound_parcel(uuid[], text) from public, anon;
grant execute on function public.admin_set_inbound_parcel(uuid[], text) to authenticated;

notify pgrst, 'reload schema';
