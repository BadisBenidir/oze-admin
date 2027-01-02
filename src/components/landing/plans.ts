/**
 * Offres du Club B2B et réglages Vercel associés, partagés entre la landing
 * (B2BLanding) et la page d'inscription (B2BSignup).
 *
 * Abonnement : chaque pass passe par /inscription, puis par une session
 * Stripe Checkout ouverte côté serveur (Edge Function b2b-signup, prix Stripe
 * STRIPE_PRICE_DROPS / STRIPE_PRICE_REVENDEUR côté Supabase) — voir 0167.
 * Les prix affichés ici doivent correspondre à ceux configurés dans Stripe.
 * Prix publics : PASS_PRICE_VALUES ci-dessous (Pass Drops 59,90 €, Pass
 * Revendeur 89,90 € depuis le 1er janvier 2027 ; 49,90 € / 79,90 € depuis
 * octobre 2026, 39,90 € / 69,90 € avant). Les abonnés inscrits avant une
 * hausse gardent leur tarif, y compris en changeant de pass
 * (LEGACY_PASS_PRICE_TIERS, prix Stripe STRIPE_PRICE_*_LEGACY) : leur espace
 * affiche le prix de leur abonnement (resellers.subscription_amount, 0219).
 *   VITE_B2B_SUBSCRIPTION_PERIOD          remplace "/ mois" (commun aux deux pass)
 *   VITE_B2B_WHATSAPP_NUMBER              remplace le numéro WhatsApp par défaut (international, ex. 33612345678)
 *                                         (Pass Boutiques ; sinon repli sur l'email)
 *   VITE_B2B_DISCORD_URL                  remplace l'invitation Discord par défaut
 */
const env = (key: string) => ((import.meta.env[key] as string | undefined) ?? '').trim();

export const PERIOD = env('VITE_B2B_SUBSCRIPTION_PERIOD') || '/ mois';

/** Prix publics actuels des pass (nouveaux abonnés). */
export const PASS_PRICE_VALUES = { drops: 59.9, revendeur: 89.9 } as const;
/**
 * Anciens tarifs, conservés par les abonnés inscrits avant chaque hausse, du
 * plus récent au plus ancien (même ordre que STRIPE_PRICE_*_LEGACY).
 */
export const LEGACY_PASS_PRICE_TIERS = [
  { drops: 49.9, revendeur: 79.9 },
  { drops: 39.9, revendeur: 69.9 },
] as const;

/**
 * Annonce de la hausse du 1er janvier 2027 sur la landing (affichage seul),
 * visible jusqu'au 31/12/2026 23:59:59 heure de Paris, puis masquée. La
 * hausse elle-même est appliquée dans PASS_PRICE_VALUES et dans Stripe.
 */
export const PRICE_INCREASE_DEADLINE = new Date('2026-12-31T23:59:59+01:00');
export const NEXT_PASS_PRICE_VALUES = { drops: 59.9, revendeur: 89.9 } as const;
export const isBeforePriceIncrease = (now: Date = new Date()) => now.getTime() <= PRICE_INCREASE_DEADLINE.getTime();

export const formatPassPrice = (n: number) =>
  `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/**
 * Prix d'un pass pour un abonné : un abonné à un ancien tarif (montant payé
 * inférieur au prix public de son pass) garde ce même ancien tarif, y compris
 * s'il change de pass ; sinon, prix public.
 */
export const passPriceFor = (
  target: 'drops' | 'revendeur',
  current?: { plan: 'drops' | 'revendeur' | null; amount: number | null } | null
): string => {
  const plan = current?.plan;
  const amount = Number(current?.amount) || 0;
  if (!plan || !amount || amount >= PASS_PRICE_VALUES[plan]) return formatPassPrice(PASS_PRICE_VALUES[target]);
  // Tarif exact de l'abonné, sinon (remise) le plus récent des tarifs inférieurs ou égaux au prix public.
  const tier =
    LEGACY_PASS_PRICE_TIERS.find((t) => Math.abs(t[plan] - amount) < 0.01) ??
    LEGACY_PASS_PRICE_TIERS.find((t) => amount >= t[plan]) ??
    LEGACY_PASS_PRICE_TIERS[LEGACY_PASS_PRICE_TIERS.length - 1];
  return formatPassPrice(tier[target]);
};
export const DISCORD_URL = env('VITE_B2B_DISCORD_URL') || 'https://discord.gg/qVX3ueywBu';
// Numéro WhatsApp des agents (Pass Boutiques, « Parler à un agent ») : format wa.me et format affiché.
export const WHATSAPP_NUMBER = (env('VITE_B2B_WHATSAPP_NUMBER') || '33743701734').replace(/\D/g, '');
export const WHATSAPP_DISPLAY = WHATSAPP_NUMBER.startsWith('33')
  ? `+33 ${WHATSAPP_NUMBER.slice(2).replace(/(\d)(?=(\d{2})+$)/g, '$1 ')}`
  : `+${WHATSAPP_NUMBER}`;
export const SUPPORT_EMAIL = 'contact@ozeparis.com';
export const accessRequestUrl = (pass: string) =>
  `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`Demande d'accès — ${pass} OZË Paris`)}`;
export const AGENT_URL = WHATSAPP_NUMBER
  ? `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent('Bonjour, je souhaite en savoir plus sur l\'une de vos solutions OZË PARIS.')}`
  : accessRequestUrl('Pass Boutiques');

/** Pass souscrivables en ligne (valeurs de b2b_signup_requests.plan). */
export type SignupPlanId = 'drops' | 'revendeur';

export type Plan = {
  id: SignupPlanId | 'boutiques';
  name: string;
  pitch: string;
  price: string;
  /** Prix à partir du 1er janvier 2027 (annonce de la hausse, voir PRICE_INCREASE_DEADLINE). */
  nextPrice?: string;
  featured?: boolean;
  badge?: string;
  intro?: string;
  features: { label: string; included: boolean }[];
  agent?: boolean; // bouton « Contacter un agent » (WhatsApp) au lieu de l'inscription
};

export const PLANS: Plan[] = [
  {
    id: 'drops',
    name: 'Pass Drops',
    pitch: 'Pour acheter sur le catalogue et les drops, à l\'unité.',
    price: formatPassPrice(PASS_PRICE_VALUES.drops),
    nextPrice: formatPassPrice(NEXT_PASS_PRICE_VALUES.drops),
    features: [
      { label: 'Drops & catalogue B2B, achat à l\'unité', included: true },
      { label: 'Certificats Entrupy disponibles', included: true },
      { label: 'Expédition groupée quand vous voulez', included: true },
      { label: 'Sessions d\'enchères privées', included: false },
      { label: 'Sourcing sur mesure', included: false },
    ],
  },
  {
    id: 'revendeur',
    name: 'Pass Revendeur',
    pitch: 'L\'accès complet à la plateforme pour les revendeurs.',
    price: formatPassPrice(PASS_PRICE_VALUES.revendeur),
    nextPrice: formatPassPrice(NEXT_PASS_PRICE_VALUES.revendeur),
    featured: true,
    badge: 'Accès complet',
    features: [
      { label: 'Drops & catalogue B2B, achat à l\'unité', included: true },
      { label: 'Sessions d\'enchères privées, lots dès 0 €', included: true },
      { label: 'Sourcing sur mesure', included: true },
      { label: 'Certificats Entrupy disponibles', included: true },
      { label: 'Expédition groupée quand vous voulez', included: true },
    ],
  },
  {
    id: 'boutiques',
    name: 'Pass Boutiques',
    pitch: 'Pour les boutiques et gros volumes, avec une équipe à vos côtés.',
    price: '',
    agent: true,
    intro: 'Tout le Pass Revendeur, plus :',
    features: [
      { label: 'Une équipe dédiée à votre boutique', included: true },
      { label: 'Un agent joignable en direct sur WhatsApp', included: true },
      { label: 'Sourcing en volume pour vos réassorts', included: true },
      { label: 'Conditions tarifaires sur mesure', included: true },
      { label: 'Plusieurs comptes pour votre équipe', included: true },
    ],
  },
];

export const signupUrl = (plan: SignupPlanId) => `/inscription?pass=${plan}`;

/** Domaine public de la landing (b2b.ozeparis.com) — voir isLandingHost dans App.tsx. */
export const isLandingHost = () => window.location.hostname.startsWith('b2b.');

/** Connexion à l'espace pro : toujours sur pro.ozeparis.com depuis le domaine
 * de la landing (même espace pour les abonnés que pour tous les revendeurs). */
export const LOGIN_URL = isLandingHost() ? 'https://pro.ozeparis.com/connexion' : '/connexion';

/* ---------- Pages publiques en anglais (landing, inscription) ---------- */
// Les pass, prix et offres sont identiques : seuls les textes changent.
// Le reste de l'app (espace pro, portail abonné) utilise PLANS / PERIOD (FR).

export type PublicLang = 'fr' | 'en';

export const periodFor = (lang: PublicLang) => (lang === 'en' ? '/ month' : PERIOD);

export const formatPassPriceFor = (n: number, lang: PublicLang) =>
  lang === 'en'
    ? `€${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : formatPassPrice(n);

export const agentUrlFor = (lang: PublicLang) =>
  lang === 'en' && WHATSAPP_NUMBER
    ? `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent("Hello, I'd like to know more about one of your OZË PARIS solutions.")}`
    : AGENT_URL;

const PLANS_EN: Plan[] = [
  {
    id: 'drops',
    name: 'Drops Pass',
    pitch: 'To buy from the catalogue and drops, piece by piece.',
    price: formatPassPriceFor(PASS_PRICE_VALUES.drops, 'en'),
    nextPrice: formatPassPriceFor(NEXT_PASS_PRICE_VALUES.drops, 'en'),
    features: [
      { label: 'B2B drops & catalogue, buy by the piece', included: true },
      { label: 'Entrupy certificates available', included: true },
      { label: 'Combined shipping whenever you want', included: true },
      { label: 'Private auction sessions', included: false },
      { label: 'Bespoke sourcing', included: false },
    ],
  },
  {
    id: 'revendeur',
    name: 'Reseller Pass',
    pitch: 'Full access to the platform for resellers.',
    price: formatPassPriceFor(PASS_PRICE_VALUES.revendeur, 'en'),
    nextPrice: formatPassPriceFor(NEXT_PASS_PRICE_VALUES.revendeur, 'en'),
    featured: true,
    badge: 'Full access',
    features: [
      { label: 'B2B drops & catalogue, buy by the piece', included: true },
      { label: 'Private auction sessions, lots from €0', included: true },
      { label: 'Bespoke sourcing', included: true },
      { label: 'Entrupy certificates available', included: true },
      { label: 'Combined shipping whenever you want', included: true },
    ],
  },
  {
    id: 'boutiques',
    name: 'Boutiques Pass',
    pitch: 'For boutiques and high volumes, with a team by your side.',
    price: '',
    agent: true,
    intro: 'Everything in the Reseller Pass, plus:',
    features: [
      { label: 'A team dedicated to your boutique', included: true },
      { label: 'An agent you can reach directly on WhatsApp', included: true },
      { label: 'Volume sourcing for your restocks', included: true },
      { label: 'Tailored pricing terms', included: true },
      { label: 'Multiple accounts for your team', included: true },
    ],
  },
];

export const plansFor = (lang: PublicLang): Plan[] => (lang === 'en' ? PLANS_EN : PLANS);
