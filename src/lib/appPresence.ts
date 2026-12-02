import { supabase } from './supabase';

/**
 * Dernière connexion par site (0316, touch_app_presence) : l'admin voit si un
 * compte utilise le site public ou l'espace B2B. Au plus un appel toutes les
 * 10 min par compte et par navigateur (la base filtre aussi).
 */
const THROTTLE_MS = 10 * 60 * 1000;
let started = false;

// « Voir son espace » (impersonate-member) : l'admin connecté en tant que
// membre ne compte pas comme une connexion du membre (onglet marqué).
const IMPERSONATION_KEY = 'oze-presence-impersonated';
const isImpersonated = () => {
  try {
    return window.sessionStorage.getItem(IMPERSONATION_KEY) === '1';
  } catch {
    return false;
  }
};

// Repéré au chargement du module, avant que main.tsx ne consomme le hash.
if (typeof window !== 'undefined' && window.location.hash.includes('oze_member_access')) {
  try {
    window.sessionStorage.setItem(IMPERSONATION_KEY, '1');
  } catch {
    // ignoré
  }
}

const touch = (app: 'public' | 'b2b', userId: string) => {
  if (isImpersonated()) return;
  const key = `oze-presence-${app}-${userId}`;
  try {
    const last = Number(window.localStorage.getItem(key) || 0);
    if (Date.now() - last < THROTTLE_MS) return;
    window.localStorage.setItem(key, String(Date.now()));
  } catch {
    // stockage indisponible : la base limite quand même les écritures
  }
  void supabase.rpc('touch_app_presence', { p_app: app }).then(() => undefined, () => undefined);
};

export const startAppPresence = (app: 'public' | 'b2b') => {
  if (started) return;
  started = true;
  supabase.auth.onAuthStateChange((_event, session) => {
    if (session?.user) touch(app, session.user.id);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) touch(app, data.session.user.id);
    });
  });
};
