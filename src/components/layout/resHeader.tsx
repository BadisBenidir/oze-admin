import React, { useState } from 'react';
import { Menu, User, LogOut, ChevronDown, Building2, ShoppingBag, Wallet, Users, LifeBuoy, FileText } from 'lucide-react';
import { useResellerAuth } from '../../hooks/useResellerAuth';
import { useMySavUnreadCount } from '../../hooks/useMySavTickets';
import logo from '../landing/assets/logo_oze_paris_b2b.png';

interface ResellerHeaderProps {
  activeTab: string;
  onMenuToggle: () => void;
  onTabChange?: (tab: string) => void;
}

// Pages du compte, retirées de la barre de navigation (resellerNavigation.ts).
const ACCOUNT_LINKS = [
  { id: 'profile', label: 'Mon profil', icon: User },
  { id: 'my-orders', label: 'Mes commandes', icon: ShoppingBag },
  { id: 'my-invoices', label: 'Mes factures', icon: FileText },
  { id: 'my-requests', label: 'Mes demandes', icon: LifeBuoy },
  { id: 'wallet', label: 'Mon Portefeuille', icon: Wallet },
];

// Contact principal de l'entreprise uniquement (voir ResellerApp).
const TEAM_LINK = { id: 'team', label: 'Mon équipe', icon: Users };

export const ResellerHeader: React.FC<ResellerHeaderProps> = ({ activeTab, onMenuToggle, onTabChange }) => {
  const { profile, signOut } = useResellerAuth();
  // Identité masquée par l'admin (reseller_contacts.hide_identity, 0181) :
  // ni nom, ni email, ni entreprise dans l'en-tête (captures, partage d'écran).
  const hidden = Boolean(profile?.hide_identity);
  const displayName = hidden ? 'Mon compte' : profile ? `${profile.first_name} ${profile.last_name}` : 'Revendeur';
  const displayEmail = hidden ? '' : profile?.email;
  const [showUserMenu, setShowUserMenu] = useState(false);
  // Demandes SAV avec une réponse de l'équipe non lue.
  const unreadRequests = useMySavUnreadCount(Boolean(profile));

  return (
    <header className="bg-white border-b border-gray-100 px-4 md:px-6 py-4">
      <div className="relative flex items-center justify-between">
        <div>
          <button
            onClick={onMenuToggle}
            className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-50 rounded-lg transition-colors md:hidden"
            aria-label="Menu"
          >
            <Menu className="h-5 w-5" />
          </button>
          {/* Marque : centrée sur mobile ; un clic ramène au catalogue (accueil de l'espace pro). */}
          <button
            onClick={() => onTabChange?.('catalog')}
            className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-3 md:static md:translate-x-0 md:translate-y-0"
            aria-label="Retour à l'accueil"
          >
            <img src={logo} alt="OZË Paris" className="h-8 w-auto md:h-9" />
            <span className="hidden border-l border-gray-200 pl-3 text-xs font-medium uppercase tracking-[0.2em] text-gray-500 md:inline">
              Espace Pro
            </span>
          </button>
          {profile && !profile.hide_identity && profile.company_name && (
            <p className="mt-1.5 hidden items-center gap-1 text-xs text-gray-500 md:flex">
              <Building2 className="h-3 w-3" /> {profile.company_name}
            </p>
          )}
        </div>

        <div className="relative">
          <button
            onClick={() => setShowUserMenu(!showUserMenu)}
            className="flex items-center space-x-3 p-2 rounded-lg hover:bg-gray-50 transition-colors"
          >
            <div className="relative h-8 w-8 bg-gray-900 rounded-full flex items-center justify-center">
              <User className="h-4 w-4 text-white" />
              {unreadRequests > 0 && (
                <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full border-2 border-white bg-red-600 px-1 text-[10px] font-bold text-white">
                  {unreadRequests}
                </span>
              )}
            </div>
            <div className="text-sm hidden sm:block">
              <p className="font-medium text-gray-900">{displayName}</p>
              <p className="text-gray-500">{displayEmail}</p>
            </div>
            <ChevronDown className="h-4 w-4 text-gray-400" />
          </button>

          {showUserMenu && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setShowUserMenu(false)}></div>
              <div className="absolute right-0 mt-2 w-56 bg-white rounded-lg shadow-lg border border-gray-200 z-20">
                <div className="py-1">
                  <div className="px-4 py-3 border-b border-gray-100">
                    <p className="text-sm font-medium text-gray-900">{displayName}</p>
                    <p className="text-xs text-gray-500">{displayEmail}</p>
                  </div>
                  {onTabChange &&
                    (profile?.is_primary ? [...ACCOUNT_LINKS, TEAM_LINK] : ACCOUNT_LINKS).map(({ id, label, icon: Icon }) => (
                      <button
                        key={id}
                        onClick={() => {
                          onTabChange(id);
                          setShowUserMenu(false);
                        }}
                        className={`w-full flex items-center space-x-3 px-4 py-3 text-sm transition-colors ${
                          activeTab === id ? 'bg-gray-50 font-medium text-gray-900' : 'text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                        <span className="flex-1 text-left">{label}</span>
                        {id === 'my-requests' && unreadRequests > 0 && (
                          <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">{unreadRequests}</span>
                        )}
                      </button>
                    ))}
                  <button
                    onClick={() => {
                      signOut();
                      setShowUserMenu(false);
                    }}
                    className="w-full flex items-center space-x-3 px-4 py-3 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                  >
                    <LogOut className="h-4 w-4" />
                    <span>Se déconnecter</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
