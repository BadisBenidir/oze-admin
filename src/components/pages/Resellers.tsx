import React, { useEffect, useState } from 'react';
import { Card, CardContent } from '../ui/Card';
import { Badge } from '../ui/Badge';
import { Modal } from '../ui/Modal';
import { Toast } from '../ui/Toast';
import { ConfirmModal } from '../ui/ConfirmModal';
import { useResellers, Reseller, ResellerContact } from '../../hooks/useResellers';
import { useAdminAuth } from '../../hooks/useAdminAuth';
import { ResellerDetail } from './ResellerDetail';
import { ResellerFormModal } from './ResellerFormModal';
import { InviteLinkPanel } from '../reseller/InviteLinkPanel';
import { SubscriptionStats } from './b2b/SubscriptionStats';
import { useSubscriptionPromos, lifetimeFreeCode, expectedMonthlyAmount, signupPromoCode } from '../../hooks/useSubscriptionPromos';
import { PendingWalletDebitsButton } from './b2b/PendingWalletDebitsButton';
import { useCommunityPayers, useCommunityNonPayers, communityPayerName, CommunityPayer, CommunityNonPayer } from '../../hooks/useCommunityPayers';
import { generateSecurePassword } from '../../utils/generatePassword';
import { whatsappUrl } from '../../utils/whatsapp';

/** Section Abonnés : lignes affichées par groupe avant « Afficher plus ». */
const SECTION_PREVIEW = 5;
import {
  Building2,
  Plus,
  Eye,
  Trash2,
  AlertCircle,
  RefreshCw,
  Pause,
  Play,
  Users,
  UserPlus,
  Search,
  Mail,
  Phone,
  Glasses,
} from 'lucide-react';

const statusBadge = (status: Reseller['status']) => {
  switch (status) {
    case 'active':
      return <Badge variant="success">Actif</Badge>;
    case 'discovery':
      return <Badge variant="purple">Découverte</Badge>;
    case 'suspended':
      return <Badge variant="danger">Suspendu</Badge>;
    default:
      return <Badge variant="warning">En attente</Badge>;
  }
};

const PLAN_LABEL: Record<string, string> = { drops: 'Pass Drops', revendeur: 'Pass Revendeur' };

const formatShortDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : null;

interface ResellersProps {
  /** 'subscriber' : section « Abonnés » (comptes créés automatiquement après
   * souscription d'un pass sur la landing, 0167) — sinon les entreprises. */
  accountType?: 'company' | 'subscriber';
}

export const Resellers: React.FC<ResellersProps> = ({ accountType = 'company' }) => {
  const isSubscribers = accountType === 'subscriber';
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const { isAdmin } = useAdminAuth();
  const {
    resellers,
    loading,
    error,
    refreshResellers,
    updateResellerStatus,
    deleteReseller,
    fetchContacts,
    inviteContact,
    removeContact,
    updateContactCanPreviewDrops,
  } = useResellers(isAdmin);
  const promoData = useSubscriptionPromos(isSubscribers);
  const communityPayers = useCommunityPayers(isSubscribers);
  // Membres de communauté qui ne paient pas : accès gratuit ou achats bloqués.
  const communityNonPayers = useCommunityNonPayers(isSubscribers);
  const [subscriberTab, setSubscriberTab] = useState<'paying' | 'community' | 'free' | 'other'>('paying');

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | Reseller['status']>('all');
  const [viewingReseller, setViewingReseller] = useState<Reseller | null>(null);

  const [showCreateModal, setShowCreateModal] = useState(false);

  const [contactsReseller, setContactsReseller] = useState<Reseller | null>(null);
  const [contacts, setContacts] = useState<ResellerContact[]>([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [inviteMode, setInviteMode] = useState<'email' | 'password'>('email');
  const [inviteForm, setInviteForm] = useState({ email: '', first_name: '', last_name: '', password: '' });
  const [inviting, setInviting] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState<{ email: string; password: string } | null>(null);
  const [convertedNotice, setConvertedNotice] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [inviteCooldown, setInviteCooldown] = useState(0);
  const [contactToRemove, setContactToRemove] = useState<ResellerContact | null>(null);
  const [removingContact, setRemovingContact] = useState(false);
  const [removeContactError, setRemoveContactError] = useState<string | null>(null);
  const [togglingPreviewId, setTogglingPreviewId] = useState<string | null>(null);

  useEffect(() => {
    if (inviteCooldown <= 0) return;
    const timer = setInterval(() => setInviteCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer);
  }, [inviteCooldown]);

  const generatePassword = () => {
    setInviteForm((f) => ({ ...f, password: generateSecurePassword() }));
  };

  // Chaque section ne liste que son type de compte (account_type absent avant 0167 = entreprise).
  const scopedResellers = resellers.filter((r) => (r.account_type ?? 'company') === accountType);

  const filteredResellers = scopedResellers.filter((r) => {
    const matchesSearch =
      r.company_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (r.contact_email || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (r.contact_phone || '').replace(/\s/g, '').includes(searchTerm.replace(/\s/g, ''));
    const matchesStatus = statusFilter === 'all' || r.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const activeCount = scopedResellers.filter((r) => r.status === 'active').length;
  const pendingCount = scopedResellers.filter((r) => r.status === 'pending').length;

  const handleDelete = async (reseller: Reseller) => {
    if (
      window.confirm(
        `Supprimer le compte partenaire "${reseller.company_name}" ?\n\nCe compte disparaîtra de la liste et tous ses contacts perdront l'accès à pro.ozeparis.com. Ses commandes, son portefeuille et son historique restent conservés pour la comptabilité.`
      )
    ) {
      const result = await deleteReseller(reseller.id);
      if (!result.success) {
        alert(result.error || 'Erreur lors de la suppression');
      }
    }
  };

  const handleToggleStatus = async (reseller: Reseller) => {
    const newStatus = reseller.status === 'active' ? 'suspended' : 'active';
    await updateResellerStatus(reseller.id, newStatus);
  };

  // Accès découverte (0147) : lecture seule sur tout l'espace B2B, jamais
  // d'achat/enchère possible — voir current_reseller_id()/
  // reseller_can_transact(). Réversible : le toggle actif/suspendu
  // ci-dessus repasse déjà un compte 'discovery' à 'active' (car il n'égale
  // pas 'active'), pas besoin d'un bouton retour dédié.
  const handleSetDiscovery = async (reseller: Reseller) => {
    await updateResellerStatus(reseller.id, 'discovery');
  };

  const openContactsModal = async (reseller: Reseller) => {
    setContactsReseller(reseller);
    setInviteForm({ email: '', first_name: '', last_name: '', password: '' });
    setInviteMode('email');
    setCreatedCredentials(null);
    setContactsError(null);
    setContactsLoading(true);
    try {
      const data = await fetchContacts(reseller.id);
      setContacts(data);
    } catch (err) {
      setContactsError(err instanceof Error ? err.message : 'Erreur lors du chargement des contacts');
    } finally {
      setContactsLoading(false);
    }
  };

  const closeContactsModal = () => {
    setContactsReseller(null);
    setContacts([]);
    setContactsError(null);
    setCreatedCredentials(null);
    setConvertedNotice(null);
    setInviteCooldown(0);
    setContactToRemove(null);
    setRemoveContactError(null);
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactsReseller) return;
    if (!inviteForm.email.trim()) {
      setContactsError('L\'email est obligatoire');
      return;
    }
    if (inviteMode === 'password' && inviteForm.password.trim().length < 8) {
      setContactsError('Le mot de passe doit contenir au moins 8 caractères');
      return;
    }

    setInviting(true);
    setContactsError(null);
    setCreatedCredentials(null);
    setConvertedNotice(null);
    try {
      const result = await inviteContact(
        contactsReseller.id,
        inviteForm.email.trim(),
        inviteForm.first_name.trim(),
        inviteForm.last_name.trim(),
        inviteMode === 'password' ? inviteForm.password.trim() : undefined
      );
      if (result.success) {
        if (inviteMode === 'password') {
          setCreatedCredentials({ email: inviteForm.email.trim(), password: inviteForm.password.trim() });
        } else if (result.convertedExistingAccount) {
          setConvertedNotice(`${inviteForm.email.trim()} avait déjà un compte OZË Paris : accès pro activé immédiatement, aucun email envoyé — cette personne se connecte avec son mot de passe habituel.`);
        } else {
          setSuccessToast("L'invitation a bien été envoyée avec succès !");
          setInviteCooldown(30);
        }
        setInviteForm({ email: '', first_name: '', last_name: '', password: '' });
        const data = await fetchContacts(contactsReseller.id);
        setContacts(data);
        await refreshResellers();
      } else {
        setContactsError(result.error || 'Erreur lors de l\'invitation');
      }
    } finally {
      setInviting(false);
    }
  };

  const handleTogglePreviewAccess = async (contact: ResellerContact) => {
    setTogglingPreviewId(contact.id);
    const result = await updateContactCanPreviewDrops(contact.id, !contact.can_preview_drops);
    if (result.success) {
      setContacts((prev) => prev.map((c) => (c.id === contact.id ? { ...c, can_preview_drops: !c.can_preview_drops } : c)));
    } else {
      setContactsError(result.error || "Erreur lors de la mise à jour de l'accès avant-première");
    }
    setTogglingPreviewId(null);
  };

  const handleConfirmRemoveContact = async () => {
    if (!contactsReseller || !contactToRemove) return;
    setRemovingContact(true);
    setRemoveContactError(null);

    const result = await removeContact(contactToRemove.id);
    setRemovingContact(false);

    if (result.success) {
      setContactToRemove(null);
      const data = await fetchContacts(contactsReseller.id);
      setContacts(data);
      await refreshResellers();
    } else {
      setRemoveContactError(result.error || 'Erreur lors de la suppression du contact');
    }
  };

  if (viewingReseller) {
    return (
      <ResellerDetail
        reseller={viewingReseller}
        onBack={() => setViewingReseller(null)}
        onResellerUpdated={(updated) => {
          setViewingReseller(updated);
          refreshResellers();
        }}
      />
    );
  }

  // Section Abonnés : onglets Payants / Communauté / Accès gratuit / Autres,
  // 5 lignes puis « Afficher plus ». Partenaires : une seule liste complète.
  const ongoingSub = (r: Reseller) => ['active', 'trialing', 'past_due'].includes(r.subscription_status || '');
  const isFreeSub = (r: Reseller) => Boolean(promoData) && ongoingSub(r) && expectedMonthlyAmount(r, promoData!) === 0;
  const search = searchTerm.trim().toLowerCase();
  const matchesMember = (c: CommunityPayer) =>
    !search ||
    communityPayerName(c).toLowerCase().includes(search) ||
    (c.profile?.email || '').toLowerCase().includes(search) ||
    (c.reseller?.company_name || '').toLowerCase().includes(search);
  const filteredCommunity = communityPayers.filter(matchesMember);
  const communityFree = communityNonPayers.filter((c) => c.free && matchesMember(c));
  const communityUnpaid = communityNonPayers.filter((c) => !c.free && matchesMember(c));
  const membersOfTab = (key: typeof subscriberTab): CommunityPayer[] =>
    key === 'community' ? filteredCommunity : key === 'free' ? communityFree : key === 'other' ? communityUnpaid : [];
  const subscriberTabs: { key: typeof subscriberTab; label: string; items: Reseller[] }[] = [
    { key: 'paying', label: 'Payants', items: filteredResellers.filter((r) => r.status === 'active' && ongoingSub(r) && !isFreeSub(r)) },
    { key: 'community', label: 'Communauté', items: [] },
    { key: 'free', label: 'Accès gratuit', items: filteredResellers.filter((r) => isFreeSub(r)) },
    { key: 'other', label: 'En attente / terminés', items: filteredResellers.filter((r) => !isFreeSub(r) && !(r.status === 'active' && ongoingSub(r))) },
  ];
  const tabCount = (key: typeof subscriberTab) => subscriberTabs.find((t) => t.key === key)!.items.length + membersOfTab(key).length;
  const tabRows = isSubscribers ? tabCount(subscriberTab) : filteredResellers.length;
  const showAllRows = !isSubscribers || Boolean(expandedSections[subscriberTab]) || Boolean(search);
  const rowLimit = showAllRows ? Infinity : SECTION_PREVIEW;

  const renderCommunityRow = (c: CommunityPayer | CommunityNonPayer) => {
    const nonPayer = 'free' in c ? c : null;
    const name = communityPayerName(c);
    const initials = name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    return (
      <tr key={c.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
        <td className="py-4 px-4 md:px-6">
          <div className="flex items-center space-x-3">
            <div className="h-9 w-9 rounded-full bg-cyan-700 flex items-center justify-center flex-shrink-0 text-xs font-semibold text-white">{initials}</div>
            <div>
              <p className="font-medium text-gray-900 text-sm md:text-base">{name}</p>
              {c.profile?.email && (
                <p className="text-xs md:text-sm text-gray-500 flex items-center gap-1">
                  <Mail className="h-3 w-3" /> {c.profile.email}
                </p>
              )}
              {c.profile?.phone && (
                <a
                  href={whatsappUrl(c.profile.phone) || `tel:${c.profile.phone}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs md:text-sm text-gray-500 hover:text-gray-900 flex items-center gap-1"
                  title="Ouvrir la discussion WhatsApp"
                >
                  <Phone className="h-3 w-3" /> {c.profile.phone}
                </a>
              )}
            </div>
          </div>
        </td>
        <td className="py-4 px-4 md:px-6 hidden sm:table-cell">
          {nonPayer ? (
            nonPayer.free ? <Badge variant="purple">Accès gratuit</Badge> : <Badge variant="warning">Sans abonnement · achats bloqués</Badge>
          ) : c.community_sub_status === 'past_due' ? <Badge variant="danger">Paiement en échec</Badge> : <Badge variant="success">Actif</Badge>}
        </td>
        <td className="py-4 px-4 md:px-6 hidden lg:table-cell">
          <div className="text-sm">
            {nonPayer ? (
              <>
                <p className="font-medium text-gray-900">
                  {c.reseller?.company_name || 'Communauté'} · groupe {nonPayer.member_group ?? '—'}
                </p>
                <p className="text-xs text-gray-500">
                  {nonPayer.free_access_until && new Date(nonPayer.free_access_until).getTime() > Date.now()
                    ? `Accès offert jusqu'au ${formatShortDate(nonPayer.free_access_until)}`
                    : nonPayer.group_price
                      ? `${nonPayer.group_price.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}/mois non souscrit`
                      : 'Groupe à 0 €'}
                </p>
              </>
            ) : (
            <p className="font-medium text-gray-900">
              {c.reseller?.company_name || 'Communauté'} · {(Number(c.community_sub_price) || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}/mois
            </p>
            )}
            {!nonPayer && c.community_sub_current_period_end && (
              <p className="text-xs text-gray-500">Renouvellement le {formatShortDate(c.community_sub_current_period_end)}</p>
            )}
          </div>
        </td>
        <td className="py-4 px-4 md:px-6">
          <button
            onClick={() => {
              const company = resellers.find((r) => r.id === c.reseller_id);
              if (company) setViewingReseller(company);
            }}
            className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
            title="Ouvrir la fiche de la communauté"
          >
            <Eye className="h-4 w-4" />
          </button>
        </td>
      </tr>
    );
  };

  const renderResellerRow = (reseller: Reseller) => (
                      <tr key={reseller.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                        <td className="py-4 px-4 md:px-6">
                          <div className="flex items-center space-x-3">
                            <div className="h-9 w-9 rounded-full bg-gray-900 flex items-center justify-center flex-shrink-0">
                              <Building2 className="h-4 w-4 text-white" />
                            </div>
                            <div>
                              <p className="font-medium text-gray-900 text-sm md:text-base flex flex-wrap items-center gap-2">
                                {reseller.company_name}
                                {isSubscribers && promoData && (() => {
                                  const freeCode = lifetimeFreeCode(reseller, promoData);
                                  return freeCode ? (
                                    <span title="Code promo 100 % à vie : aucun prélèvement">
                                      <Badge variant="purple">Gratuit à vie · {freeCode}</Badge>
                                    </span>
                                  ) : null;
                                })()}
                              </p>
                              {reseller.contact_email && (
                                <p className="text-xs md:text-sm text-gray-500 flex items-center gap-1">
                                  <Mail className="h-3 w-3" /> {reseller.contact_email}
                                </p>
                              )}
                              {reseller.contact_phone && (
                                <a
                                  href={whatsappUrl(reseller.contact_phone) || `tel:${reseller.contact_phone}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="text-xs md:text-sm text-gray-500 hover:text-gray-900 flex items-center gap-1"
                                  title="Ouvrir la discussion WhatsApp"
                                >
                                  <Phone className="h-3 w-3" /> {reseller.contact_phone}
                                </a>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="py-4 px-4 md:px-6 hidden sm:table-cell">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {statusBadge(reseller.status)}
                            {isSubscribers && promoData && (() => {
                              const code = signupPromoCode(reseller, promoData);
                              if (!code) return null;
                              const stripeCoupon = code.startsWith('COUPON:');
                              return (
                                <span title={stripeCoupon ? 'Remise posée depuis Stripe' : "Code promo utilisé à l'inscription"}>
                                  <Badge variant="purple">{stripeCoupon ? 'Remise Stripe' : `Code ${code}`}</Badge>
                                </span>
                              );
                            })()}
                          </div>
                        </td>
                        <td className="py-4 px-4 md:px-6 hidden lg:table-cell">
                          {isSubscribers ? (
                            <div className="text-sm">
                              <p className="font-medium text-gray-900">{PLAN_LABEL[reseller.subscription_plan || ''] || '—'}</p>
                              {reseller.subscription_current_period_end && (
                                <p className={`text-xs ${reseller.subscription_cancel_at_period_end ? 'text-amber-700' : 'text-gray-500'}`}>
                                  {reseller.subscription_cancel_at_period_end ? 'Résilié, fin le ' : 'Renouvellement le '}
                                  {formatShortDate(reseller.subscription_current_period_end)}
                                </p>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center gap-1 text-sm text-gray-600">
                              <Users className="h-4 w-4 text-gray-400" />
                              {reseller.contacts_count}
                            </div>
                          )}
                        </td>
                        <td className="py-4 px-4 md:px-6">
                          <div className="flex items-center space-x-1">
                            <button
                              onClick={() => setViewingReseller(reseller)}
                              className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                              title="Détails"
                            >
                              <Eye className="h-4 w-4" />
                            </button>
                            {!isSubscribers && <button
                              onClick={() => openContactsModal(reseller)}
                              className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                              title="Gérer les contacts"
                            >
                              <UserPlus className="h-4 w-4" />
                            </button>}
                            <button
                              onClick={() => handleToggleStatus(reseller)}
                              className={`p-2 rounded-lg transition-colors ${
                                reseller.status === 'active'
                                  ? 'text-orange-600 hover:bg-orange-50'
                                  : 'text-green-600 hover:bg-green-50'
                              }`}
                              title={reseller.status === 'active' ? 'Suspendre' : 'Activer'}
                            >
                              {reseller.status === 'active' ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                            </button>
                            {!isSubscribers && reseller.status !== 'discovery' && (
                              <button
                                onClick={() => handleSetDiscovery(reseller)}
                                className="p-2 text-gray-400 hover:text-purple-600 hover:bg-purple-50 rounded-lg transition-colors"
                                title="Passer en accès découverte (lecture seule, aucun achat possible)"
                              >
                                <Glasses className="h-4 w-4" />
                              </button>
                            )}
                            <button
                              onClick={() => handleDelete(reseller)}
                              className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              title="Supprimer"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
  );

  return (
    <div className="p-4 md:p-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between mb-6 gap-4">
        <div>
          <h3 className="text-lg font-semibold text-gray-900">{isSubscribers ? 'Abonnés' : 'Partenaires professionnels'}</h3>
          <p className="text-sm text-gray-500">
            {loading
              ? 'Chargement...'
              : isSubscribers
                ? `${filteredResellers.length} abonné${filteredResellers.length > 1 ? 's' : ''} — comptes créés automatiquement après souscription d'un pass`
                : `${filteredResellers.length} compte${filteredResellers.length > 1 ? 's' : ''} partenaire${filteredResellers.length > 1 ? 's' : ''} enregistré${filteredResellers.length > 1 ? 's' : ''}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 px-3 py-1 bg-green-50 rounded-lg">
            <span className="text-sm font-medium text-green-700">{activeCount} actif{activeCount > 1 ? 's' : ''}</span>
          </div>
          <div className="flex items-center gap-2 px-3 py-1 bg-yellow-50 rounded-lg">
            <span className="text-sm font-medium text-yellow-700">{pendingCount} en attente</span>
          </div>
          <button
            onClick={refreshResellers}
            className="flex items-center space-x-2 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors"
          >
            <RefreshCw className="h-4 w-4" />
            <span className="hidden sm:inline">Actualiser</span>
          </button>
          {!isSubscribers && (
            <button
              onClick={() => setShowCreateModal(true)}
              className="flex items-center space-x-2 px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors"
            >
              <Plus className="h-4 w-4" />
              <span>Nouveau compte pro</span>
            </button>
          )}
        </div>
      </div>

      {!isSubscribers && <PendingWalletDebitsButton />}
      {isSubscribers && !loading && <SubscriptionStats subscribers={scopedResellers} promoData={promoData} onChanged={refreshResellers} />}

      {/* Filtres */}
      <div className="flex flex-col md:flex-row gap-4 mb-6">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            placeholder="Rechercher par société ou email..."
            className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-lg focus:border-gray-400 focus:outline-none"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
        <select
          className="px-4 py-2 border border-gray-200 rounded-lg focus:border-gray-400 focus:outline-none"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
        >
          <option value="all">Tous les statuts</option>
          <option value="pending">En attente</option>
          <option value="active">Actif</option>
          <option value="suspended">Suspendu</option>
        </select>
      </div>

      {error && (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-lg p-4 flex items-center space-x-3">
          <AlertCircle className="h-5 w-5 text-red-600 flex-shrink-0" />
          <p className="text-sm text-red-700">Erreur : {error}</p>
        </div>
      )}

      {!loading && !error && filteredResellers.length === 0 && (
        <div className="text-center py-12">
          <Building2 className="h-12 w-12 text-gray-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">{isSubscribers ? 'Aucun abonné' : 'Aucun compte partenaire'}</h3>
          <p className="text-gray-500 mb-6">
            {isSubscribers
              ? 'Les abonnés apparaissent ici automatiquement après leur paiement sur la page d’inscription.'
              : 'Ajoutez votre premier compte partenaire'}
          </p>
          {!isSubscribers && <button
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center space-x-2 px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors"
          >
            <Plus className="h-4 w-4" />
            <span>Créer un compte pro</span>
          </button>}
        </div>
      )}

      {(filteredResellers.length > 0 || loading) && (
        <Card>
          <CardContent className="p-0">
            {isSubscribers && (
              <div className="flex gap-1 overflow-x-auto border-b border-gray-100 px-2 md:px-4">
                {subscriberTabs.map((t) => {
                  const active = subscriberTab === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setSubscriberTab(t.key)}
                      className={`-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium transition-colors ${
                        active ? 'border-gray-900 text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800'
                      }`}
                    >
                      {t.label}
                      <span className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${active ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600'}`}>
                        {tabCount(t.key)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-gray-100">
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm">{isSubscribers ? 'Abonné' : 'Entreprise'}</th>
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm hidden sm:table-cell">Statut</th>
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm hidden lg:table-cell">{isSubscribers ? 'Abonnement' : 'Contacts'}</th>
                    <th className="text-left py-3 px-4 md:px-6 font-medium text-gray-900 text-sm">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    [...Array(3)].map((_, index) => (
                      <tr key={`skeleton-${index}`} className="border-b border-gray-50">
                        <td className="py-4 px-4 md:px-6">
                          <div className="h-4 w-32 bg-gray-200 rounded animate-pulse" />
                        </td>
                        <td className="py-4 px-4 md:px-6 hidden sm:table-cell">
                          <div className="h-6 w-16 bg-gray-200 rounded animate-pulse" />
                        </td>
                        <td className="py-4 px-4 md:px-6 hidden lg:table-cell">
                          <div className="h-4 w-8 bg-gray-200 rounded animate-pulse" />
                        </td>
                        <td className="py-4 px-4 md:px-6">
                          <div className="h-6 w-20 bg-gray-200 rounded animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : (
                    <>
                      {(isSubscribers ? subscriberTabs.find((t) => t.key === subscriberTab)!.items : filteredResellers)
                        .slice(0, rowLimit)
                        .map((reseller) => renderResellerRow(reseller))}
                      {isSubscribers &&
                        membersOfTab(subscriberTab)
                          .slice(0, Math.max(0, rowLimit - subscriberTabs.find((t) => t.key === subscriberTab)!.items.length))
                          .map((c) => renderCommunityRow(c))}
                      {tabRows === 0 && (
                        <tr>
                          <td colSpan={4} className="py-10 text-center text-sm text-gray-500">
                            {subscriberTab === 'free'
                              ? 'Aucun accès gratuit.'
                              : subscriberTab === 'community'
                                ? 'Aucun membre de communauté abonné.'
                                : 'Personne dans cette catégorie.'}
                          </td>
                        </tr>
                      )}
                    </>
                  )}
                </tbody>
              </table>
            </div>
            {isSubscribers && !search && tabRows > SECTION_PREVIEW && (
              <div className="border-t border-gray-100 py-2.5 text-center">
                <button
                  type="button"
                  onClick={() => setExpandedSections((prev) => ({ ...prev, [subscriberTab]: !prev[subscriberTab] }))}
                  className="text-sm font-medium text-gray-600 hover:text-gray-900"
                >
                  {expandedSections[subscriberTab] ? 'Afficher moins' : `Afficher plus (${tabRows - SECTION_PREVIEW})`}
                </button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <ResellerFormModal
        isOpen={showCreateModal}
        reseller={null}
        onClose={() => setShowCreateModal(false)}
        onSaved={() => refreshResellers()}
      />

      {/* Modal Contacts */}
      <Modal
        isOpen={!!contactsReseller}
        onClose={closeContactsModal}
        title={contactsReseller ? `Contacts — ${contactsReseller.company_name}` : 'Contacts'}
      >
        <div className="space-y-4">
          {contactsError && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2">
              <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
              <p className="text-sm text-red-700">{contactsError}</p>
            </div>
          )}

          {contactsLoading ? (
            <div className="space-y-2">
              {[...Array(2)].map((_, i) => (
                <div key={i} className="h-10 bg-gray-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : contacts.length === 0 ? (
            <p className="text-sm text-gray-500">Aucun contact pour ce compte partenaire pour l'instant.</p>
          ) : (
            <ul className="space-y-2">
              {contacts.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 bg-gray-50 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{c.first_name} {c.last_name}</p>
                      <p className="text-xs text-gray-500 truncate">{c.email}</p>
                    </div>
                    {c.is_primary && <Badge variant="info">Principal</Badge>}
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      onClick={() => handleTogglePreviewAccess(c)}
                      disabled={togglingPreviewId === c.id}
                      className={`flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border transition-colors disabled:opacity-50 ${
                        c.can_preview_drops
                          ? 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100'
                          : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-100'
                      }`}
                      title={c.can_preview_drops ? "Accès avant-première actif — cliquer pour le retirer" : 'Donner l\'accès avant-première aux drops planifiés'}
                    >
                      <Eye className="h-3 w-3" />
                      Avant-première
                    </button>
                    {!c.is_primary && (
                      <button
                        onClick={() => { setRemoveContactError(null); setContactToRemove(c); }}
                        className="p-1 text-gray-400 hover:text-red-600 transition-colors"
                        title="Supprimer ce contact"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {createdCredentials && (
            <div className="bg-green-50 border border-green-200 rounded-lg p-3 space-y-2">
              <p className="text-sm font-medium text-green-800">Compte créé — communique ces identifiants au partenaire (ils ne seront plus affichés) :</p>
              <div className="bg-white rounded-lg border border-green-200 p-2 space-y-1">
                <p className="text-xs text-gray-500">Email</p>
                <p className="text-sm font-mono text-gray-900">{createdCredentials.email}</p>
                <p className="text-xs text-gray-500 mt-1">Mot de passe</p>
                <p className="text-sm font-mono text-gray-900">{createdCredentials.password}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(`Email : ${createdCredentials.email}\nMot de passe : ${createdCredentials.password}`);
                }}
                className="text-xs text-green-700 underline"
              >
                Copier
              </button>
            </div>
          )}

          {convertedNotice && (
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
              <p className="text-sm text-blue-800">{convertedNotice}</p>
            </div>
          )}

          {contactsReseller && (
            <div className="border-t border-gray-100 pt-3">
              <InviteLinkPanel resellerId={contactsReseller.id} />
            </div>
          )}

          <form onSubmit={handleInvite} className="space-y-3 pt-3 border-t border-gray-100">
            <p className="text-sm font-medium text-gray-700">Ajouter un nouveau contact</p>

            <div className="flex rounded-lg border border-gray-200 p-1 text-sm">
              <button
                type="button"
                onClick={() => setInviteMode('email')}
                className={`flex-1 py-1.5 rounded-md transition-colors ${inviteMode === 'email' ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
              >
                Inviter par email
              </button>
              <button
                type="button"
                onClick={() => setInviteMode('password')}
                className={`flex-1 py-1.5 rounded-md transition-colors ${inviteMode === 'password' ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
              >
                Créer avec mot de passe
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <input
                type="text"
                placeholder="Prénom"
                value={inviteForm.first_name}
                onChange={(e) => setInviteForm({ ...inviteForm, first_name: e.target.value })}
                className="px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm"
              />
              <input
                type="text"
                placeholder="Nom"
                value={inviteForm.last_name}
                onChange={(e) => setInviteForm({ ...inviteForm, last_name: e.target.value })}
                className="px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm"
              />
            </div>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input
                type="email"
                placeholder="email@entreprise.com"
                value={inviteForm.email}
                onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
                className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm"
                required
              />
            </div>

            {inviteMode === 'password' && (
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Mot de passe (min. 8 caractères)"
                  value={inviteForm.password}
                  onChange={(e) => setInviteForm({ ...inviteForm, password: e.target.value })}
                  className="flex-1 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm font-mono"
                />
                <button
                  type="button"
                  onClick={generatePassword}
                  className="px-3 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors text-xs whitespace-nowrap"
                >
                  Générer
                </button>
              </div>
            )}

            {inviteMode === 'password' && (
              <p className="text-xs text-gray-500">Aucun email n'est envoyé dans ce mode — communique ces identifiants toi-même au partenaire.</p>
            )}

            <button
              type="submit"
              disabled={inviting || inviteCooldown > 0}
              className="w-full flex items-center justify-center space-x-2 px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors disabled:opacity-50 text-sm"
            >
              <UserPlus className="h-4 w-4" />
              <span>
                {inviting
                  ? 'Chargement...'
                  : inviteCooldown > 0
                  ? `Patientez ${inviteCooldown}s...`
                  : inviteMode === 'password'
                  ? 'Créer le compte'
                  : "Envoyer l'invitation"}
              </span>
            </button>
          </form>
        </div>
      </Modal>

      {successToast && <Toast message={successToast} onDismiss={() => setSuccessToast(null)} />}

      <ConfirmModal
        isOpen={Boolean(contactToRemove)}
        title="Supprimer ce contact"
        message="Êtes-vous sûr de vouloir supprimer ce collaborateur ? Cette action est irréversible."
        isConfirming={removingContact}
        error={removeContactError}
        onConfirm={handleConfirmRemoveContact}
        onCancel={() => { setContactToRemove(null); setRemoveContactError(null); }}
      />
    </div>
  );
};
