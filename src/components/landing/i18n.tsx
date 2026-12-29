import React, { useEffect, useSyncExternalStore } from 'react';

/**
 * Langue des pages publiques (landing b2b.ozeparis.com, inscription, ventes).
 * Ordre : ?lang=fr|en dans l'URL (retour de Stripe sur pro.*), choix
 * mémorisé, puis langue du navigateur (français → FR, sinon EN). L'espace
 * pro reste en français.
 */
export type Lang = 'fr' | 'en';

const STORAGE_KEY = 'oze-lang';

const detect = (): Lang => {
  try {
    const param = new URLSearchParams(window.location.search).get('lang');
    if (param === 'fr' || param === 'en') {
      localStorage.setItem(STORAGE_KEY, param);
      return param;
    }
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'fr' || stored === 'en') return stored;
  } catch {
    // stockage indisponible : langue du navigateur
  }
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language || 'fr'];
  return (langs[0] || 'fr').toLowerCase().startsWith('fr') ? 'fr' : 'en';
};

let current: Lang | null = null;
const listeners = new Set<() => void>();
const get = (): Lang => (current ??= detect());

export const setLang = (lang: Lang) => {
  current = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // pas de mémorisation, sans gravité
  }
  listeners.forEach((l) => l());
};

/** Langue courante des pages publiques ; met à jour <html lang>. */
export const useLang = (): Lang => {
  const lang = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    get,
    get
  );
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  return lang;
};

/** Sélecteur FR / EN. `light` : sur fond sombre (header transparent sur la photo). */
export const LangSwitch: React.FC<{ light?: boolean; className?: string }> = ({ light = false, className = '' }) => {
  const lang = useLang();
  return (
    <div
      role="group"
      aria-label={lang === 'fr' ? 'Langue' : 'Language'}
      className={`inline-flex items-center rounded-full p-0.5 text-[11px] font-semibold ring-1 ${
        light ? 'ring-white/40' : 'ring-gray-300'
      } ${className}`}
    >
      {(['fr', 'en'] as const).map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => setLang(l)}
          aria-pressed={lang === l}
          className={`rounded-full px-2 py-0.5 uppercase transition-colors ${
            lang === l
              ? light
                ? 'bg-white text-black'
                : 'bg-black text-white'
              : light
                ? 'text-white/80 hover:text-white'
                : 'text-gray-500 hover:text-black'
          }`}
        >
          {l}
        </button>
      ))}
    </div>
  );
};
