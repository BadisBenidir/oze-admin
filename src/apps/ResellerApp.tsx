import React, { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { startAppPresence } from '../lib/appPresence';
import { useNavigation } from '../hooks/useNavigation';
import { useResellerAuth } from '../hooks/useResellerAuth';
import { useB2BCart } from '../hooks/useB2BCart';
import { useWallet } from '../hooks/useWallet';
import { useResellerNotifications } from '../hooks/useResellerNotifications';
import { ResellerNotificationsBanner } from '../components/pages/reseller/ResellerNotificationsBanner';
import { ResellerProtectedRoute } from '../components/auth/ResellerProtectedRoute';
import { MainLayout } from '../components/layout/layMainLayout';
import { ResellerHeader } from '../components/layout/resHeader';
import { resellerNavigationItems, resellerTeamNavItem } from '../config/resellerNavigation';
import { Catalog } from '../components/pages/reseller/Catalog';
import { ProductPage } from '../components/pages/reseller/ProductPage';
import { CartPage } from '../components/pages/reseller/CartPage';
import { MyOrders } from '../components/pages/reseller/MyOrders';
import { MyInvoices } from '../components/pages/reseller/MyInvoices';
import { SourcingSurMesure } from '../components/pages/reseller/SourcingSurMesure';
import { ResellerProfile } from '../components/pages/reseller/ResellerProfile';
import { Team } from '../components/pages/reseller/Team';
import { WalletPage } from '../components/pages/reseller/WalletPage';
import { CheckoutSuccess } from '../components/pages/reseller/CheckoutSuccess';
import { CartBlockingModal } from '../components/pages/reseller/CartBlockingModal';
import { Auctions } from '../components/pages/reseller/Auctions';
import { MarketResults } from '../components/pages/reseller/MarketResults';
import { AccessRevokedScreen, PlanLockedScreen, SubscriptionEndedScreen } from '../components/pages/reseller/Subscription';
import { SubscriptionGate } from '../components/auth/SubscriptionGate';
import { useResellerPresenceTracking } from '../hooks/useResellerPresenceTracking';
import { Terms } from '../components/pages/reseller/Terms';
import { PrivacyPolicy } from '../components/pages/reseller/PrivacyPolicy';
import { MyRequests } from '../components/pages/reseller/MyRequests';
import { MyRequestDetail } from '../components/pages/reseller/MyRequestDetail';
import { AssistancePage, SavChatWidget } from '../components/sav/SavChat';
import { useSavResellerChannel } from '../hooks/useSavLive';
import { invokeEdgeFunction } from '../utils/invokeEdgeFunction';
import { ShoppingCart, Wallet, X } from 'lucide-react';
import { WalletCreditNotice } from '../components/reseller/WalletCreditNotice';
import { CommunityPriceNotice } from '../components/reseller/CommunityPriceNotice';
import { AnnouncementPopup } from '../components/reseller/AnnouncementPopup';

// Deux routes "réelles" (URL adressables) hors du système d'onglets : la
// fiche produit du catalogue B2B et le panier. Le reste — dont "Enchères",
// ouvert à tous les revendeurs depuis la fin de l'accès anticipé — fonctionne
// comme un onglet normal (voir useNavigation et resellerNavigation.ts).
const parseProductId = (pathname: string): string | null => {
  const match = pathname.match(/^\/catalogue\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
};

// Détail d'une demande SAV : /mes-demandes/SAV-2026-0042 (0263).
const parseTicketNumber = (pathname: string): string | null => {
  const match = pathname.match(/^\/mes-demandes\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
};

// Onglet du navigateur : index.html est partagé avec AdminApp (même build,
// séparation par rôle), donc son <title> statique ne peut pas porter la
// marque B2B sans aussi changer celui de l'admin — on le pilote ici en JS,
// uniquement pour cette app.
const TAB_TITLES: Record<string, string> = {
  catalog: 'Catalogue B2B | OZË Paris',
  'instant-buy': 'Achat Immédiat | OZË Paris',
  'my-orders': 'Mes Commandes | OZË Paris',
  'my-invoices': 'Mes factures | OZË Paris',
  sourcing: 'Sourcing sur mesure | OZË Paris',
  auctions: 'Enchères B2B | OZË Paris',
  'market-results': 'Résultats de ventes | OZË Paris',
  wallet: 'Mon Portefeuille | OZË Paris',
  profile: 'Mon Profil | OZË Paris',
  'my-requests': 'Mes demandes | OZË Paris',
  assistance: 'Assistance | OZË Paris',
};
const DEFAULT_TITLE = 'Portail B2B | OZË Paris';
const DEFAULT_DESCRIPTION = 'Espace professionnel exclusif OZË Paris - Maroquinerie de luxe de seconde main.';

function ResellerApp() {
  const { profile, signOut } = useResellerAuth();
  // Dernière connexion à l'espace B2B (0316), visible dans l'admin.
  useEffect(() => startAppPresence('b2b'), []);
  // Consultation seule : résilié par OZË (0237) ou abonnement terminé (0255).
  const readOnly = Boolean(profile?.access_revoked || profile?.subscription_ended);
  const navItems = profile?.is_primary ? [...resellerNavigationItems, resellerTeamNavItem] : resellerNavigationItems;
  const { activeTab, activeSubTab, navigateTo } = useNavigation(navItems, 'catalog');
  const cart = useB2BCart(profile?.id, Boolean(profile?.legal_status));
  const wallet = useWallet(profile?.id);
  const { notifications, markRead: markNotificationRead } = useResellerNotifications(profile?.id);
  // SAV : réponses de l'équipe en temps réel (pastilles, « Mes demandes »).
  useSavResellerChannel(profile?.reseller_id);
  const currentTab = activeTab || 'catalog';
  const isDropsPlan = (profile?.account_type === 'subscriber' && profile.subscription_plan === 'drops') || Boolean(profile?.community_drops);
  // Pass Drops avec un accès enchères offert par l'admin (auction_access,
  // 0193) : la page Enchères est débloquée jusqu'à la fin de l'accès.
  const [auctionsUnlocked, setAuctionsUnlocked] = useState(false);
  useEffect(() => {
    if (!isDropsPlan || !profile?.id) {
      setAuctionsUnlocked(false);
      return;
    }
    supabase
      .rpc('reseller_plan_allows', { p_user_id: profile.id, p_feature: 'auctions' })
      .then(({ data, error }) => setAuctionsUnlocked(!error && data === true));
  }, [isDropsPlan, profile?.id, currentTab]);

  // Présence temps réel + visiteur unique du jour (onglet admin
  // "Statistiques B2B") — no-op tant que `profile` n'est pas encore chargé.
  useResellerPresenceTracking(
    profile
      ? {
          id: profile.id,
          email: profile.email,
          first_name: profile.first_name,
          last_name: profile.last_name,
          company_name: profile.company_name,
        }
      : null
  );

  const [checkoutStatus, setCheckoutStatus] = useState<'success' | 'cancel' | null>(null);
  const [checkoutSessionId, setCheckoutSessionId] = useState<string | null>(null);
  const [checkoutOrderId, setCheckoutOrderId] = useState<string | null>(null);
  const [topUpStatus, setTopUpStatus] = useState<'success' | 'cancel' | null>(null);
  const [deliveryRequestStatus, setDeliveryRequestStatus] = useState<'success' | 'cancel' | null>(null);
  const [entrupyRequestStatus, setEntrupyRequestStatus] = useState<'success' | 'cancel' | null>(null);
  const [pathname, setPathname] = useState(window.location.pathname);
  // Retour Stripe = rechargement COMPLET de la page : à ce tout premier
  // montage, `profile` (donc `cart`'s cartKey, dérivé de profile.id) n'est
  // pas encore chargé. Appeler cart.clear() tout de suite ne fait rien sur
  // localStorage (cartKey encore null, voir useB2BCart.write) — le panier
  // "fantôme" était ensuite rechargé depuis localStorage dès que profile
  // arrivait. On mémorise donc juste l'intention, et on vide réellement le
  // panier seulement une fois profile.id connu (voir l'effet plus bas).
  const [pendingCartClear, setPendingCartClear] = useState(false);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Description : posée une seule fois (pas de variante par page demandée).
  useEffect(() => {
    let meta = document.querySelector('meta[name="description"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'description');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', DEFAULT_DESCRIPTION);
  }, []);

  // Titre de l'onglet : reflète la page active du portail revendeur.
  useEffect(() => {
    document.title = TAB_TITLES[currentTab] || DEFAULT_TITLE;
  }, [currentTab]);

  const navigatePath = (path: string) => {
    window.history.pushState({}, '', path);
    setPathname(path);
  };

  const openProduct = (productId: string) => navigatePath(`/catalogue/${productId}`);
  const openCart = () => navigatePath('/panier');
  const openTerms = () => navigatePath('/cgv');
  const openPrivacy = () => navigatePath('/confidentialite');
  const closeToRoot = () => navigatePath('/');

  const productId = parseProductId(pathname);
  const ticketNumber = parseTicketNumber(pathname);
  const openTicket = (number: string) => navigatePath(`/mes-demandes/${encodeURIComponent(number)}`);
  const isCartRoute = pathname === '/panier' || pathname === '/panier/';
  const isTermsRoute = pathname === '/cgv' || pathname === '/cgv/';
  const isPrivacyRoute = pathname === '/confidentialite' || pathname === '/confidentialite/';

  // Retour depuis Stripe : lu une seule fois au montage, puis l'URL est
  // nettoyée pour ne pas re-déclencher au rafraîchissement de la page.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('b2b_checkout');
    if (status === 'success' || status === 'cancel') {
      setCheckoutStatus(status);
      setCheckoutSessionId(params.get('session_id'));
      window.history.replaceState({}, '', window.location.pathname);

      if (status === 'success') {
        setPendingCartClear(true);
      }
      // Retour arrière depuis Stripe : en paiement mixte, le solde réservé
      // pour ce paiement est rendu tout de suite (session Stripe expirée).
      if (status === 'cancel') {
        invokeEdgeFunction('release-pending-wallet-debits', {}).then(() => wallet.refresh());
      }
    }

    const topUp = params.get('wallet_topup');
    if (topUp === 'success' || topUp === 'cancel') {
      setTopUpStatus(topUp);
      window.history.replaceState({}, '', window.location.pathname);
      if (topUp === 'success') {
        wallet.refresh();
      }
    }

    const delivery = params.get('b2b_delivery');
    if (delivery === 'success' || delivery === 'cancel') {
      setDeliveryRequestStatus(delivery);
      window.history.replaceState({}, '', window.location.pathname);
    }

    const entrupy = params.get('b2b_entrupy');
    if (entrupy === 'success' || entrupy === 'cancel') {
      setEntrupyRequestStatus(entrupy);
      window.history.replaceState({}, '', window.location.pathname);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Vide réellement le panier une fois profile.id (donc le cartKey correct)
  // disponible — voir le commentaire sur pendingCartClear plus haut.
  useEffect(() => {
    if (!pendingCartClear || !profile?.id) return;
    cart.clear();
    setPendingCartClear(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingCartClear, profile?.id]);

  // Paiement par solde : pas de redirection Stripe, la commande est créée
  // et confirmée immédiatement côté serveur — on affiche donc le même écran
  // de succès que pour Stripe, mais via un orderId direct plutôt qu'un
  // stripe_session_id (aucun webhook à attendre).
  const handleWalletCheckoutSuccess = (orderId: string) => {
    cart.clear();
    wallet.refresh();
    setCheckoutSessionId(null);
    setCheckoutOrderId(orderId);
    setCheckoutStatus('success');
  };

  const handleGoToOrders = () => {
    setCheckoutStatus(null);
    navigateTo('my-orders', '');
  };

  const renderContent = () => {
    if (checkoutStatus === 'success') {
      return <CheckoutSuccess sessionId={checkoutSessionId} orderId={checkoutOrderId} onGoToOrders={handleGoToOrders} />;
    }

    if (productId) {
      return <ProductPage productId={productId} cart={cart} onBack={closeToRoot} />;
    }

    if (isCartRoute && !readOnly) {
      return <CartPage cart={cart} onBack={closeToRoot} wallet={wallet} onWalletPaymentSuccess={handleWalletCheckoutSuccess} onOpenTerms={openTerms} />;
    }

    if (isTermsRoute) {
      return <Terms />;
    }

    if (isPrivacyRoute) {
      return <PrivacyPolicy />;
    }

    // Demandes SAV : ouvertes aussi en consultation seule (abonnement terminé…).
    if (ticketNumber) {
      return <MyRequestDetail key={ticketNumber} number={ticketNumber} onBack={() => { closeToRoot(); navigateTo('my-requests', ''); }} />;
    }

    // Abonnement résilié par OZË (0237) : espace en consultation seule.
    if (readOnly && (isCartRoute || !['my-orders', 'my-invoices', 'shipments', 'profile', 'team', 'wallet', 'my-requests', 'assistance'].includes(currentTab))) {
      return profile?.subscription_ended ? (
        <SubscriptionEndedScreen onGoToOrders={() => navigateTo('my-orders')} />
      ) : (
        <AccessRevokedScreen onGoToOrders={() => navigateTo('my-orders')} />
      );
    }

    switch (currentTab) {
      case 'my-orders':
      // Ex-onglet "Suivi livraisons" (voir resellerNavigation.ts) : le statut
      // d'expédition et le tracking sont désormais intégrés à "Mes
      // commandes" — tout appel résiduel à cet id retombe ici plutôt que de
      // faire planter le switch ou retomber silencieusement sur le catalogue.
      case 'shipments':
        return <MyOrders onOpenProduct={openProduct} onWalletChanged={wallet.refresh} onGoToProfile={() => navigateTo('profile')} />;
      // Pass Drops (abonnés, 0167) : onglets visibles et cliquables, mais
      // remplacés par l'écran de passage au Pass Revendeur.
      case 'my-invoices':
        return <MyInvoices onGoToProfile={() => navigateTo('profile')} />;
      case 'sourcing':
        return isDropsPlan ? <PlanLockedScreen feature="sourcing" community={profile?.community_drops} currentAmount={profile?.subscription_amount} /> : <SourcingSurMesure />;
      case 'auctions':
        // Pass Drops : lots et prix visibles en direct (lecture seule) pour donner
        // envie, les enchères restent réservées au Pass Revendeur.
        return isDropsPlan && !auctionsUnlocked ? (
          <Auctions teaser={{ community: profile?.community_drops, currentAmount: profile?.subscription_amount }} />
        ) : (
          <Auctions />
        );
      case 'market-results':
        return <MarketResults />;
      case 'instant-buy':
        return <Catalog key="instant-buy" cart={cart} onOpenProduct={openProduct} instantBuy />;
      case 'profile':
        return <ResellerProfile />;
      case 'team':
        return <Team onOpenProduct={openProduct} />;
      case 'wallet':
        return <WalletPage />;
      case 'my-requests':
        return <MyRequests onOpen={openTicket} onOpenAssistant={() => navigateTo('assistance', '')} />;
      case 'assistance':
        return <AssistancePage onOpenTicket={openTicket} onOpenRequests={() => navigateTo('my-requests', '')} />;
      case 'catalog':
      default:
        return <Catalog key="catalog" cart={cart} onOpenProduct={openProduct} />;
    }
  };

  const cartBadgeCount = cart.items.length;

  const walletBadge = (
    <button
      onClick={() => { setCheckoutStatus(null); navigateTo('wallet', ''); }}
      className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-white/10 text-gray-200 hover:bg-white/20 hover:text-white transition-colors text-xs font-medium"
      title="Mon Portefeuille"
    >
      <Wallet className="h-3.5 w-3.5" />
      <span className="tabular-nums">
        Solde : {wallet.error ? '—' : wallet.balance.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
      </span>
    </button>
  );

  const desktopCartButton = (
    <div className="flex items-center gap-2 md:gap-3">
      {walletBadge}
      <button
        onClick={openCart}
        className="relative flex items-center space-x-2 px-3 md:px-4 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors"
      >
        <ShoppingCart className="h-4 w-4" />
        <span className="hidden sm:inline">Panier</span>
        {cartBadgeCount > 0 && (
          <span className="absolute -top-1 -right-1 h-5 w-5 flex items-center justify-center bg-red-600 text-white text-xs rounded-full">
            {cartBadgeCount}
          </span>
        )}
      </button>
    </div>
  );

  const mobileCartButton = (
    <div className="space-y-1">
      <button
        onClick={() => { setCheckoutStatus(null); navigateTo('wallet', ''); }}
        className="w-full flex items-center justify-between px-3 py-3 text-sm font-medium rounded-lg text-gray-700 hover:bg-gray-100 transition-colors"
      >
        <span className="flex items-center space-x-3">
          <Wallet className="h-5 w-5" />
          <span>Mon Portefeuille</span>
        </span>
        <span className="tabular-nums text-gray-500">
          {wallet.balance.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
        </span>
      </button>
      <button
        onClick={openCart}
        className="w-full flex items-center justify-between px-3 py-3 text-sm font-medium rounded-lg text-gray-700 hover:bg-gray-100 transition-colors"
      >
        <span className="flex items-center space-x-3">
          <ShoppingCart className="h-5 w-5" />
          <span>Panier</span>
        </span>
        {cartBadgeCount > 0 && (
          <span className="h-5 w-5 flex items-center justify-center bg-red-600 text-white text-xs rounded-full">
            {cartBadgeCount}
          </span>
        )}
      </button>
    </div>
  );

  // Abonnement terminé : page de réabonnement (et attente du webhook au
  // retour de Stripe, ?abonnement=ok), en plein écran hors de l'espace.
  if (
    profile?.subscription_ended &&
    (/^\/reabonnement\/?$/.test(pathname) || new URLSearchParams(window.location.search).get('abonnement') === 'ok')
  ) {
    return <SubscriptionGate onSignOut={signOut} fallback={<SubscriptionEndedScreen onGoToOrders={() => navigatePath('/mes-commandes')} />} />;
  }

  return (
    <ResellerProtectedRoute>
      <MainLayout
        activeTab={currentTab}
        activeSubTab={activeSubTab}
        onTabChange={(tab) => {
          setCheckoutStatus(null);
          if (productId || ticketNumber || isCartRoute || isTermsRoute || isPrivacyRoute) closeToRoot();
          navigateTo(tab, '');
        }}
        onSubTabChange={() => {}}
        navigationItems={navItems}
        renderHeader={(props) => <ResellerHeader {...props} />}
        navRightContent={desktopCartButton}
        mobileExtra={mobileCartButton}
      >
        {profile?.subscription_ended && (
          <div className="m-4 md:m-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white p-3">
            <p className="text-sm text-gray-700">
              Votre abonnement est terminé : vous pouvez toujours suivre vos commandes et demander la livraison de vos pièces.
            </p>
            <a href="/reabonnement" className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-800">
              Me réabonner
            </a>
          </div>
        )}
        <ResellerNotificationsBanner notifications={notifications} onDismiss={markNotificationRead} />
        <WalletCreditNotice profileId={profile?.id} onAcknowledged={wallet.refresh} />
        <CommunityPriceNotice profileId={profile?.id} firstName={profile?.first_name} />
        <AnnouncementPopup profileId={profile?.id} />
        {/* Abonné dont le prélèvement mensuel a échoué (Stripe retente) : accès maintenu, carte à mettre à jour. */}
        {profile?.account_type === 'subscriber' && profile.subscription_status === 'past_due' && currentTab !== 'profile' && (
          <div className="m-4 md:m-6 bg-red-50 border border-red-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-red-800">
              Le paiement de votre abonnement a échoué. Mettez à jour votre carte pour éviter la suspension de votre accès.
            </p>
            <button
              onClick={() => navigateTo('profile')}
              className="px-3 py-1.5 bg-red-600 text-white rounded-lg hover:bg-red-700 text-sm font-medium"
            >
              Mettre à jour ma carte
            </button>
          </div>
        )}
        {checkoutStatus === 'cancel' && (
          <div className="m-4 md:m-6 bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-center justify-between">
            <p className="text-sm text-amber-800">Paiement annulé — votre panier a été conservé.</p>
            <button onClick={() => setCheckoutStatus(null)} className="p-1 text-amber-600 hover:text-amber-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {topUpStatus === 'success' && (
          <div className="m-4 md:m-6 bg-green-50 border border-green-200 rounded-lg p-3 flex items-center justify-between">
            <p className="text-sm text-green-800">Recharge effectuée avec succès — votre solde a été mis à jour.</p>
            <button onClick={() => setTopUpStatus(null)} className="p-1 text-green-600 hover:text-green-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {topUpStatus === 'cancel' && (
          <div className="m-4 md:m-6 bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-center justify-between">
            <p className="text-sm text-amber-800">Recharge annulée.</p>
            <button onClick={() => setTopUpStatus(null)} className="p-1 text-amber-600 hover:text-amber-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {deliveryRequestStatus === 'success' && (
          <div className="m-4 md:m-6 bg-green-50 border border-green-200 rounded-lg p-3 flex items-center justify-between">
            <p className="text-sm text-green-800">Paiement confirmé — votre demande de livraison a bien été prise en compte.</p>
            <button onClick={() => setDeliveryRequestStatus(null)} className="p-1 text-green-600 hover:text-green-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {deliveryRequestStatus === 'cancel' && (
          <div className="m-4 md:m-6 bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-center justify-between">
            <p className="text-sm text-amber-800">Paiement des frais de port annulé — aucune livraison n'a été demandée.</p>
            <button onClick={() => setDeliveryRequestStatus(null)} className="p-1 text-amber-600 hover:text-amber-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {entrupyRequestStatus === 'success' && (
          <div className="m-4 md:m-6 bg-green-50 border border-green-200 rounded-lg p-3 flex items-center justify-between">
            <p className="text-sm text-green-800">Paiement confirmé — le certificat d'authenticité Entrupy a bien été ajouté.</p>
            <button onClick={() => setEntrupyRequestStatus(null)} className="p-1 text-green-600 hover:text-green-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {entrupyRequestStatus === 'cancel' && (
          <div className="m-4 md:m-6 bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-center justify-between">
            <p className="text-sm text-amber-800">Paiement annulé — aucun certificat Entrupy n'a été ajouté.</p>
            <button onClick={() => setEntrupyRequestStatus(null)} className="p-1 text-amber-600 hover:text-amber-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {renderContent()}

        <footer className="px-4 md:px-6 py-4 mt-6 border-t border-gray-100 text-center">
          <button onClick={openTerms} className="text-xs text-gray-400 hover:text-gray-600 underline">
            Conditions Générales de Vente et d'Utilisation
          </button>
          <span className="mx-2 text-xs text-gray-300">·</span>
          <button onClick={openPrivacy} className="text-xs text-gray-400 hover:text-gray-600 underline">
            Politique de confidentialité
          </button>
        </footer>
      </MainLayout>
      <CartBlockingModal blockingError={cart.blockingError} onClose={cart.dismissBlockingError} />
      {/* Assistant SAV (0263) : bulle sur toutes les pages, sauf la page /assistance. */}
      {profile && (currentTab !== 'assistance' || productId || ticketNumber || isCartRoute) && (
        <SavChatWidget
          onOpenTicket={openTicket}
          onExpand={() => {
            if (productId || ticketNumber || isCartRoute || isTermsRoute || isPrivacyRoute) closeToRoot();
            navigateTo('assistance', '');
          }}
        />
      )}
    </ResellerProtectedRoute>
  );
}

export default ResellerApp;
