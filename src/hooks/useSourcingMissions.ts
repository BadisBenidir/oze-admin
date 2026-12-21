import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { emitAdvanceInvoice } from './useInvoices';
import { sourcingMarginPercent } from '../utils/sourcingPricing';

export interface SourcingMissionRequester {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  /** Conditionne l'accès à l'émission Qonto (réservée Société/EI) — voir SourcingMissionDetailModal.tsx. */
  legal_status: 'individual' | 'sole_proprietorship' | 'company' | null;
}

export interface SourcingMission {
  id: string;
  reseller_id: string;
  user_id: string | null;
  title: string;
  /** Généré automatiquement à la création (trigger, voir 0096) — sert de numéro de facture dans l'export comptable. Jamais saisi manuellement. */
  reference: string;
  /** Avance versée par le client — alimente le CA B2B encaissé (voir useB2BRevenue.ts). */
  advance_amount: number;
  /** Enveloppe allouée aux achats sur le terrain — jamais confondue avec advance_amount. */
  allocated_cost_budget: number;
  status: 'active' | 'completed' | 'cancelled';
  payment_method: string | null;
  paid_at: string | null;
  /** Avance en plusieurs fois (0220) : somme des factures d'avance payées.
   * paid_at n'est posé qu'une fois tout advance_amount encaissé. */
  paid_amount?: number | string | null;
  /** Allonges de budget (0285) : chaque allonge augmente l'avance et
   * l'enveloppe d'achat dans la même proportion (même % de marge). */
  budget_extensions?: { amount: number; cost_budget_added: number; previous_advance: number; at: string }[] | null;
  notes: string | null;
  created_at: string;
  /** Commande B2B réelle créée à la validation par le revendeur — voir
   * 0098_sourcing_validation_lifecycle.sql. Absent (undefined) tant que
   * cette migration n'est pas encore appliquée sur cet environnement. */
  order_id?: string | null;
  /** Commande générée par l'admin à la clôture (0197) : commande de suivi
   * uniquement, jamais facturée ni comptée (0204). */
  order_generated_by_admin?: boolean;
  /** Visible dans le portail revendeur (pro.ozeparis.com) dès true — voir 0094. */
  is_published_to_reseller: boolean;
  published_at: string | null;
  /** Si true, reseller_sourcing_items (0151) expose à chaque pièce son prix
   * unitaire calculé (floor(cost_price * (1 + marge%))) — jamais le coût ni
   * la marge elle-même. False par défaut. */
  show_unit_prices: boolean;
  /** Somme des cost_price des pièces validées/expédiées — voir b2b_sourcing_mission_totals (0091). */
  consumed_cost_amount: number;
  remaining_cost_budget: number;
  items_count: number;
  /** Marge brute théorique = advance_amount - allocated_cost_budget (calculée côté client, simple soustraction). */
  gross_margin: number;
  /** Pièces non annulées ayant un prix revendeur connu (imposé ou calculé) — même règle que la fiche mission. */
  priced_items_count: number;
  /** Total facturé au revendeur sur ces pièces (prix imposé, sinon calcul automatique). */
  billed_amount: number;
  /** Coût d'achat total des pièces non annulées. */
  items_cost_amount: number;
  /** Nom de l'entreprise — toujours présent (vue globale et onglet fiche revendeur). */
  company_name: string;
  /** Sous-compte précis ayant demandé la mission, si renseigné (voir 0090). */
  requester: SourcingMissionRequester | null;
}

/**
 * Reste à dépenser / marge affichés pour une mission — deux formules selon
 * le statut : tant qu'une mission est 'active', ce sont des projections
 * théoriques sur l'enveloppe allouée (remaining_cost_budget/gross_margin,
 * déjà calculés ci-dessus) ; une fois 'completed', l'enveloppe n'a plus de
 * sens (rien ne reste "à engager" sur une mission close) et la marge doit
 * refléter la dépense RÉELLE (consumed_cost_amount), pas le budget alloué au
 * départ. Utilisé par la vue d'ensemble (B2BSourcing.tsx), l'onglet fiche
 * revendeur (SourcingMissionsTab.tsx) et la modale de détail.
 */
export const getSourcingMissionMetrics = (mission: SourcingMission) => {
  const isCompleted = mission.status === 'completed';
  // Dès qu'une pièce a un prix revendeur, la marge est celle des pièces
  // réellement sourcées (facturé - coût d'achat), exactement comme dans la
  // fiche mission : un prix modifié à la main se répercute ici aussi.
  const margin = mission.priced_items_count > 0
    ? mission.billed_amount - mission.items_cost_amount
    : isCompleted ? mission.advance_amount - mission.consumed_cost_amount : mission.gross_margin;
  // Enveloppe d'achat effective : l'avance moins la marge réellement prise.
  // Une marge réduite (prix revendeur baissés) rend d'autant plus d'enveloppe
  // au client — ex. avance 5000 €, marge 735,68 € → enveloppe 4264,32 €.
  // (Le prix calculé automatiquement des pièces garde, lui, le barème
  // d'origine allocated_cost_budget, pour ne pas varier en cascade.)
  const hasPricedItems = mission.priced_items_count > 0;
  const envelope = hasPricedItems ? mission.advance_amount - margin : mission.allocated_cost_budget;
  const remaining = isCompleted ? 0 : hasPricedItems ? envelope - mission.items_cost_amount : mission.remaining_cost_budget;
  return {
    isCompleted,
    envelope,
    remaining,
    margin,
    overBudget: !isCompleted && remaining < 0,
  };
};

export interface SourcingMissionInput {
  reseller_id: string;
  user_id?: string;
  title: string;
  advance_amount: number;
  allocated_cost_budget: number;
  payment_method?: string;
  paid_at?: string;
  notes?: string;
  /** Création uniquement : génère la facture d'avance (0196) et l'émet sur
   * Qonto juste après la création, pour en demander le paiement. */
  emit_advance_invoice?: boolean;
  /** Montant de cette première facture d'avance (0220) — défaut : tout le budget. */
  advance_invoice_amount?: number;
}

interface UseSourcingMissionsResult {
  missions: SourcingMission[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  createMission: (input: SourcingMissionInput) => Promise<{ success: boolean; error?: string; warning?: string }>;
  updateMission: (id: string, input: SourcingMissionInput) => Promise<{ success: boolean; error?: string }>;
  setMissionStatus: (id: string, status: 'active' | 'completed' | 'cancelled') => Promise<{ success: boolean; error?: string }>;
  /** Bascule la visibilité côté portail revendeur (reseller_sourcing_missions/items, voir 0094). */
  setMissionPublished: (id: string, published: boolean) => Promise<{ success: boolean; error?: string }>;
  /** Bascule l'affichage du prix unitaire calculé par pièce côté revendeur (voir 0151). */
  setMissionShowUnitPrices: (id: string, show: boolean) => Promise<{ success: boolean; error?: string }>;
  /** Annule la validation faite par le revendeur (RPC transactionnelle,
   * voir 0098) : commande annulée, produits repassés en brouillon, mission
   * réactivée. Réservé aux admins (vérifié côté RPC). */
  cancelValidation: (id: string) => Promise<{ success: boolean; error?: string }>;
  /** Supprime définitivement une mission (RPC transactionnelle, voir 0100) —
   * annule d'abord sa commande éventuelle et rend ses produits au brouillon,
   * puis supprime les pièces et la mission. Irréversible. */
  deleteMission: (id: string) => Promise<{ success: boolean; error?: string }>;
}

/** Missions de sourcing sur mesure (voir 0089/0090/0091_b2b_sourcing_missions*.sql) —
 * scope sur UN revendeur (fiche revendeur, `resellerId` renseigné) ou
 * globales toutes entreprises confondues (`resellerId` omis, vue B2BSourcing.tsx). */
export const useSourcingMissions = (resellerId?: string | null, isAdmin: boolean = false): UseSourcingMissionsResult => {
  const [missions, setMissions] = useState<SourcingMission[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchMissions = useCallback(async () => {
    if (resellerId === null) {
      setMissions([]);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      let query = supabase
        .from('b2b_sourcing_missions')
        .select('*, resellers(company_name), requester:profiles!user_id(first_name, last_name, email, legal_status)')
        .order('created_at', { ascending: false });
      if (resellerId) query = query.eq('reseller_id', resellerId);
      const { data, error: fetchError } = await query;

      if (fetchError) throw new Error(fetchError.message);

      type Row = Omit<SourcingMission, 'consumed_cost_amount' | 'remaining_cost_budget' | 'items_count' | 'company_name' | 'requester' | 'gross_margin'> & {
        resellers: { company_name: string } | null;
        requester: SourcingMissionRequester | null;
      };
      const rows = (data || []) as unknown as Row[];

      // Requête séparée (pas d'embed imbriqué) : b2b_sourcing_mission_totals
      // est une vue, sans contrainte de clé étrangère détectable par
      // PostgREST pour un embed automatique — on fusionne par mission_id
      // côté client, même approche que useB2BRevenue.ts pour le CA.
      const missionIds = rows.map((r) => r.id);
      type Totals = { mission_id: string; consumed_cost_amount: number; remaining_cost_budget: number; items_count: number };
      let totalsByMission = new Map<string, Totals>();
      if (missionIds.length > 0) {
        const { data: totalsData, error: totalsError } = await supabase
          .from('b2b_sourcing_mission_totals')
          .select('*')
          .in('mission_id', missionIds);
        if (totalsError) throw new Error(totalsError.message);
        totalsByMission = new Map((totalsData || []).map((t: Totals) => [t.mission_id, t]));
      }

      // Pièces de chaque mission : marge réelle calculée comme dans la fiche
      // (SourcingMissionDetailModal) — prix imposé (custom_reseller_price)
      // sinon floor(coût × (1 + marge par défaut de la mission)).
      type ItemRow = { mission_id: string; cost_price: number | null; custom_reseller_price: number | null; locked_unit_price: number | null; status: string };
      const itemsByMission = new Map<string, ItemRow[]>();
      if (missionIds.length > 0) {
        const { data: itemsData, error: itemsError } = await supabase
          .from('b2b_sourcing_items')
          .select('mission_id, cost_price, custom_reseller_price, locked_unit_price, status')
          .in('mission_id', missionIds)
          .neq('status', 'cancelled');
        if (itemsError) throw new Error(itemsError.message);
        for (const item of (itemsData || []) as ItemRow[]) {
          const list = itemsByMission.get(item.mission_id) || [];
          list.push(item);
          itemsByMission.set(item.mission_id, list);
        }
      }
      const pricing = (row: Row) => {
        const advance = Number(row.advance_amount);
        const defaultMarginPercent: number | null = sourcingMarginPercent(advance, Number(row.allocated_cost_budget));
        let billed = 0;
        let cost = 0;
        let priced = 0;
        for (const item of itemsByMission.get(row.id) || []) {
          cost += Number(item.cost_price) || 0;
          const price = item.custom_reseller_price != null
            ? Number(item.custom_reseller_price)
            : item.locked_unit_price != null
            ? Number(item.locked_unit_price)
            : item.cost_price != null && defaultMarginPercent != null
              ? Math.floor(Number(item.cost_price) * (1 + defaultMarginPercent / 100))
              : null;
          if (price != null) {
            billed += price;
            priced += 1;
          }
        }
        return { billed_amount: billed, items_cost_amount: cost, priced_items_count: priced };
      };

      setMissions(
        rows.map((row) => {
          const totals = totalsByMission.get(row.id);
          return {
            ...row,
            company_name: row.resellers?.company_name || '—',
            requester: row.requester,
            consumed_cost_amount: Number(totals?.consumed_cost_amount) || 0,
            remaining_cost_budget: totals ? Number(totals.remaining_cost_budget) : Number(row.allocated_cost_budget),
            items_count: totals?.items_count || 0,
            gross_margin: Number(row.advance_amount) - Number(row.allocated_cost_budget),
            ...pricing(row),
          };
        })
      );
    } catch (err) {
      console.error('Erreur lors du chargement des missions de sourcing:', err);
      setError(err instanceof Error ? err.message : 'Erreur inconnue');
    } finally {
      setLoading(false);
    }
  }, [resellerId]);

  const createMission = async (input: SourcingMissionInput): Promise<{ success: boolean; error?: string; warning?: string }> => {
    const { data: created, error: insertError } = await supabase.from('b2b_sourcing_missions').insert({
      reseller_id: input.reseller_id,
      user_id: input.user_id || null,
      title: input.title.trim(),
      advance_amount: input.advance_amount,
      allocated_cost_budget: input.allocated_cost_budget,
      payment_method: input.payment_method?.trim() || null,
      paid_at: input.paid_at || null,
      // Avance déjà encaissée (saisie manuelle) : tout le budget est payé.
      paid_amount: input.paid_at ? input.advance_amount : 0,
      notes: input.notes?.trim() || null,
    }).select('id').single();

    if (insertError) return { success: false, error: insertError.message };

    // La mission existe : un échec de facturation ne doit jamais faire
    // recréer la mission (doublon) — simple avertissement, la facture se
    // réémet depuis le détail de la mission.
    let warning: string | undefined;
    if (input.emit_advance_invoice && created?.id) {
      const result = await emitAdvanceInvoice(
        created.id,
        input.advance_invoice_amount !== undefined ? { amount: input.advance_invoice_amount } : {}
      );
      if (!result.success) warning = `Mission créée, mais la facture d'avance n'a pas pu être émise : ${result.error}`;
      else if (result.email_error) warning = `Facture d'avance émise, mais l'email au membre n'est pas parti : ${result.email_error}`;
    }
    await fetchMissions();
    return { success: true, warning };
  };

  const updateMission = async (id: string, input: SourcingMissionInput): Promise<{ success: boolean; error?: string }> => {
    const { error: updateError } = await supabase.from('b2b_sourcing_missions').update({
      reseller_id: input.reseller_id,
      user_id: input.user_id || null,
      title: input.title.trim(),
      advance_amount: input.advance_amount,
      allocated_cost_budget: input.allocated_cost_budget,
      payment_method: input.payment_method?.trim() || null,
      paid_at: input.paid_at || null,
      ...(input.paid_at ? { paid_amount: input.advance_amount } : {}),
      notes: input.notes?.trim() || null,
    }).eq('id', id);

    if (updateError) return { success: false, error: updateError.message };
    await fetchMissions();
    return { success: true };
  };

  const setMissionStatus = async (id: string, status: 'active' | 'completed' | 'cancelled'): Promise<{ success: boolean; error?: string }> => {
    // Clôture par l'admin : génère aussi la commande de la mission (0197),
    // sans quoi les pièces ne pourraient jamais être réceptionnées ni
    // livrées. Sert aussi pour une mission déjà clôturée sans commande.
    if (status === 'completed') {
      const { error: rpcError } = await supabase.rpc('admin_generate_sourcing_order', { p_mission_id: id });
      if (rpcError) return { success: false, error: rpcError.message };
      await fetchMissions();
      return { success: true };
    }
    const { error: updateError } = await supabase.from('b2b_sourcing_missions').update({ status }).eq('id', id);
    if (updateError) return { success: false, error: updateError.message };
    await fetchMissions();
    return { success: true };
  };

  const setMissionPublished = async (id: string, published: boolean): Promise<{ success: boolean; error?: string }> => {
    const { error: updateError } = await supabase
      .from('b2b_sourcing_missions')
      .update({ is_published_to_reseller: published, ...(published ? { published_at: new Date().toISOString() } : {}) })
      .eq('id', id);
    if (updateError) return { success: false, error: updateError.message };
    await fetchMissions();
    return { success: true };
  };

  const setMissionShowUnitPrices = async (id: string, show: boolean): Promise<{ success: boolean; error?: string }> => {
    const { error: updateError } = await supabase.from('b2b_sourcing_missions').update({ show_unit_prices: show }).eq('id', id);
    if (updateError) return { success: false, error: updateError.message };
    await fetchMissions();
    return { success: true };
  };

  const cancelValidation = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const { error: rpcError } = await supabase.rpc('admin_cancel_sourcing_validation', { p_mission_id: id });
    if (rpcError) return { success: false, error: rpcError.message };
    await fetchMissions();
    return { success: true };
  };

  const deleteMission = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const { error: rpcError } = await supabase.rpc('admin_delete_sourcing_mission', { p_mission_id: id });
    if (rpcError) return { success: false, error: rpcError.message };
    await fetchMissions();
    return { success: true };
  };

  useEffect(() => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    fetchMissions();
  }, [isAdmin, fetchMissions]);

  return { missions, loading, error, refresh: fetchMissions, createMission, updateMission, setMissionStatus, setMissionPublished, setMissionShowUnitPrices, cancelValidation, deleteMission };
};
