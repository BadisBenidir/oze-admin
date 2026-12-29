// Réponses de b2b-signup en anglais quand la page d'inscription est en anglais
// (body.lang === 'en', landing b2b.ozeparis.com) : messages d'erreur et libellé
// du code promo. Les messages français restent la référence ; un message absent
// de la table est renvoyé tel quel.

const ERRORS_EN: Record<string, string> = {
  'Vous avez déjà un compte avec cet email. Connectez-vous pour reprendre votre abonnement.':
    'You already have an account with this email. Log in to resume your subscription.',
  'Cet email est déjà utilisé. Merci d\'en choisir un autre.': 'This email is already in use. Please choose another one.',
  'Configuration serveur manquante': 'Server configuration missing',
  'Requête invalide': 'Invalid request',
  'Session inconnue': 'Unknown session',
  'Pass invalide': 'Invalid pass',
  'Pass inconnu': 'Unknown pass',
  'Pass indisponible': 'Pass unavailable',
  'Lien invalide': 'Invalid link',
  'Ce lien n\'est plus valable. Recommencez votre inscription.': 'This link is no longer valid. Please start your sign-up again.',
  'Cette inscription est déjà réglée : connectez-vous à votre espace.': 'This sign-up has already been paid: log in to your account.',
  'Prénom et nom requis': 'First and last name required',
  'Email invalide': 'Invalid email',
  'Téléphone invalide': 'Invalid phone number',
  'Adresse de facturation incomplète': 'Incomplete billing address',
  'Le mot de passe doit contenir au moins 8 caractères': 'The password must be at least 8 characters long',
  'Le mot de passe doit contenir au plus 72 caractères': 'The password must be at most 72 characters long',
  'Les conditions générales de vente doivent être acceptées': 'The terms of sale must be accepted',
  'L\'inscription a échoué, réessayez dans un instant.': 'Sign-up failed, please try again in a moment.',
  'Saisissez un code promo': 'Enter a promo code',
  'Ce code promo n\'est pas valable': 'This promo code is not valid',
  'Ce code promo a expiré': 'This promo code has expired',
  'Ce code promo ne s\'applique pas à ce pass': 'This promo code does not apply to this pass',
  'Ce code promo a atteint sa limite d\'utilisation': 'This promo code has reached its usage limit',
};

/** « 12,50 € » → « €12.50 » ; « -20 % » → « -20% ». */
const euroEn = (s: string) => s.replace(/(\d+),(\d{2}) €/g, '€$1.$2').replace(/(\d+(?:,\d+)?) %/g, (_m, n: string) => `${n.replace(',', '.')}%`);

/** Libellé de remise (subscriptionPromo.ts) en anglais. */
export const promoLabelEn = (label: string) =>
  euroEn(label)
    .replace(/ le premier mois, puis /, ' the first month, then ')
    .replace(/ le premier mois$/, ' the first month')
    .replace(/ par mois$/, ' per month')
    .replace(/ chaque mois$/, ' every month')
    .replace(/ pendant (\d+) mois$/, ' for $1 months');

export const translateSignupError = (message: string) => ERRORS_EN[message] ?? message;

/** Réécrit une réponse JSON de b2b-signup en anglais (erreur et libellé promo). */
export async function localizeSignupResponse(res: Response, lang: 'fr' | 'en'): Promise<Response> {
  if (lang !== 'en' || !(res.headers.get('Content-Type') || '').includes('application/json')) return res;
  const body = await res.clone().json().catch(() => null);
  if (!body || typeof body !== 'object') return res;
  const out = { ...body } as Record<string, unknown>;
  if (typeof out.error === 'string') out.error = translateSignupError(out.error);
  if (typeof out.label === 'string') out.label = promoLabelEn(out.label);
  return new Response(JSON.stringify(out), { status: res.status, headers: res.headers });
}
