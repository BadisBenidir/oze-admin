import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle, ArrowLeft, Check, CreditCard, KeyRound, Lock, Mail, MapPin, Phone, Shield, Tag, User, UserPlus, X,
} from 'lucide-react';
import { Analytics } from '@vercel/analytics/react';
import { invokeEdgeFunction } from '../../utils/invokeEdgeFunction';
import { supabase } from '../../lib/supabase';
import { CGV_VERSION } from '../../config/legal';
import { useGooglePlacesAutocomplete } from '../../hooks/useGooglePlacesAutocomplete';
import logo from './assets/logo_oze_paris_b2b.png';
import { LOGIN_URL, SUPPORT_EMAIL, plansFor, periodFor, type Plan, type SignupPlanId } from './plans';
import { useLang, LangSwitch, type Lang } from './i18n';
import { SIGNUP_TEXT as TEXT, COUNTRY_EN, COUNTRY_FROM_EN, type SignupText } from './signupContent';

/**
 * Page d'inscription au Club B2B (/inscription?pass=drops|revendeur), entre la
 * landing et le paiement Stripe. Même mise en page que la page de commande
 * du site principal (étapes, formulaire à gauche, récapitulatif collant à droite).
 *
 * Seulement l'identité, le mot de passe (choisi ici : aucun email
 * d'invitation) et l'adresse de FACTURATION : le statut juridique et
 * les infos d'entreprise se déclarent ensuite dans « Mon profil » (requis
 * pour acheter ou enchérir), l'adresse de livraison à chaque demande
 * d'expédition.
 *
 * À l'envoi : l'Edge Function b2b-signup refuse un email déjà utilisé, crée le
 * compte (en attente) puis renvoie l'URL de la session Stripe ; le webhook
 * active le compte une fois le paiement confirmé (0167).
 *
 * /inscription/merci : retour après paiement ; ?paiement=annule : retour
 * après abandon du paiement (le compte existe déjà, à finaliser en se connectant).
 */

type FormData = {
  first_name: string;
  last_name: string;
  email: string;
  email_confirm: string;
  phone: string;
  billing_address: string;
  billing_postal_code: string;
  billing_city: string;
  billing_country: string;
  password: string;
  password_confirm: string;
};

const EMPTY: FormData = {
  first_name: '', last_name: '', email: '', email_confirm: '', phone: '',
  billing_address: '', billing_postal_code: '', billing_city: '', billing_country: 'France',
  password: '', password_confirm: '',
};

// Valeurs envoyées au serveur (b2b-signup, countryCode) : toujours en français (libellés EN : signupContent.ts).
const COUNTRIES = ['France', 'Belgique', 'Suisse', 'Luxembourg', 'Monaco', 'Allemagne', 'Italie', 'Espagne', 'Royaume-Uni', 'Autre'];

// Brouillon conservé dans l'onglet : si le visiteur revient de Stripe sans
// payer, il retrouve ses informations.
const DRAFT_KEY = 'oze-b2b-signup-draft';

interface PromoPreview {
  code: string;
  label: string;
  firstAmount: number;
  regularAmount: number;
}

const signupPlans = (lang: Lang) => plansFor(lang).filter((p): p is Plan & { id: SignupPlanId } => p.id === 'drops' || p.id === 'revendeur');
const useText = (): SignupText => TEXT[useLang()];

const readPlanFromUrl = (): SignupPlanId => {
  const pass = new URLSearchParams(window.location.search).get('pass');
  return pass === 'drops' ? 'drops' : 'revendeur';
};

const validate = (f: FormData, termsAccepted: boolean, m: SignupText['err']) => {
  const e: Partial<Record<keyof FormData | 'terms', string>> = {};
  if (!f.first_name.trim()) e.first_name = m.first_name;
  if (!f.last_name.trim()) e.last_name = m.last_name;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) e.email = m.email;
  // Double saisie : une faute de frappe ferait perdre l'accès au compte, l'email de bienvenue et les factures.
  else if (f.email_confirm.trim().toLowerCase() !== f.email.trim().toLowerCase()) e.email_confirm = m.email_confirm;
  if (f.phone.replace(/\D/g, '').length < 6) e.phone = m.phone;
  if (!f.billing_address.trim()) e.billing_address = m.billing_address;
  if (!f.billing_postal_code.trim()) e.billing_postal_code = m.billing_postal_code;
  if (!f.billing_city.trim()) e.billing_city = m.billing_city;
  if (f.password.length < 8) e.password = m.password;
  if (f.password_confirm !== f.password) e.password_confirm = m.password_confirm;
  if (!termsAccepted) e.terms = m.terms;
  return e;
};

const Field: React.FC<{
  label: string;
  icon?: React.ElementType;
  error?: string;
  children: (className: string) => React.ReactNode;
}> = ({ label, icon: Icon, error, children }) => (
  <div>
    <label className="mb-1.5 block text-xs font-medium text-gray-700">
      {label} <span className="text-red-500">*</span>
    </label>
    <div className="relative">
      {Icon && <Icon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />}
      {children(
        `w-full ${Icon ? 'pl-9' : 'pl-3'} pr-3 py-2.5 text-sm border bg-white focus:outline-none focus:border-black ${
          error ? 'border-red-500' : 'border-gray-300'
        }`
      )}
    </div>
    {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
  </div>
);

const SectionHeader: React.FC<{ n: number; title: string; subtitle: string }> = ({ n, title, subtitle }) => (
  <div className="border-b border-gray-100 p-4 sm:p-5">
    <h2 className="flex items-center text-base font-semibold text-gray-900">
      <span className="mr-2.5 flex h-6 w-6 items-center justify-center rounded-full bg-black text-xs font-medium text-white">{n}</span>
      {title}
    </h2>
    <p className="mt-1 text-xs text-gray-600 sm:text-sm">{subtitle}</p>
  </div>
);

const Header: React.FC<{ current: string }> = ({ current }) => {
  const t = useText();
  return (
  <div className="sticky top-0 z-40 border-b border-gray-200 bg-white shadow-sm">
    <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
      <div className="relative flex h-14 items-center justify-between">
        <a href="/#tarifs" className="group flex items-center text-sm text-gray-600 transition-colors hover:text-gray-900">
          <ArrowLeft className="mr-2 h-4 w-4 transition-transform group-hover:-translate-x-1" />
          <span className="hidden font-medium sm:inline">{t.back}</span>
        </a>
        <a href="/" className="absolute left-1/2 -translate-x-1/2" aria-label={t.home}>
          <img src={logo} alt="OZË Paris — B2B Solutions" className="h-9 w-auto" />
        </a>
        <div className="flex items-center gap-3">
        <div className="hidden items-center space-x-3 text-xs text-gray-500 sm:flex">
          <span>{t.offers}</span>
          <svg className="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
          </svg>
          <span className="font-medium text-gray-900">{current}</span>
        </div>
        <LangSwitch />
        </div>
      </div>
    </div>
  </div>
  );
};

const Steps: React.FC<{ current: number }> = ({ current }) => {
  const t = useText();
  const steps = [
    { id: 1, title: t.steps[0], icon: UserPlus },
    { id: 2, title: t.steps[1], icon: CreditCard },
    { id: 3, title: t.steps[2], icon: KeyRound },
  ];
  return (
    <div className="mb-6 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-center justify-between">
        {steps.map((step, index) => {
          const Icon = step.icon;
          const isActive = current === step.id;
          const isCompleted = current > step.id;
          return (
            <React.Fragment key={step.id}>
              <div className="flex flex-col items-center">
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-full transition-all duration-300 sm:h-10 sm:w-10 ${
                    isCompleted
                      ? 'bg-green-500 text-white shadow-lg'
                      : isActive
                        ? 'scale-110 bg-black text-white shadow-lg'
                        : 'border-2 border-gray-300 bg-gray-100 text-gray-400'
                  }`}
                >
                  {isCompleted ? <Check className="h-4 w-4 sm:h-5 sm:w-5" /> : <Icon className="h-4 w-4" />}
                </div>
                <span
                  className={`mt-2 text-xs font-medium ${
                    isActive ? 'text-black' : isCompleted ? 'text-green-600' : 'text-gray-500'
                  }`}
                >
                  {step.title}
                </span>
              </div>
              {index < steps.length - 1 && (
                <div className="mx-2 flex-1 sm:mx-4">
                  <div className="h-1 rounded-full bg-gray-200">
                    <div
                      className={`h-1 rounded-full transition-all duration-500 ${current > step.id ? 'w-full bg-green-500' : 'w-0'}`}
                    />
                  </div>
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};

const PAGE_BG = { background: 'linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%)' };

/** Retour de Stripe après paiement (sur pro.ozeparis.com, email en ?email=) :
 * connexion immédiate avec le mot de passe choisi, puis ouverture de l'espace
 * pro. /catalogue?abonnement=ok attend l'activation par le webhook (voir
 * SubscriptionGate) avant d'afficher le catalogue. */
const SignupThanks: React.FC = () => {
  const T = useText();
  const t = T.thanks;
  const [email, setEmail] = useState(() => new URLSearchParams(window.location.search).get('email') || '');
  const [password, setPassword] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  // Ancien lien de retour sur b2b.ozeparis.com : la session doit s'ouvrir sur pro.*, on y renvoie.
  const onProDomain = !window.location.hostname.startsWith('b2b.');
  // Le compte n'est créé qu'une fois le paiement confirmé (0175) : on attend
  // qu'il existe avant de proposer la connexion (b2b-signup, action "status").
  const sessionId = new URLSearchParams(window.location.search).get('session_id');
  const [account, setAccount] = useState<'checking' | 'ready' | 'slow'>(sessionId ? 'checking' : 'ready');

  useEffect(() => {
    document.title = t.title;
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      // stockage indisponible : rien à nettoyer
    }
  }, [t]);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    let attempts = 0;
    const check = async () => {
      if (cancelled) return;
      attempts += 1;
      const { data } = await invokeEdgeFunction<{ ready: boolean }>('b2b-signup', { action: 'status', session_id: sessionId });
      if (cancelled) return;
      if (data?.ready) {
        setAccount('ready');
        return;
      }
      if (attempts >= 45) {
        setAccount('slow');
        return;
      }
      setTimeout(check, 2000);
    };
    check();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSigningIn(true);
    setLoginError(null);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      setLoginError(t.wrong);
      setSigningIn(false);
      return;
    }
    window.location.replace('/catalogue?abonnement=ok');
  };

  return (
    <div className="min-h-screen" style={PAGE_BG}>
      <Header current={T.crumbs.confirm} />
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
        <Steps current={3} />
        <div className="rounded-xl border border-gray-200 bg-white p-6 text-center shadow-sm sm:p-8">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-green-500 text-white">
            <Check className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-xl font-bold text-gray-900">{t.heading}</h1>
          {account === 'checking' ? (
            <div className="mx-auto mt-6 max-w-sm">
              <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-gray-900 border-t-transparent" />
              <p className="mt-3 text-sm text-gray-600">{t.creating}</p>
            </div>
          ) : (
            <p className="mx-auto mt-2 max-w-md text-sm text-gray-600">
              {account === 'slow'
                ? t.slow
                : t.emailSent}
              {onProDomain ? t.enterPassword : t.loginToAccess}
            </p>
          )}

          {account === 'checking' ? null : onProDomain ? (
            <form onSubmit={handleLogin} className="mx-auto mt-6 max-w-sm space-y-3 text-left">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                  className="w-full border border-gray-300 px-3 py-2.5 text-sm focus:border-gray-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">{t.password}</label>
                <input
                  type="password"
                  required
                  autoFocus={Boolean(email)}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  className="w-full border border-gray-300 px-3 py-2.5 text-sm focus:border-gray-900 focus:outline-none"
                />
              </div>
              {loginError && (
                <p className="flex items-start gap-2 text-sm text-red-700">
                  <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /> {loginError}
                </p>
              )}
              <button
                type="submit"
                disabled={signingIn}
                className="w-full bg-black px-6 py-2.5 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
              >
                {signingIn ? t.signingIn : t.access}
              </button>
            </form>
          ) : (
            <div className="mt-6 flex justify-center">
              <a href={LOGIN_URL} className="inline-flex items-center justify-center bg-black px-6 py-2.5 text-sm font-medium text-white hover:bg-gray-800">
                {t.login}
              </a>
            </div>
          )}

          <div className="mx-auto mt-6 max-w-md space-y-3 text-left text-sm text-gray-700">
            <p className="flex items-start gap-3">
              <User className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-900" />
              {t.legal}
            </p>
          </div>
          <div className="mt-6 flex justify-center">
            <a href={`mailto:${SUPPORT_EMAIL}`} className="text-sm text-gray-500 underline-offset-2 hover:text-gray-900 hover:underline">
              {t.question}{SUPPORT_EMAIL}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};

/** Lien de l'email de relance (/inscription/reprendre?id=…) : rouvre le
 * paiement d'une inscription jamais payée, sans ressaisir le formulaire. */
const SignupResume: React.FC = () => {
  const lang = useLang();
  const t = TEXT[lang].resume;
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<string | undefined>();

  useEffect(() => {
    document.title = t.title;
    const id = new URLSearchParams(window.location.search).get('id');
    if (!id) {
      setError(t.incomplete);
      return;
    }
    invokeEdgeFunction<{ url: string }>('b2b-signup', { action: 'resume', signup_id: id, lang }).then(({ data, error: err, code: errCode }) => {
      if (data?.url) {
        window.location.href = data.url;
        return;
      }
      setCode(errCode);
      setError(err || t.failed);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const alreadyAccount = code === 'already_paid' || code === 'existing_subscriber' || code === 'email_taken';

  return (
    <div className="min-h-screen" style={PAGE_BG}>
      <Header current={TEXT[lang].crumbs.payment} />
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
        <Steps current={2} />
        <div className="rounded-xl border border-gray-200 bg-white p-6 text-center shadow-sm sm:p-8">
          {!error ? (
            <>
              <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-gray-900 border-t-transparent" />
              <p className="mt-3 text-sm text-gray-600">{t.opening}</p>
            </>
          ) : (
            <>
              <AlertCircle className="mx-auto h-8 w-8 text-amber-500" />
              <p className="mt-3 text-sm text-gray-700">{error}</p>
              <div className="mt-5 flex justify-center">
                <a
                  href={alreadyAccount ? LOGIN_URL : '/inscription'}
                  className="inline-flex items-center justify-center bg-black px-6 py-2.5 text-sm font-medium text-white hover:bg-gray-800"
                >
                  {alreadyAccount ? t.login : t.restart}
                </a>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

const signupPath = window.location.pathname.replace(/\/$/, '');

export const B2BSignup: React.FC = () => (
  <>
    {/* Vercel Web Analytics : mesure du tunnel inscription → paiement → remerciement */}
    <Analytics />
    {signupPath === '/inscription/merci' ? <SignupThanks /> : signupPath === '/inscription/reprendre' ? <SignupResume /> : <SignupForm />}
  </>
);

const SignupForm: React.FC = () => {
  const lang = useLang();
  const T = TEXT[lang];
  const t = T.form;
  const PERIOD = periodFor(lang);
  const SIGNUP_PLANS = signupPlans(lang);
  const [planId, setPlanId] = useState<SignupPlanId>(readPlanFromUrl);
  const [form, setForm] = useState<FormData>(() => {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      return raw ? { ...EMPTY, ...JSON.parse(raw), password: '', password_confirm: '' } : EMPTY;
    } catch {
      return EMPTY;
    }
  });
  const [termsAccepted, setTermsAccepted] = useState(false);
  // Code promo (codes promotionnels Stripe), vérifié par b2b-signup (action
  // "promo") puis revalidé côté serveur à l'envoi.
  const [promoInput, setPromoInput] = useState('');
  const [promo, setPromo] = useState<PromoPreview | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [checkingPromo, setCheckingPromo] = useState(false);
  const [errors, setErrors] = useState<ReturnType<typeof validate>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Compte d'abonné déjà existant pour cet email (non payé ou résilié) : on renvoie vers la connexion.
  const [existingAccount, setExistingAccount] = useState(false);
  const paymentCancelled = new URLSearchParams(window.location.search).get('paiement') === 'annule';

  const plan = SIGNUP_PLANS.find((p) => p.id === planId)!;

  const applyPromo = async (code: string) => {
    if (!code.trim()) return;
    setCheckingPromo(true);
    setPromoError(null);
    const { data, error } = await invokeEdgeFunction<PromoPreview>('b2b-signup', { action: 'promo', plan: planId, code: code.trim(), lang });
    setCheckingPromo(false);
    if (data?.code) {
      setPromo(data);
    } else {
      setPromo(null);
      setPromoError(error || t.invalidPromo);
    }
  };

  // Changement de pass : la remise est recalculée pour le nouveau pass.
  const promoCodeRef = useRef<string | null>(null);
  promoCodeRef.current = promo?.code ?? null;
  useEffect(() => {
    if (promoCodeRef.current) applyPromo(promoCodeRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId]);

  const removePromo = () => {
    setPromo(null);
    setPromoInput('');
    setPromoError(null);
  };

  const formatEuros = (n: number) => (lang === 'en' ? `€${n.toFixed(2)}` : n.toFixed(2).replace('.', ',') + ' €');
  const dueToday = promo ? formatEuros(promo.firstAmount) : plan.price;

  useEffect(() => {
    document.title = t.pageTitle(plan.name);
    window.history.replaceState({}, '', `/inscription?pass=${planId}${paymentCancelled ? '&paiement=annule' : ''}`);
  }, [planId, plan.name, paymentCancelled]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    try {
      // Jamais le mot de passe dans le brouillon.
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...form, password: '', password_confirm: '' }));
    } catch {
      // stockage indisponible (navigation privée) : pas de brouillon, sans gravité
    }
  }, [form]);

  const addressRef = useRef<HTMLInputElement>(null);
  useGooglePlacesAutocomplete(addressRef, (place) => {
    setForm((prev) => ({
      ...prev,
      billing_address: place.address || prev.billing_address,
      billing_city: place.city || prev.billing_city,
      billing_postal_code: place.postal_code || prev.billing_postal_code,
      billing_country: COUNTRIES.includes(place.country)
        ? place.country
        : COUNTRY_FROM_EN[place.country] || prev.billing_country,
    }));
  });

  const set = (key: keyof FormData) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm((prev) => ({ ...prev, [key]: e.target.value }));
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    const found = validate(form, termsAccepted, T.err);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      document.querySelector('[data-signup-form]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    setSubmitting(true);
    setExistingAccount(false);
    const trimmed = Object.fromEntries(
      Object.entries(form).map(([k, v]) => [k, k.startsWith('password') ? v : v.trim()])
    ) as FormData;
    const { data, error, code } = await invokeEdgeFunction<{ url: string }>('b2b-signup', {
      plan: planId,
      first_name: trimmed.first_name,
      last_name: trimmed.last_name,
      email: trimmed.email.toLowerCase(),
      phone: trimmed.phone,
      billing_address: trimmed.billing_address,
      billing_postal_code: trimmed.billing_postal_code,
      billing_city: trimmed.billing_city,
      billing_country: trimmed.billing_country,
      password: trimmed.password,
      terms_accepted: true,
      cgv_version: CGV_VERSION,
      lang,
      ...(promo ? { promo_code: promo.code } : {}),
    });

    if (data?.url) {
      window.location.href = data.url;
      return;
    }

    setSubmitting(false);
    if (code === 'existing_subscriber') {
      setExistingAccount(true);
    } else if (code === 'invalid_promo') {
      setPromo(null);
      setPromoError(error || t.expiredPromo);
    } else if (code === 'email_taken') {
      setErrors((prev) => ({ ...prev, email: error || t.emailTaken }));
      document.querySelector('[data-signup-form]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      setSubmitError(error || t.failed);
    }
  };

  return (
    <div className="min-h-screen text-sm" style={PAGE_BG}>
      <Header current={T.crumbs.signup} />

      {/* Titre */}
      <div className="border-b border-gray-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">{t.heading}</h1>
              <p className="mt-1 text-xs text-gray-600 sm:text-sm">{t.sub}</p>
            </div>
            <div className="hidden text-right sm:block">
              <div className="text-xs text-gray-500">{plan.name}</div>
              <div className="text-lg font-bold text-gray-900">
                {plan.price} <span className="text-xs font-normal text-gray-500">{PERIOD}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8">
        <Steps current={1} />

        {paymentCancelled && (
          <div className="mb-6 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
            <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0" />
            <div>
              <p className="font-semibold">{t.cancelledTitle}</p>
              <p className="mt-0.5 text-xs sm:text-sm">{t.cancelledText}</p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Formulaire */}
          <div className="lg:col-span-7" data-signup-form>
              <form id="signup-form" onSubmit={handleSubmit} noValidate className="space-y-5">
                {/* 1. Vous */}
                <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
                  <SectionHeader n={1} title={t.s1} subtitle={t.s1sub} />
                  <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 sm:p-5">
                    <Field label={t.firstName} icon={User} error={errors.first_name}>
                      {(cls) => <input className={cls} value={form.first_name} onChange={set('first_name')} placeholder={t.firstName} autoComplete="given-name" />}
                    </Field>
                    <Field label={t.lastName} icon={User} error={errors.last_name}>
                      {(cls) => <input className={cls} value={form.last_name} onChange={set('last_name')} placeholder={t.lastName} autoComplete="family-name" />}
                    </Field>
                    <Field label={t.email} icon={Mail} error={errors.email}>
                      {(cls) => <input type="email" className={cls} value={form.email} onChange={set('email')} placeholder={t.emailPh} autoComplete="email" />}
                    </Field>
                    <Field label={t.emailConfirm} icon={Mail} error={errors.email_confirm}>
                      {(cls) => (
                        <input
                          type="email"
                          className={cls}
                          value={form.email_confirm}
                          onChange={set('email_confirm')}
                          onPaste={(e) => e.preventDefault()}
                          placeholder={t.emailConfirmPh}
                          autoComplete="off"
                        />
                      )}
                    </Field>
                    <Field label={t.phone} icon={Phone} error={errors.phone}>
                      {(cls) => <input type="tel" className={cls} value={form.phone} onChange={set('phone')} placeholder={t.phonePh} autoComplete="tel" />}
                    </Field>
                  </div>
                  {existingAccount && (
                    <div className="mx-4 mb-4 flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-blue-900 sm:mx-5 sm:mb-5">
                      <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                      <p className="text-xs sm:text-sm">
                        {t.existingBefore}
                        <a href={LOGIN_URL} className="font-semibold underline">{t.existingLink}</a>{t.existingAfter}
                      </p>
                    </div>
                  )}
                </div>

                {/* 2. Mot de passe */}
                <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
                  <SectionHeader n={2} title={t.s2} subtitle={t.s2sub} />
                  <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 sm:p-5">
                    <Field label={t.password} icon={Lock} error={errors.password}>
                      {(cls) => <input type="password" className={cls} value={form.password} onChange={set('password')} placeholder={t.passwordPh} autoComplete="new-password" />}
                    </Field>
                    <Field label={t.confirm} icon={Lock} error={errors.password_confirm}>
                      {(cls) => <input type="password" className={cls} value={form.password_confirm} onChange={set('password_confirm')} placeholder={t.confirmPh} autoComplete="new-password" />}
                    </Field>
                  </div>
                </div>

                {/* 3. Facturation */}
                <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
                  <SectionHeader
                    n={3}
                    title={t.s3}
                    subtitle={t.s3sub}
                  />
                  <div className="space-y-4 p-4 sm:p-5">
                    <Field label={t.address} icon={MapPin} error={errors.billing_address}>
                      {(cls) => (
                        <input ref={addressRef} className={cls} value={form.billing_address} onChange={set('billing_address')} placeholder={t.addressPh} autoComplete="off" />
                      )}
                    </Field>
                    <div className="grid grid-cols-2 gap-4">
                      <Field label={t.postal} error={errors.billing_postal_code}>
                        {(cls) => <input className={cls} value={form.billing_postal_code} onChange={set('billing_postal_code')} placeholder="75001" autoComplete="postal-code" />}
                      </Field>
                      <Field label={t.city} error={errors.billing_city}>
                        {(cls) => <input className={cls} value={form.billing_city} onChange={set('billing_city')} placeholder="Paris" autoComplete="address-level2" />}
                      </Field>
                    </div>
                    <Field label={t.country}>
                      {(cls) => (
                        <select className={cls} value={form.billing_country} onChange={set('billing_country')}>
                          {COUNTRIES.map((c) => <option key={c} value={c}>{lang === 'en' ? COUNTRY_EN[c] || c : c}</option>)}
                        </select>
                      )}
                    </Field>
                  </div>
                </div>
              </form>
          </div>

          {/* Récapitulatif */}
          <div className="lg:col-span-5">
            <div className="sticky top-20">
              <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
                <div className="border-b border-gray-100 p-4 sm:p-5">
                  <h3 className="text-base font-semibold text-gray-900">{t.summary}</h3>
                </div>
                <div className="p-4 sm:p-5">
                  {(
                    <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-lg bg-gray-100 p-1">
                      {SIGNUP_PLANS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setPlanId(p.id)}
                          className={`rounded-md py-1.5 text-xs font-medium transition-colors sm:text-sm ${
                            p.id === planId ? 'bg-white text-black shadow-sm' : 'text-gray-500 hover:text-gray-800'
                          }`}
                        >
                          {p.name}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="font-semibold text-gray-900">{plan.name}</p>
                      <p className="mt-0.5 text-xs text-gray-500">{plan.pitch}</p>
                    </div>
                    <div className="text-right">
                      <p className="whitespace-nowrap font-semibold text-gray-900">{plan.price}</p>
                      <p className="text-xs text-gray-500">{PERIOD}</p>
                    </div>
                  </div>
                  <ul className="mt-4 space-y-2">
                    {plan.features.map((f) => (
                      <li
                        key={f.label}
                        className={`flex items-start gap-2 text-xs sm:text-sm ${f.included ? 'text-gray-700' : 'text-gray-300 line-through'}`}
                      >
                        {f.included ? (
                          <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-gray-900" strokeWidth={2.5} />
                        ) : (
                          <X className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                        )}
                        {f.label}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-5 space-y-1.5 border-t border-gray-100 pt-4">
                    <div className="flex justify-between text-xs text-gray-600 sm:text-sm">
                      <span>{t.commitment}</span>
                      <span className="font-medium text-gray-900">{t.noCommitment}</span>
                    </div>
                    {promo && (
                      <div className="flex items-center justify-between gap-2 text-xs text-green-700 sm:text-sm">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <Tag className="h-3.5 w-3.5 flex-shrink-0" />
                          <span className="truncate">
                            {t.code} <strong>{promo.code}</strong> : {promo.label}
                          </span>
                        </span>
                        <button type="button" onClick={removePromo} className="flex-shrink-0 text-gray-400 hover:text-gray-700" title={t.removeCode}>
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    <div className="flex justify-between text-sm font-semibold text-gray-900 sm:text-base">
                      <span>{t.dueToday}</span>
                      <span>
                        {promo && <span className="mr-1.5 text-xs font-normal text-gray-400 line-through sm:text-sm">{plan.price}</span>}
                        {dueToday}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500">
                      {promo && (promo.label.endsWith('chaque mois') || promo.label.endsWith('every month'))
                        ? t.thenMonthly(dueToday, PERIOD)
                        : promo
                        ? t.thenAfterPromo(plan.price, PERIOD)
                        : t.thenMonthly(plan.price, PERIOD)}
                    </p>
                  </div>

                  {/* Code promo */}
                  {!promo && (
                    <div className="mt-4">
                      <div className="flex gap-2">
                        <div className="relative min-w-0 flex-1">
                          <Tag className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                          <input
                            type="text"
                            value={promoInput}
                            onChange={(e) => {
                              setPromoInput(e.target.value.toUpperCase());
                              if (promoError) setPromoError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                applyPromo(promoInput);
                              }
                            }}
                            placeholder={t.promoPh}
                            className="w-full rounded-lg border border-gray-200 py-2 pl-9 pr-3 text-sm uppercase placeholder:normal-case focus:border-gray-400 focus:outline-none"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => applyPromo(promoInput)}
                          disabled={checkingPromo || !promoInput.trim()}
                          className="rounded-lg border border-gray-900 px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-900 hover:text-white disabled:opacity-40"
                        >
                          {checkingPromo ? '…' : t.apply}
                        </button>
                      </div>
                      {promoError && <p className="mt-1.5 text-xs text-red-500">{promoError}</p>}
                    </div>
                  )}

                  {/* CGV + paiement, dans la même carte que le récapitulatif */}
                  <div className="mt-5 border-t border-gray-100 pt-4">
                    <label className="flex cursor-pointer items-start gap-3 text-xs text-gray-700 sm:text-sm">
                      <input
                        type="checkbox"
                        checked={termsAccepted}
                        onChange={(e) => {
                          setTermsAccepted(e.target.checked);
                          if (errors.terms) setErrors((prev) => ({ ...prev, terms: undefined }));
                        }}
                        className="mt-0.5 h-4 w-4 flex-shrink-0 accent-black"
                      />
                      <span>
                        {t.acceptBefore}
                        <a href="/cgv" target="_blank" rel="noopener noreferrer" className="font-medium underline hover:text-black">
                          {t.acceptLink}
                        </a>
                        {t.acceptAfter}
                      </span>
                    </label>
                    <p className="mt-2 pl-7 text-xs text-gray-500">
                      {t.dataBefore}
                      <a href="/confidentialite" target="_blank" rel="noopener noreferrer" className="underline hover:text-black">
                        {t.dataLink}
                      </a>
                      .
                    </p>
                    {errors.terms && <p className="mt-2 text-xs text-red-500">{errors.terms}</p>}


                    {submitError && (
                      <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{submitError}</div>
                    )}

                    <button
                      type="submit"
                      form="signup-form"
                      disabled={submitting}
                      className="mt-5 flex w-full items-center justify-center gap-2 bg-black py-3 font-medium text-white transition-colors hover:bg-gray-800 disabled:opacity-60"
                    >
                      {submitting ? (
                        <>
                          <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                          {t.saving}
                        </>
                      ) : (
                        <>
                          <CreditCard className="h-4 w-4" /> {t.pay}{promo ? dueToday : `${plan.price} ${PERIOD}`}
                        </>
                      )}
                    </button>
                    <p className="mt-2.5 text-center text-xs text-gray-500">
                      {t.redirect}
                    </p>
                  </div>
                </div>
              </div>

              {/* Sécurité, collé sous le récapitulatif */}
              <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-4">
                <div className="flex items-center">
                  <Shield className="mr-2 h-4 w-4 flex-shrink-0 text-blue-600" />
                  <span className="text-sm font-semibold text-blue-900">{t.secure}</span>
                </div>
                <p className="mt-1.5 text-xs text-blue-700">
                  {t.secureText}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-blue-600">
                  {t.badges.map((b) => (
                    <span key={b} className="flex items-center">
                      <Check className="mr-1 h-3.5 w-3.5" /> {b}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default B2BSignup;
