import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, AlertCircle, Search } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { SourcingMission, SourcingMissionInput } from '../../../hooks/useSourcingMissions';
import { useResellers, ResellerContact } from '../../../hooks/useResellers';

interface PersonHit {
  profile_id: string;
  reseller_id: string;
  company_name: string;
  name: string;
  email: string;
}

const norm = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

interface CreateSourcingMissionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (input: SourcingMissionInput) => Promise<{ success: boolean; error?: string; warning?: string }>;
  /** Fixe l'entreprise (ouverture depuis l'onglet de la fiche revendeur) — masque le sélecteur entreprise. */
  fixedReseller?: { id: string; company_name: string };
  /** Présent en mode édition : pré-remplit le formulaire, entreprise verrouillée. */
  editingMission?: SourcingMission | null;
}

const toDateInputValue = (iso: string | null): string => (iso ? iso.slice(0, 10) : '');

export const CreateSourcingMissionModal: React.FC<CreateSourcingMissionModalProps> = ({ isOpen, onClose, onSubmit, fixedReseller, editingMission }) => {
  // Entreprise verrouillée uniquement en mode contextuel (ouverture depuis la
  // fiche d'un revendeur précis, fixedReseller) — changer de société n'aurait
  // alors aucun sens puisqu'on est déjà dans SA fiche. En édition "libre"
  // (liste globale des missions), l'entreprise reste modifiable comme les
  // autres champs : liste complète chargée pour le choix.
  const lockedReseller = fixedReseller;
  const { resellers, fetchContacts } = useResellers(isOpen && !lockedReseller);
  const [resellerId, setResellerId] = useState('');
  const [contacts, setContacts] = useState<ResellerContact[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [userId, setUserId] = useState('');
  // Recherche directe d'une personne (toutes entreprises) : remplit
  // l'entreprise puis le sous-compte choisi.
  const [people, setPeople] = useState<PersonHit[]>([]);
  const [personQuery, setPersonQuery] = useState('');
  const pendingUserRef = useRef<string | null>(null);

  const [title, setTitle] = useState('');
  const [advanceAmount, setAdvanceAmount] = useState('');
  const [allocatedCostBudget, setAllocatedCostBudget] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [paidAt, setPaidAt] = useState('');
  const [notes, setNotes] = useState('');
  // Création : facture d'avance émise sur Qonto pour demander le paiement (0196).
  const [emitAdvanceInvoice, setEmitAdvanceInvoice] = useState(true);
  // Avance en plusieurs fois (0220) : montant de cette première facture, vide = tout le budget.
  const [firstInvoiceAmount, setFirstInvoiceAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setResellerId(lockedReseller?.id || editingMission?.reseller_id || '');
    setTitle(editingMission?.title || '');
    setAdvanceAmount(editingMission ? String(editingMission.advance_amount) : '');
    setAllocatedCostBudget(editingMission ? String(editingMission.allocated_cost_budget) : '');
    setPaymentMethod(editingMission?.payment_method || '');
    setPaidAt(toDateInputValue(editingMission?.paid_at || null));
    setNotes(editingMission?.notes || '');
    setEmitAdvanceInvoice(!editingMission);
    setFirstInvoiceAmount('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, editingMission]);

  useEffect(() => {
    if (!isOpen || lockedReseller) return;
    let mounted = true;
    supabase
      .from('reseller_contacts')
      .select('profile_id, reseller_id, resellers!inner(company_name), profiles!inner(first_name, last_name, email)')
      .then(({ data }) => {
        if (!mounted || !data) return;
        type Row = { profile_id: string; reseller_id: string; resellers: { company_name: string }; profiles: { first_name: string | null; last_name: string | null; email: string | null } };
        setPeople((data as unknown as Row[]).map((r) => ({
          profile_id: r.profile_id,
          reseller_id: r.reseller_id,
          company_name: r.resellers?.company_name || '',
          name: [r.profiles?.first_name, r.profiles?.last_name].filter(Boolean).join(' '),
          email: r.profiles?.email || '',
        })));
      });
    return () => {
      mounted = false;
    };
  }, [isOpen, lockedReseller]);

  const personHits = useMemo(() => {
    const words = norm(personQuery).split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    return people
      .filter((p) => {
        const hay = norm(p.name + ' ' + p.email + ' ' + p.company_name);
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 8);
  }, [people, personQuery]);

  const pickPerson = (p: PersonHit) => {
    setPersonQuery('');
    if (p.reseller_id === resellerId) {
      setUserId(p.profile_id);
      return;
    }
    pendingUserRef.current = p.profile_id;
    setResellerId(p.reseller_id);
  };

  // Sous-comptes rechargés dynamiquement dès que l'entreprise change (fixe
  // ou choisie dans le sélecteur) — même pattern que ResellerDetail.tsx.
  useEffect(() => {
    if (!isOpen || !resellerId) {
      setContacts([]);
      if (!editingMission) setUserId('');
      return;
    }
    let mounted = true;
    setLoadingContacts(true);
    fetchContacts(resellerId)
      .then((data) => {
        if (!mounted) return;
        setContacts(data);
        // Ne reprendre le demandeur d'origine que si l'entreprise n'a pas
        // changé — sinon (admin qui corrige la société de la mission) c'est
        // un profile_id d'une autre entreprise, invalide pour ce sélecteur.
        const keepOriginalRequester = editingMission && resellerId === editingMission.reseller_id;
        const picked = pendingUserRef.current;
        pendingUserRef.current = null;
        setUserId(
          picked && data.some((c) => c.profile_id === picked)
            ? picked
            : keepOriginalRequester
            ? editingMission!.user_id || data.find((c) => c.is_primary)?.profile_id || ''
            : data.find((c) => c.is_primary)?.profile_id || ''
        );
      })
      .finally(() => {
        if (mounted) setLoadingContacts(false);
      });
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, resellerId]);

  const reset = () => {
    setResellerId('');
    setContacts([]);
    setUserId('');
    setPersonQuery('');
    setTitle('');
    setAdvanceAmount('');
    setAllocatedCostBudget('');
    setPaymentMethod('');
    setPaidAt('');
    setNotes('');
    setError('');
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const parsedAdvance = Number(advanceAmount);
  const parsedCostBudget = Number(allocatedCostBudget);
  // Avance à 0 possible (0321) : mission ouverte pour déposer des pièces, budget ajouté ensuite par allonge.
  const noAdvance = advanceAmount.trim() !== '' && parsedAdvance === 0;
  const hasValidAmounts = Number.isFinite(parsedAdvance) && parsedAdvance > 0 && Number.isFinite(parsedCostBudget) && parsedCostBudget >= 0;
  const estimatedMargin = hasValidAmounts ? parsedAdvance - parsedCostBudget : null;
  const estimatedMarginPercent = estimatedMargin !== null && parsedAdvance > 0 ? (estimatedMargin / parsedAdvance) * 100 : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resellerId) {
      setError("L'entreprise est requise");
      return;
    }
    if (!title.trim()) {
      setError('Le titre de la mission est requis');
      return;
    }
    if (!userId) {
      // Un sourcing est nominatif à UN sous-compte précis (jamais visible
      // par le reste de l'entreprise, voir 0120) : impossible de laisser
      // "Non précisé" désormais, une mission sans demandeur ne serait
      // affichée à personne côté portail revendeur.
      setError('Le demandeur (sous-compte) est requis');
      return;
    }
    if (advanceAmount.trim() === '' || !Number.isFinite(parsedAdvance) || parsedAdvance < 0) {
      setError("Le montant de l'avance est invalide (0 si pas encore d'avance)");
      return;
    }
    if (!Number.isFinite(parsedCostBudget) || parsedCostBudget < 0) {
      setError("Le budget alloué aux achats est invalide");
      return;
    }

    const parsedFirstInvoice = firstInvoiceAmount.trim() ? Number(firstInvoiceAmount.replace(',', '.')) : undefined;
    if (!editingMission && emitAdvanceInvoice && parsedAdvance > 0 && parsedFirstInvoice !== undefined) {
      if (!parsedFirstInvoice || parsedFirstInvoice <= 0) {
        setError('Le montant de la première facture est invalide');
        return;
      }
      if (parsedFirstInvoice > parsedAdvance) {
        setError("La première facture ne peut pas dépasser le montant total de l'avance");
        return;
      }
    }

    setSubmitting(true);
    setError('');
    const result = await onSubmit({
      reseller_id: resellerId,
      user_id: userId || undefined,
      title: title.trim(),
      advance_amount: parsedAdvance,
      allocated_cost_budget: parsedCostBudget,
      payment_method: paymentMethod.trim() || undefined,
      paid_at: paidAt ? new Date(paidAt).toISOString() : undefined,
      notes: notes.trim() || undefined,
      emit_advance_invoice: !editingMission && emitAdvanceInvoice && parsedAdvance > 0,
      advance_invoice_amount: !editingMission && emitAdvanceInvoice && parsedAdvance > 0 && parsedFirstInvoice !== undefined ? Math.round(parsedFirstInvoice * 100) / 100 : undefined,
    });
    setSubmitting(false);

    if (!result.success) {
      setError(result.error || (editingMission ? 'Erreur lors de la mise à jour de la mission' : 'Erreur lors de la création de la mission'));
      return;
    }
    if (result.warning) alert(result.warning);
    handleClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="fixed inset-0 bg-black bg-opacity-25" onClick={handleClose} />
      <div className="flex min-h-full items-center justify-center p-4">
        <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between p-5 border-b border-gray-100">
            <h3 className="text-base font-semibold text-gray-900">
              {editingMission ? 'Modifier la mission' : 'Nouvelle avance / Mission de sourcing'}
            </h3>
            <button onClick={handleClose} className="p-1 text-gray-400 hover:text-gray-600 rounded-lg transition-colors">
              <X className="h-5 w-5" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="p-5 space-y-4">
            {!lockedReseller && (
              <div className="relative">
                <label htmlFor="mission-person-search" className="block text-sm font-medium text-gray-700 mb-1">Rechercher la personne</label>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    id="mission-person-search"
                    type="search"
                    autoComplete="off"
                    value={personQuery}
                    onChange={(e) => setPersonQuery(e.target.value)}
                    placeholder="Nom, prénom ou email"
                    className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm"
                  />
                </div>
                {personQuery.trim() && (
                  <div className="absolute z-10 mt-1 w-full max-h-64 overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-lg">
                    {personHits.length === 0 ? (
                      <p className="px-3 py-2 text-sm text-gray-500">Aucune personne trouvée</p>
                    ) : (
                      personHits.map((p) => (
                        <button
                          key={p.reseller_id + p.profile_id}
                          type="button"
                          onClick={() => pickPerson(p)}
                          className="block w-full px-3 py-2 text-left hover:bg-gray-50"
                        >
                          <span className="block text-sm font-medium text-gray-900">{p.name || p.email}</span>
                          <span className="block text-xs text-gray-500">{p.company_name}{p.email ? ' · ' + p.email : ''}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {lockedReseller ? (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Entreprise</label>
                <p className="text-sm text-gray-900 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">{lockedReseller.company_name}</p>
              </div>
            ) : (
              <div>
                <label htmlFor="mission-reseller" className="block text-sm font-medium text-gray-700 mb-1">Entreprise</label>
                <select
                  id="mission-reseller"
                  value={resellerId}
                  onChange={(e) => setResellerId(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm bg-white"
                  required
                >
                  <option value="">Choisir une entreprise...</option>
                  {resellers.map((r) => (
                    <option key={r.id} value={r.id}>{r.company_name}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="mission-requester" className="block text-sm font-medium text-gray-700 mb-1">
                Demandeur (sous-compte) <span className="text-red-500">*</span>
              </label>
              <p className="text-xs text-gray-500 mb-1">
                Cette mission ne sera visible que par ce sous-compte, jamais par le reste de l'entreprise.
              </p>
              <select
                id="mission-requester"
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                disabled={!resellerId || loadingContacts}
                required
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm bg-white disabled:bg-gray-50 disabled:text-gray-400"
              >
                <option value="" disabled>Sélectionner un sous-compte...</option>
                {contacts.map((c) => (
                  <option key={c.id} value={c.profile_id}>
                    {c.first_name} {c.last_name} — {c.email}{c.is_primary ? ' (Principal)' : ''}
                  </option>
                ))}
              </select>
              {!resellerId && (
                <p className="text-xs text-gray-400 mt-1">Choisis d'abord une entreprise pour voir ses sous-comptes.</p>
              )}
            </div>

            <div>
              <label htmlFor="mission-title" className="block text-sm font-medium text-gray-700 mb-1">Titre de la mission</label>
              <input
                id="mission-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex : Sourcing Japon Automne 2026"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="mission-advance" className="block text-sm font-medium text-gray-700 mb-1">Montant de l'avance</label>
                <div className="relative">
                  <input
                    id="mission-advance"
                    type="number"
                    min="0"
                    step="0.01"
                    value={advanceAmount}
                    onChange={(e) => setAdvanceAmount(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent pr-8 text-sm"
                    placeholder="Ex : 5000 (ou 0)"
                    required
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">€</span>
                </div>
              </div>
              <div>
                <label htmlFor="mission-cost-budget" className="block text-sm font-medium text-gray-700 mb-1">Budget alloué aux achats</label>
                <div className="relative">
                  <input
                    id="mission-cost-budget"
                    type="number"
                    min="0"
                    step="0.01"
                    value={allocatedCostBudget}
                    onChange={(e) => setAllocatedCostBudget(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent pr-8 text-sm"
                    placeholder="Ex : 3800"
                    required
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">€</span>
                </div>
              </div>
            </div>
            <p className="text-xs text-gray-400 -mt-2">
              L'avance alimente le CA B2B dès qu'une date de paiement est renseignée. Le budget d'achat est l'enveloppe consommée par les pièces sourcées — jamais l'avance elle-même.
              {' '}Avance à 0 : la mission est ouverte sans budget pour y déposer des pièces, tu ajoutes ensuite le budget avec « Allonge de budget ».
            </p>

            {estimatedMargin !== null && (
              <div className={`rounded-lg p-3 border flex items-center justify-between ${estimatedMargin < 0 ? 'bg-red-50 border-red-200' : 'bg-green-50 border-green-200'}`}>
                <span className={`text-sm font-medium ${estimatedMargin < 0 ? 'text-red-800' : 'text-green-800'}`}>Marge brute estimée</span>
                <span className={`text-sm font-semibold ${estimatedMargin < 0 ? 'text-red-700' : 'text-green-700'}`}>
                  {estimatedMargin.toFixed(2)} € {estimatedMarginPercent !== null && `(${estimatedMarginPercent.toFixed(0)}%)`}
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 -mb-2">
                <p className="text-xs text-gray-500">Avance déjà encaissée ? Renseigne la date — sinon laisse vide, elle se remplit quand la facture Qonto est payée.</p>
              </div>
              <div>
                <label htmlFor="mission-payment-method" className="block text-sm font-medium text-gray-700 mb-1">Moyen de paiement</label>
                <input
                  id="mission-payment-method"
                  type="text"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  placeholder="Ex : Virement"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm"
                />
              </div>
              <div>
                <label htmlFor="mission-paid-at" className="block text-sm font-medium text-gray-700 mb-1">Date de paiement</label>
                <input
                  id="mission-paid-at"
                  type="date"
                  value={paidAt}
                  onChange={(e) => setPaidAt(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm"
                />
              </div>
            </div>

            <div>
              <label htmlFor="mission-notes" className="block text-sm font-medium text-gray-700 mb-1">Notes</label>
              <textarea
                id="mission-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent resize-none text-sm"
                placeholder="Ex : brief transmis par le client, préférences de marques..."
              />
            </div>

            {!editingMission && !noAdvance && (
              <label className="flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={emitAdvanceInvoice}
                  onChange={(e) => setEmitAdvanceInvoice(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-900"
                />
                <span>
                  Émettre la facture d'avance sur Qonto
                  <span className="block text-xs text-gray-500">
                    Facture à régler par virement sous 7 jours, envoyée au membre par email depuis nepasrepondre@ozeparis.com (inutile de l'envoyer depuis Qonto).
                    Tu peux ne facturer qu'une partie : les factures suivantes s'émettent depuis la fiche de la mission, jusqu'au montant total.
                    L'avance passe en « encaissée » quand Qonto voit tout le montant payé.
                  </span>
                  {emitAdvanceInvoice && (
                    <span className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-gray-700">Montant de cette facture</span>
                      <span className="relative">
                        <input
                          value={firstInvoiceAmount}
                          onChange={(e) => setFirstInvoiceAmount(e.target.value)}
                          inputMode="decimal"
                          placeholder={advanceAmount || 'Tout'}
                          className="w-32 rounded-lg border border-gray-300 bg-white py-1.5 pl-3 pr-7 text-right text-sm tabular-nums focus:border-gray-400 focus:outline-none"
                        />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400">€</span>
                      </span>
                      <span className="text-xs text-gray-500">vide = tout le montant de l'avance</span>
                    </span>
                  )}
                </span>
              </label>
            )}

            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2">
                <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
                <p className="text-sm text-red-700">{error}</p>
              </div>
            )}

            <div className="flex justify-end space-x-3 pt-2">
              <button type="button" onClick={handleClose} className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors text-sm">
                Annuler
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors disabled:opacity-50 text-sm font-medium"
              >
                {submitting ? 'Enregistrement...' : editingMission ? 'Enregistrer' : 'Créer la mission'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};

export default CreateSourcingMissionModal;
