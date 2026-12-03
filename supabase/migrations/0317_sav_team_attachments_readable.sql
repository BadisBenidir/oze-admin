-- Pièces jointes de l'équipe dans un ticket SAV (bordereau de retour, PDF…) :
-- le client ne pouvait pas les ouvrir. La policy de 0270 vérifiait le ticket
-- par une sous-requête sur sav_tickets / sav_ticket_messages, mais ces tables
-- ne sont lisibles par les clients qu'au travers de RPC (aucune policy client) :
-- la sous-requête ne trouvait jamais rien, le lien signé n'était pas créé.
-- La vérification passe désormais par une fonction security definer.
--
-- Annulation : rejouer la policy de 0270 puis
--   drop function if exists public.sav_client_can_read_attachment(text);

create or replace function public.sav_client_can_read_attachment(p_path text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.sav_ticket_messages m
    join public.sav_tickets t on t.id = m.ticket_id
    where t.created_by_profile_id = auth.uid()
      and not m.internal
      and m.attachments @> jsonb_build_array(jsonb_build_object('path', p_path))
  );
$$;

revoke all on function public.sav_client_can_read_attachment(text) from public, anon;
grant execute on function public.sav_client_can_read_attachment(text) to authenticated;

drop policy if exists sav_attachments_client_select on storage.objects;
create policy sav_attachments_client_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'sav-attachments'
    and (
      owner_id = auth.uid()::text
      or public.sav_client_can_read_attachment(name)
    )
  );
