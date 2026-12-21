-- Sourcing sur mesure : mission ouverte SANS avance (advance_amount = 0),
-- pour y déposer des pièces pour des clients potentiels, puis budget ajouté
-- par allonges (0285).
-- Une allonge garde le % de marge de la mission ; sur une mission à 0 il n'y
-- a pas encore de % : l'admin donne alors l'enveloppe d'achat de l'allonge
-- (p_cost_added), qui fixe la marge des allonges suivantes.

drop function if exists public.extend_sourcing_mission_budget(uuid, numeric);

create or replace function public.extend_sourcing_mission_budget(p_mission_id uuid, p_amount numeric, p_cost_added numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mission record;
  v_amount numeric := round(p_amount, 2);
  v_cost_added numeric;
begin
  if not public.is_admin() then
    raise exception 'Accès refusé : réservé aux administrateurs';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'Montant de l''allonge invalide';
  end if;

  select * into v_mission from public.b2b_sourcing_missions where id = p_mission_id for update;
  if not found then
    raise exception 'Mission de sourcing introuvable';
  end if;
  if v_mission.status <> 'active' then
    raise exception 'Seule une mission en cours peut recevoir une allonge de budget';
  end if;

  if coalesce(v_mission.advance_amount, 0) > 0 then
    v_cost_added := round(v_amount * v_mission.allocated_cost_budget / v_mission.advance_amount, 2);
  else
    v_cost_added := round(p_cost_added, 2);
    if v_cost_added is null or v_cost_added < 0 or v_cost_added > v_amount then
      raise exception 'Mission sans avance : indique l''enveloppe d''achat de l''allonge (entre 0 et le montant de l''allonge)';
    end if;
  end if;

  update public.b2b_sourcing_missions
  set advance_amount = advance_amount + v_amount,
      allocated_cost_budget = allocated_cost_budget + v_cost_added,
      budget_extensions = budget_extensions || jsonb_build_array(jsonb_build_object(
        'amount', v_amount,
        'cost_budget_added', v_cost_added,
        'previous_advance', v_mission.advance_amount,
        'at', now(),
        'by', auth.uid()
      ))
  where id = p_mission_id;

  return jsonb_build_object(
    'amount', v_amount,
    'cost_budget_added', v_cost_added,
    'advance_amount', v_mission.advance_amount + v_amount,
    'allocated_cost_budget', v_mission.allocated_cost_budget + v_cost_added
  );
end;
$$;

revoke all on function public.extend_sourcing_mission_budget(uuid, numeric, numeric) from public, anon;
grant execute on function public.extend_sourcing_mission_budget(uuid, numeric, numeric) to authenticated;

notify pgrst, 'reload schema';
