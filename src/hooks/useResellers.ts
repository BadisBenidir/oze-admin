import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { invokeEdgeFunction } from '../utils/invokeEdgeFunction';
import type { AppPresenceFields } from '../components/ui/AppPresence';

export type LegalStatus = 'individual' | 'sole_proprietorship' | 'company';

export interface Reseller {
  id: string;
  company_name: string;
  legal_id: string | null;
  /** 'discovery' (0147) : accès en lecture seule à tout l'espace B2B, aucun
   * achat/enchère possible — voir current_reseller_id()/reseller_can_transact(). */
  status: 'pending' | 'active' | 'suspended' | 'deleted' | 'discovery';
  contact_email: string | null;
  contact_phone: string | null;
  billing_address: Record<string, unknown> | null;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  country: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  contacts_count: number;
  /** 'subscriber' (0167) : créé automatiquement après souscription d'un pass
   * sur la landing — listé à part (« Abonnés »). Absent avant la migration. */
  account_type?: 'company' | 'subscriber';
  subscription_plan?: 'drops' | 'revendeur' | null;
  subscription_status?: string | null;
  subscription_current_period_end?: string | null;
  subscription_cancel_at_period_end?: boolean;
  /** Prix mensuel de son abonnement (ancien tarif conservé après une hausse, 0219). */
  subscription_amount?: number | string | null;
  /** Pass programmé à la prochaine échéance (0174). */
  subscription_pending_plan?: 'drops' | 'revendeur' | null;
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
}

export interface ResellerFormData {
  company_name: string;
  legal_id: string;
  contact_email: string;
  contact_phone: string;
  notes: string;
  address: string;
  postal_code: string;
  city: string;
  country: string;
}

export const emptyResellerForm: ResellerFormData = {
  company_name: '',
  legal_id: '',
  contact_email: '',
  contact_phone: '',
  notes: '',
  address: '',
  postal_code: '',
  city: '',
  country: 'France',
};

export interface ResellerContact extends AppPresenceFields {
  id: string;
  reseller_id: string;
  profile_id: string;
  is_primary: boolean;
  /** Accès en lecture seule aux drops encore planifiés (0129) — jamais un
   * droit d'achat, voir b2b_catalog / cart_items_guard_purchasable. */
  can_preview_drops: boolean;
  /** Nom, email et entreprise masqués dans l'en-tête de l'espace revendeur (0181). */
  hide_identity: boolean;
  /** Groupe d'accès choisi par le contact principal (0211). */
  member_group: number | null;
  /** Abonnement résilié par l'admin (0237) : espace en consultation seule. */
  access_revoked_at: string | null;
  created_at: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  address: string | null;
  city: string | null;
  postal_code: string | null;
  country: string | null;
  /** Solde individuel de CE sous-compte (profiles.wallet_balance) — jamais partagé entre contacts d'une même société. */
  wallet_balance: number;
  /** Statut juridique (0109) — indépendant PAR SOUS-COMPTE, jamais partagé
   * entre contacts d'un même reseller_id (chaque login déclare le sien).
   * Null tant que ni l'admin ni le revendeur ne l'ont renseigné (bloque
   * commande/enchère côté revendeur, voir CartPage.tsx / Auctions.tsx). */
  legal_status: LegalStatus | null;
  legal_entity_name: string | null;
  siret: string | null;
  vat_number: string | null;
  legal_form: string | null;
  legal_address: string | null;
  legal_city: string | null;
  legal_postal_code: string | null;
  legal_country: string | null;
}

export interface ContactProfileUpdate {
  first_name: string;
  last_name: string;
  phone: string;
  address: string;
  city: string;
  postal_code: string;
  country: string;
  legal_status: LegalStatus | '';
  legal_entity_name: string;
  siret: string;
  vat_number: string;
  legal_form: string;
  legal_address: string;
  legal_city: string;
  legal_postal_code: string;
  legal_country: string;
}

interface UseResellersResult {
  resellers: Reseller[];
  loading: boolean;
  error: string | null;
  refreshResellers: () => Promise<void>;
  createReseller: (data: ResellerFormData) => Promise<{ success: boolean; error?: string; id?: string }>;
  updateReseller: (id: string, data: Partial<ResellerFormData>) => Promise<{ success: boolean; error?: string }>;
  updateResellerStatus: (id: string, status: Reseller['status']) => Promise<{ success: boolean; error?: string }>;
  deleteReseller: (id: string) => Promise<{ success: boolean; error?: string }>;
  fetchContacts: (resellerId: string) => Promise<ResellerContact[]>;
  inviteContact: (resellerId: string, email: string, firstName: string, lastName: string, password?: string, isPrimary?: boolean) => Promise<{ success: boolean; error?: string; convertedExistingAccount?: boolean }>;
  removeContact: (contactId: string) => Promise<{ success: boolean; error?: string }>;
  resetContactPassword: (profileId: string, password: string) => Promise<{ success: boolean; error?: string }>;
  updateContactEmail: (profileId: string, newEmail: string) => Promise<{ success: boolean; error?: string }>;
  updateContactProfile: (profileId: string, data: ContactProfileUpdate) => Promise<{ success: boolean; error?: string }>;
  updateContactCanPreviewDrops: (contactId: string, value: boolean) => Promise<{ success: boolean; error?: string }>;
  updateContactHideIdentity: (contactId: string, value: boolean) => Promise<{ success: boolean; error?: string }>;
}

export const useResellers = (isAuthenticated: boolean = false): UseResellersResult => {
  const [resellers, setResellers] = useState<Reseller[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchResellers = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const { data, error: fetchError } = await supabase
        .from('resellers')
        .select('*, reseller_contacts(count)')
        .neq('status', 'deleted')
        .order('created_at', { ascending: false });

      if (fetchError) {
        throw new Error(fetchError.message);
      }

      const transformed: Reseller[] = (data || []).map((r: Reseller & { reseller_contacts: { count: number }[] }) => ({
        ...r,
        contacts_count: r.reseller_contacts?.[0]?.count ?? 0,
      }));

      setResellers(transformed);
    } catch (err) {
      console.error('Erreur lors du chargement des revendeurs:', err);
      setError(err instanceof Error ? err.message : 'Erreur inconnue');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshResellers = async () => {
    await fetchResellers();
  };

  const createReseller = async (data: ResellerFormData): Promise<{ success: boolean; error?: string; id?: string }> => {
    try {
      const { data: inserted, error: insertError } = await supabase
        .from('resellers')
        .insert([{
          company_name: data.company_name.trim(),
          legal_id: data.legal_id || null,
          contact_email: data.contact_email || null,
          contact_phone: data.contact_phone || null,
          notes: data.notes || null,
          address: data.address.trim() || null,
          postal_code: data.postal_code.trim() || null,
          city: data.city.trim() || null,
          country: data.country.trim() || null,
        }])
        .select('id')
        .single();

      if (insertError) {
        throw new Error(insertError.message);
      }

      await fetchResellers();
      return { success: true, id: inserted.id };
    } catch (err) {
      console.error('Erreur lors de la création du revendeur:', err);
      return { success: false, error: err instanceof Error ? err.message : 'Erreur inconnue' };
    }
  };

  const updateReseller = async (id: string, data: Partial<ResellerFormData>): Promise<{ success: boolean; error?: string }> => {
    try {
      const payload: Record<string, unknown> = { ...data };
      if (data.legal_id !== undefined) payload.legal_id = data.legal_id || null;
      if (data.contact_email !== undefined) payload.contact_email = data.contact_email || null;
      if (data.contact_phone !== undefined) payload.contact_phone = data.contact_phone || null;
      if (data.notes !== undefined) payload.notes = data.notes || null;
      if (data.address !== undefined) payload.address = data.address.trim() || null;
      if (data.postal_code !== undefined) payload.postal_code = data.postal_code.trim() || null;
      if (data.city !== undefined) payload.city = data.city.trim() || null;
      if (data.country !== undefined) payload.country = data.country.trim() || null;

      const { error: updateError } = await supabase
        .from('resellers')
        .update(payload)
        .eq('id', id);

      if (updateError) {
        throw new Error(updateError.message);
      }

      await fetchResellers();
      return { success: true };
    } catch (err) {
      console.error('Erreur lors de la mise à jour du revendeur:', err);
      return { success: false, error: err instanceof Error ? err.message : 'Erreur inconnue' };
    }
  };

  const updateResellerStatus = async (id: string, status: Reseller['status']): Promise<{ success: boolean; error?: string }> => {
    try {
      const { error: updateError } = await supabase
        .from('resellers')
        .update({ status })
        .eq('id', id);

      if (updateError) {
        throw new Error(updateError.message);
      }

      await fetchResellers();
      return { success: true };
    } catch (err) {
      console.error('Erreur lors du changement de statut du revendeur:', err);
      return { success: false, error: err instanceof Error ? err.message : 'Erreur inconnue' };
    }
  };

  // "Supprimer" un revendeur ne l'efface JAMAIS physiquement : dès qu'il a la
  // moindre commande, transaction de portefeuille ou cadeau fidélité (donc
  // presque toujours), un vrai DELETE échoue sur une contrainte FK — et même
  // sans ça, effacer cet historique casserait la comptabilité. La fonction
  // désactive à la place : accès Auth de tous ses contacts révoqué, statut
  // passé à 'deleted' (masqué de la liste), commandes/portefeuille/cadeaux
  // intacts. Voir supabase/functions/deactivate-reseller.
  const deleteReseller = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const { error } = await invokeEdgeFunction('deactivate-reseller', { reseller_id: id });
    if (error) {
      return { success: false, error };
    }
    await fetchResellers();
    return { success: true };
  };

  const fetchContacts = async (resellerId: string): Promise<ResellerContact[]> => {
    const { data, error: fetchError } = await supabase
      .from('reseller_contacts')
      .select(`
        id, reseller_id, profile_id, is_primary, can_preview_drops, hide_identity, member_group, access_revoked_at, created_at,
        profiles!inner(
          first_name, last_name, email, phone, address, city, postal_code, country, wallet_balance,
          legal_status, legal_entity_name, siret, vat_number, legal_form, legal_address, legal_city, legal_postal_code, legal_country,
          signup_app, last_public_seen_at, last_b2b_seen_at
        )
      `)
      .eq('reseller_id', resellerId)
      .order('created_at', { ascending: true });

    if (fetchError) {
      throw new Error(fetchError.message);
    }

    type ContactRow = {
      id: string;
      reseller_id: string;
      profile_id: string;
      is_primary: boolean;
      can_preview_drops: boolean;
      member_group: number | null;
      access_revoked_at: string | null;
      hide_identity: boolean;
      created_at: string;
      profiles: {
        first_name: string; last_name: string; email: string; wallet_balance: number;
        phone: string | null; address: string | null; city: string | null; postal_code: string | null; country: string | null;
        legal_status: LegalStatus | null; legal_entity_name: string | null; siret: string | null; vat_number: string | null; legal_form: string | null;
        legal_address: string | null; legal_city: string | null; legal_postal_code: string | null; legal_country: string | null;
      } & AppPresenceFields;
    };

    return ((data || []) as unknown as ContactRow[]).map((c) => ({
      id: c.id,
      reseller_id: c.reseller_id,
      profile_id: c.profile_id,
      is_primary: c.is_primary,
      can_preview_drops: c.can_preview_drops,
      hide_identity: Boolean(c.hide_identity),
      member_group: c.member_group ?? null,
      access_revoked_at: c.access_revoked_at ?? null,
      created_at: c.created_at,
      first_name: c.profiles.first_name,
      last_name: c.profiles.last_name,
      email: c.profiles.email,
      phone: c.profiles.phone,
      address: c.profiles.address,
      city: c.profiles.city,
      postal_code: c.profiles.postal_code,
      country: c.profiles.country,
      wallet_balance: Number(c.profiles.wallet_balance ?? 0),
      legal_status: c.profiles.legal_status,
      legal_entity_name: c.profiles.legal_entity_name,
      siret: c.profiles.siret,
      vat_number: c.profiles.vat_number,
      legal_form: c.profiles.legal_form,
      legal_address: c.profiles.legal_address,
      legal_city: c.profiles.legal_city,
      legal_postal_code: c.profiles.legal_postal_code,
      legal_country: c.profiles.legal_country,
      signup_app: c.profiles.signup_app ?? null,
      last_public_seen_at: c.profiles.last_public_seen_at ?? null,
      last_b2b_seen_at: c.profiles.last_b2b_seen_at ?? null,
    }));
  };

  const inviteContact = async (
    resellerId: string,
    email: string,
    firstName: string,
    lastName: string,
    password?: string,
    isPrimary?: boolean
  ): Promise<{ success: boolean; error?: string; convertedExistingAccount?: boolean }> => {
    const { data, error } = await invokeEdgeFunction<{ converted_existing_account?: boolean }>('invite-reseller-contact', {
      reseller_id: resellerId,
      email,
      first_name: firstName,
      last_name: lastName,
      password: password || undefined,
      is_primary: Boolean(isPrimary),
    });

    if (error) {
      console.error("Erreur lors de l'invitation du contact:", error);
      return { success: false, error };
    }
    return { success: true, convertedExistingAccount: data?.converted_existing_account };
  };

  const resetContactPassword = async (profileId: string, password: string): Promise<{ success: boolean; error?: string }> => {
    const { error } = await invokeEdgeFunction('reset-reseller-password', { profile_id: profileId, password });

    if (error) {
      console.error('Erreur lors de la réinitialisation du mot de passe:', error);
      return { success: false, error };
    }
    return { success: true };
  };

  const updateContactEmail = async (profileId: string, newEmail: string): Promise<{ success: boolean; error?: string }> => {
    const { error } = await invokeEdgeFunction('update-reseller-contact-email', { profile_id: profileId, new_email: newEmail });

    if (error) {
      console.error("Erreur lors du changement d'email:", error);
      return { success: false, error };
    }
    return { success: true };
  };

  const updateContactProfile = async (profileId: string, data: ContactProfileUpdate): Promise<{ success: boolean; error?: string }> => {
    const { error } = await invokeEdgeFunction('admin-update-contact-profile', { profile_id: profileId, ...data });
    if (error) {
      console.error('Erreur lors de la mise à jour du sous-compte:', error);
      return { success: false, error };
    }
    return { success: true };
  };

  // Direct .update() (comme updateResellerStatus), pas d'edge function : la
  // policy reseller_contacts_admin_all (for all using is_admin()) autorise
  // déjà l'UPDATE admin sur cette table, et can_preview_drops n'a aucune
  // conséquence sensible (contrairement à l'email/mot de passe du contact).
  const updateContactCanPreviewDrops = async (contactId: string, value: boolean): Promise<{ success: boolean; error?: string }> => {
    try {
      const { error: updateError } = await supabase
        .from('reseller_contacts')
        .update({ can_preview_drops: value })
        .eq('id', contactId);

      if (updateError) {
        throw new Error(updateError.message);
      }

      return { success: true };
    } catch (err) {
      console.error("Erreur lors de la mise à jour de l'accès avant-première:", err);
      return { success: false, error: err instanceof Error ? err.message : 'Erreur inconnue' };
    }
  };

  /** Masque / affiche le nom, l'email et l'entreprise dans l'en-tête de l'espace revendeur (0181). */
  const updateContactHideIdentity = async (contactId: string, value: boolean): Promise<{ success: boolean; error?: string }> => {
    const { error: updateError } = await supabase.from('reseller_contacts').update({ hide_identity: value }).eq('id', contactId);
    if (updateError) return { success: false, error: updateError.message };
    return { success: true };
  };

  const removeContact = async (contactId: string): Promise<{ success: boolean; error?: string }> => {
    const { error } = await invokeEdgeFunction('delete-reseller-contact', { contact_id: contactId });
    if (error) {
      console.error('Erreur lors de la suppression du contact:', error);
      return { success: false, error };
    }
    return { success: true };
  };

  useEffect(() => {
    if (!isAuthenticated) {
      setLoading(false);
      return;
    }

    fetchResellers();
  }, [isAuthenticated, fetchResellers]);

  return {
    resellers,
    loading,
    error,
    refreshResellers,
    createReseller,
    updateReseller,
    updateResellerStatus,
    deleteReseller,
    fetchContacts,
    inviteContact,
    removeContact,
    resetContactPassword,
    updateContactEmail,
    updateContactProfile,
    updateContactCanPreviewDrops,
    updateContactHideIdentity,
  };
};
