import React from 'react';

/** Champs de profil (0316) : origine de l'inscription et dernière connexion par site. */
export interface AppPresenceFields {
  signup_app?: 'public' | 'b2b' | null;
  last_public_seen_at?: string | null;
  last_b2b_seen_at?: string | null;
}

const ago = (iso: string) => {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 15) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.round(h / 24);
  if (d < 31) return `il y a ${d} j`;
  return `le ${new Date(iso).toLocaleDateString('fr-FR')}`;
};

const exact = (iso: string) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/**
 * Où le compte s'est inscrit et sa dernière connexion sur chaque site :
 * « Public » = ozeparis.com, « B2B » = espace pro. Suivi depuis le 02/12/2026.
 */
export const AppPresence: React.FC<AppPresenceFields & { className?: string }> = ({ signup_app, last_public_seen_at, last_b2b_seen_at, className = '' }) => {
  const chip = (label: string, seen: string | null | undefined, color: string) => (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${seen ? color : 'bg-gray-50 text-gray-400'}`}
      title={seen ? `Dernière connexion ${label} : ${exact(seen)}` : `Aucune connexion ${label} depuis le début du suivi (02/12/2026)`}
    >
      {label} · {seen ? ago(seen) : 'jamais'}
    </span>
  );
  return (
    <div className={`flex flex-wrap items-center gap-1 ${className}`}>
      {signup_app && (
        <span className="text-[11px] text-gray-500" title="Site sur lequel le compte a été créé">
          Inscrit {signup_app === 'b2b' ? 'en B2B' : 'sur le site public'}
        </span>
      )}
      {chip('Public', last_public_seen_at, 'bg-sky-50 text-sky-700')}
      {chip('B2B', last_b2b_seen_at, 'bg-violet-50 text-violet-700')}
    </div>
  );
};
