import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';

export interface SourcingItem {
  id: string;
  mission_id: string;
  product_id: string | null;
  title: string;
  brand: string | null;
  /** Prix de vente prévu — non saisi depuis le formulaire actuel (voir 0092), jamais utilisé pour la consommation du budget. */
  billed_price: number | null;
  /** Prix d'achat réel — seul montant imputé sur allocated_cost_budget (voir 0091). */
  cost_price: number | null;
  /** Prix revendeur imposé manuellement par un admin (voir 0152) — prévaut
   * sur le calcul automatique floor(cost_price * (1 + marge%)) dès qu'il
   * est renseigné. */
  custom_reseller_price: number | null;
  /** Prix revendeur figé à l'ajout de la pièce (voir 0322) — une allonge/nouvelle avance ne le recalcule pas. */
  locked_unit_price: number | null;
  /** Facture de pièces qui facture cette pièce (0325) ; null = pas encore facturée. */
  invoice_id?: string | null;
  status: 'sourced' | 'validated' | 'shipped' | 'cancelled';
  photos: string[];
  created_at: string;
  /** received_at : pièce déjà dans nos locaux (envoi partiel, 0310). */
  product: { id: string; name: string; images: string[]; main_image_index: number; received_at?: string | null } | null;
}

export interface SourcingItemInput {
  product_id?: string;
  title: string;
  brand?: string;
  cost_price: number;
  photos?: string[];
}

interface UseSourcingItemsResult {
  items: SourcingItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  addItem: (input: SourcingItemInput) => Promise<{ success: boolean; error?: string }>;
  /** Insère plusieurs pièces en une seule requête (sélection multiple depuis le stock, voir AddSourcingItemModal.tsx). */
  addItems: (inputs: SourcingItemInput[]) => Promise<{ success: boolean; error?: string }>;
  setItemStatus: (id: string, status: SourcingItem['status']) => Promise<{ success: boolean; error?: string }>;
  /** Détache/supprime définitivement une pièce de la mission. */
  removeItem: (id: string) => Promise<{ success: boolean; error?: string }>;
  /** Lie une pièce "à la volée" (product_id null) à une vraie fiche produit
   * existante — étape requise avant que le revendeur puisse valider la
   * mission (voir 0098_sourcing_validation_lifecycle.sql : la RPC de
   * validation bloque tant qu'un product_id manque, ce repo ne créant
   * jamais lui-même de marque/catégorie). */
  linkProduct: (itemId: string, productId: string) => Promise<{ success: boolean; error?: string }>;
  /** Écrase (ou retire, si null) le prix revendeur calculé pour cette pièce (voir 0152). */
  setCustomPrice: (itemId: string, price: number | null) => Promise<{ success: boolean; error?: string }>;
  /** Mélange aléatoirement l'ordre des pièces (admin + portail revendeur, voir 0324). */
  shuffleItems: () => Promise<{ success: boolean; error?: string }>;
}

/** Pièces sourcées pour UNE mission (voir 0089_b2b_sourcing_missions.sql). */
export const useSourcingItems = (missionId: string | null): UseSourcingItemsResult => {
  const [items, setItems] = useState<SourcingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchItems = useCallback(async () => {
    if (!missionId) {
      setItems([]);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const { data, error: fetchError } = await supabase
        .from('b2b_sourcing_items')
        .select('*, product:products(id, name, images, main_image_index, received_at)')
        .eq('mission_id', missionId)
        // Ordre du dernier « Mélanger » (0324) ; pièces ajoutées depuis (NULL) en tête.
        .order('sort_position', { ascending: true, nullsFirst: true })
        .order('created_at', { ascending: false });

      if (fetchError) throw new Error(fetchError.message);
      setItems((data || []) as unknown as SourcingItem[]);
    } catch (err) {
      console.error('Erreur lors du chargement des pièces sourcées:', err);
      setError(err instanceof Error ? err.message : 'Erreur inconnue');
    } finally {
      setLoading(false);
    }
  }, [missionId]);

  const addItem = async (input: SourcingItemInput): Promise<{ success: boolean; error?: string }> => {
    if (!missionId) return { success: false, error: 'Mission inconnue' };
    const { error: insertError } = await supabase.from('b2b_sourcing_items').insert({
      mission_id: missionId,
      product_id: input.product_id || null,
      title: input.title.trim(),
      brand: input.brand?.trim() || null,
      cost_price: input.cost_price,
      photos: input.photos || [],
    });

    if (insertError) return { success: false, error: insertError.message };
    await fetchItems();
    return { success: true };
  };

  const addItems = async (inputs: SourcingItemInput[]): Promise<{ success: boolean; error?: string }> => {
    if (!missionId) return { success: false, error: 'Mission inconnue' };
    if (inputs.length === 0) return { success: false, error: 'Aucun article sélectionné' };
    const { error: insertError } = await supabase.from('b2b_sourcing_items').insert(
      inputs.map((input) => ({
        mission_id: missionId,
        product_id: input.product_id || null,
        title: input.title.trim(),
        brand: input.brand?.trim() || null,
        cost_price: input.cost_price,
        photos: input.photos || [],
      }))
    );

    if (insertError) return { success: false, error: insertError.message };
    await fetchItems();
    return { success: true };
  };

  const setItemStatus = async (id: string, status: SourcingItem['status']): Promise<{ success: boolean; error?: string }> => {
    const { error: updateError } = await supabase.from('b2b_sourcing_items').update({ status }).eq('id', id);
    if (updateError) return { success: false, error: updateError.message };
    await fetchItems();
    return { success: true };
  };

  const removeItem = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const { error: deleteError } = await supabase.from('b2b_sourcing_items').delete().eq('id', id);
    if (deleteError) return { success: false, error: deleteError.message };
    await fetchItems();
    return { success: true };
  };

  const linkProduct = async (itemId: string, productId: string): Promise<{ success: boolean; error?: string }> => {
    const { error: updateError } = await supabase.from('b2b_sourcing_items').update({ product_id: productId }).eq('id', itemId);
    if (updateError) return { success: false, error: updateError.message };
    await fetchItems();
    return { success: true };
  };

  const setCustomPrice = async (itemId: string, price: number | null): Promise<{ success: boolean; error?: string }> => {
    const { error: updateError } = await supabase.from('b2b_sourcing_items').update({ custom_reseller_price: price }).eq('id', itemId);
    if (updateError) return { success: false, error: updateError.message };
    await fetchItems();
    return { success: true };
  };

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  const shuffleItems = useCallback(async () => {
    if (!missionId) return { success: false, error: 'Mission introuvable' };
    const { error: rpcError } = await supabase.rpc('admin_shuffle_sourcing_items', { p_mission_id: missionId });
    if (rpcError) return { success: false, error: rpcError.message };
    await fetchItems();
    return { success: true };
  }, [missionId, fetchItems]);

  return { items, loading, error, refresh: fetchItems, addItem, addItems, setItemStatus, removeItem, linkProduct, setCustomPrice, shuffleItems };
};
