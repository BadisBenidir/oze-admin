// Edge Function : generate-b2b-shipment-labels
//
// Génère 1 étiquette Sendcloud par colis configuré pour un shipment B2B
// (voir 0062_shipments_schema.sql / 0063_shipment_fulfillment_rpcs.sql).
// PREMIER appel Sendcloud côté oze-admin — reprend à l'identique le pattern
// déjà éprouvé côté oze-storefront (finalizeOrder.ts / bright-processor) :
// même endpoint v3, mêmes headers, même parsing de réponse, y compris le
// fallback "point relais saisi manuellement" (pas de code Sendcloud réel →
// pas de to_service_point, colis adressé directement au point relais).
//
// Différence structurelle : ici il n'y a pas UNE commande avec UNE adresse
// figée au checkout, mais un shipment (regroupement d'articles demandés par
// un revendeur) dont l'adresse de livraison a été choisie au moment de la
// demande (delivery_type/parcel_point sur `shipments`, voir
// reseller_request_item_delivery) — et potentiellement PLUSIEURS colis, un
// appel Sendcloud séparé par colis (jamais un seul appel avec plusieurs
// entrées dans `parcels`, cf. plan).
//
// Chaque colis est validé et commité indépendamment : un échec sur le colis
// 2 ne remet pas en cause le colis 1 déjà expédié — voir la boucle
// séquentielle plus bas.
//
// Réservé aux admins OZË (profiles.role='admin').
// Déploiement : `supabase functions deploy generate-b2b-shipment-labels`

import { createClient } from 'npm:@supabase/supabase-js@2';
import { hasAdminAccess } from '../_shared/adminAccess.ts';
import { computeSendcloudInsurance, insuredParcelFields } from '../_shared/sendcloudInsurance.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const SENDER_ADDRESS = {
  name: 'OZË PARIS',
  company_name: 'OZË PARIS',
  address_line_1: "6 Rue d'Armaillé",
  house_number: '6',
  postal_code: '75017',
  city: 'Paris',
  country_code: 'FR',
  phone_number: '+33767602910',
  email: 'contact@ozeparis.com',
};

const COUNTRY_CODES: Record<string, string> = {
  france: 'FR', belgique: 'BE', belgium: 'BE', suisse: 'CH', switzerland: 'CH', luxembourg: 'LU',
  espagne: 'ES', spain: 'ES', españa: 'ES',
};

// Repli quand aucun pays explicite n'est fourni par le point relais (le
// widget de sélection ne renseigne pas toujours ce champ) : un code postal à
// 4 chiffres n'est JAMAIS un vrai code postal français (toujours 5 chiffres),
// et correspond en pratique presque toujours à la Belgique pour nos
// revendeurs. Cas réel corrigé ici : un point relais belge (ex. "1090
// JETTE") envoyé à Sendcloud avec country_code="FR" par défaut silencieux —
// Sendcloud ne trouve alors aucune règle d'expédition pour FR + un code
// postal qui n'existe pas en France ("No shipping option could be found for
// the given country or postal code combination").
const guessCountryFromPostalCode = (postalCode: string | null | undefined): string | null => {
  const digits = String(postalCode || '').trim();
  if (/^\d{4}$/.test(digits)) return 'BE';
  if (/^\d{5}$/.test(digits)) return 'FR';
  return null;
};

const toCountryCode = (raw: string | null | undefined, postalCodeHint?: string | null): string => {
  const s = String(raw || '').trim();
  const postalGuess = guessCountryFromPostalCode(postalCodeHint);
  // Un code postal à 4 chiffres n'est JAMAIS un vrai code postal français
  // (toujours 5 chiffres) : ce signal prime donc sur un pays stocké valant
  // "FR", car ce dernier peut être un défaut silencieux erroné posé côté
  // widget de sélection du point relais (voir sendcloudService.ts
  // mapServicePoint, qui a longtemps défaulté `country` sur "FR" quand
  // Sendcloud ne renvoyait pas ce champ) plutôt qu'une vraie valeur — cas
  // réel : le point relais "PRESS SHOP REINE ASTRID" à 1090 Jette (Belgique)
  // était enregistré avec country="FR", empêchant toute détection auto de
  // basculer sur Mondial Relay malgré la correction précédente.
  if (postalGuess === 'BE' && (!s || s.toUpperCase() === 'FR')) {
    return 'BE';
  }
  if (s) {
    return (s.length === 2 ? s : (COUNTRY_CODES[s.toLowerCase()] || 'FR')).toUpperCase();
  }
  return postalGuess || 'FR';
};

// Sendcloud (Mondial Relay en particulier) rejette avec une erreur de
// validation par champ ("Ensure that city has at most 26 characters (it has
// 30)", cas réel Timothée Vrigneau) tout champ dépassant sa longueur
// maximale documentée — le widget de sélection du point relais concatène
// parfois un nom de boutique à la ville, ou une adresse dépasse la limite du
// transporteur. Limites Mondial Relay appliquées ci-dessous : name/
// company_name/address_line_1/address_line_2 = 30, city = 26 (PAS 30 : plus
// stricte que les autres champs), postal_code = 10. Tronquer systématiquement
// plutôt que de faire confiance à la donnée source, qu'on ne contrôle pas
// (widget tiers / saisie manuelle du revendeur).
const truncate = (value: unknown, maxLength: number): string =>
  String(value || '').trim().slice(0, maxLength);

// Sendcloud (surtout Mondial Relay) valide plus strictement quand la voie et
// le numéro de rue sont dissociés — "12 Rue de la Paix" -> house_number "12",
// address_line_1 "Rue de la Paix". Sans numéro détectable, house_number reste
// vide (Sendcloud l'accepte, une adresse sans numéro n'est pas invalide en soi).
// Numéro en FIN d'adresse aussi (format Mondial Relay : "RUE DU 8 MAI 1945 7"
// -> "RUE DU 8 MAI 1945" + "7") : sans numéro séparé, Sendcloud découpait
// lui-même à partir du premier chiffre ("8 MAI 1945 7", 12 caractères) et
// refusait l'étiquette (house_number limité à 8 caractères).
const splitAddress = (raw: string | null | undefined): { line1: string; houseNumber: string } => {
  const s = String(raw || '').trim();
  const leading = s.match(/^(\d+\s?(?:bis|ter|quater)?)\b[,\s]+(.+)$/i);
  if (leading) return { houseNumber: leading[1].trim().slice(0, 8), line1: leading[2].trim() };
  const trailing = s.match(/^(.*[A-Za-zÀ-ÿ].*?)[,\s]+(\d{1,5}\s?(?:bis|ter|quater|[A-Z])?)$/i);
  if (trailing) return { houseNumber: trailing[2].trim().slice(0, 8), line1: trailing[1].trim() };
  return { line1: s, houseNumber: '' };
};

// Copie identique de src/utils/phoneValidation.ts (front).
const isPlausiblePhone = (raw: string | null | undefined): boolean => {
  const digits = String(raw || '').replace(/[\s.\-()]/g, '');
  return /^\+?[0-9]{8,15}$/.test(digits);
};

// Extrait le message d'erreur le plus précis possible du corps de réponse
// Sendcloud (le détail du champ en cause est souvent dans error.errors, pas
// dans error.message qui reste générique) pour pouvoir diagnostiquer sans
// deviner — voir aussi le log console.error juste avant l'appel.
const describeSendcloudError = (data: Record<string, unknown>, status: number): string => {
  const err = (data?.error as Record<string, unknown>) || null;
  if (err?.message) {
    const fieldErrors = err.errors ? ` — ${JSON.stringify(err.errors)}` : '';
    return `${err.message}${fieldErrors}`;
  }
  if (data?.message) return typeof data.message === 'string' ? data.message : JSON.stringify(data.message);
  if (data && Object.keys(data).length > 0) return JSON.stringify(data);
  return `Erreur Sendcloud (${status})`;
};

type CarrierOverride = 'mondial_relay' | 'colissimo' | null;

// Décide Mondial Relay vs Colissimo pour les cas STATIQUES : point relais
// France ou point relais saisi manuellement (pas de code Sendcloud réel,
// donc aucune méthode interrogeable). Pour un point relais hors France AVEC
// code réel, voir plus bas fetchShippingMethods/selectShippingMethod — un carrier
// deviné à l'avance s'est révélé faux : le diagnostic réel du compte (voir
// fetchShippingMethods) a confirmé que Mondial Relay n'est PAS activé pour
// la Belgique sur ce compte, et que c'est Colissimo Point Retrait
// International qui couvre ces points relais. On ne force donc plus AUCUN
// transporteur à l'avance ici — network / carrierOverride tranchent
// uniquement les cas où les deux sont réellement plausibles (France).
const resolveCarrier = (network: string, carrierOverride: CarrierOverride): 'mondial_relay' | 'colissimo' => {
  if (carrierOverride) return carrierOverride;
  return network.toLowerCase().includes('mondial') ? 'mondial_relay' : 'colissimo';
};

const checkoutMethodName = (deliveryType: string, carrier: 'mondial_relay' | 'colissimo'): string => {
  const label = carrier === 'mondial_relay' ? 'Mondial Relay' : 'Colissimo';
  return `${label} - ${deliveryType === 'point_relais' ? 'Point Relais' : 'Domicile'}`;
};

// Même logique que shipWithFor de finalizeOrder.ts : seul un VRAI point
// Sendcloud (code non-vide) peut être routé via to_service_point/ship_with.
// Ces deux codes sont confirmés FR uniquement (le mondial_relay a d'ailleurs
// été testé et rejeté par Sendcloud sur un point belge) — ils ne sont donc
// utilisés QUE pour un point relais FRANÇAIS avec code réel. Pour un point
// relais hors France, voir resolveInternationalShippingMethod ci-dessous qui
// interroge directement le compte au lieu de deviner un contrat/code.
const shipWithFor = (carrier: 'mondial_relay' | 'colissimo', hasCode: boolean) => {
  if (!hasCode) return null;
  if (carrier === 'mondial_relay') {
    return { type: 'shipping_option_code', properties: { shipping_option_code: 'mondial_relay:service_point,dualapi/size=l,c2c', contract_id: 7443 } };
  }
  return { type: 'shipping_option_code', properties: { shipping_option_code: 'colissimo:post-office', contract_id: 1337 } };
};

interface SendcloudShippingMethod {
  id: number;
  name: string;
  carrier: string;
  min_weight: string;
  max_weight: string;
  service_point_input: string;
}

// Liste les méthodes v2 réellement actives sur CE compte pour ce pays et ce
// point relais précis (filtre officiel `service_point_id`, voir doc
// Sendcloud). Remplace toute hypothèse de contrat/carrier : le diagnostic
// réel sur le cas Jette (Belgique) a montré que Mondial Relay n'a AUCUNE
// méthode active pour la Belgique sur ce compte, et que "Colissimo Point
// Retrait International" (ids réels 8742 pour 0.5-1kg, 8743 pour 1-2kg) est
// la méthode qui couvre ces points relais.
const fetchShippingMethods = async (
  publicKey: string,
  secretKey: string,
  toCountry: string,
  servicePointId: string | null,
): Promise<SendcloudShippingMethod[]> => {
  const url = `https://panel.sendcloud.sc/api/v2/shipping_methods?to_country=${encodeURIComponent(toCountry)}` +
    (servicePointId ? `&service_point_id=${encodeURIComponent(servicePointId)}` : '');
  const res = await fetch(url, { headers: { Authorization: 'Basic ' + btoa(`${publicKey}:${secretKey}`) } });
  const data = await res.json().catch(() => null) as { shipping_methods?: SendcloudShippingMethod[] } | null;
  return Array.isArray(data?.shipping_methods) ? data!.shipping_methods! : [];
};

// Choisit, parmi les méthodes réellement actives pour ce point relais, celle
// dont la tranche de poids couvre le colis (ex. 8742 pour 0.5-1kg, 8743 pour
// 1-2kg) — la sélection se fait uniquement sur les données retournées par
// Sendcloud pour CE compte, jamais sur un id ou un carrier deviné à l'avance.
// home = true : livraison à domicile, seules les méthodes SANS point relais.
const selectShippingMethod = (methods: SendcloudShippingMethod[], weightKg: number, home = false): SendcloudShippingMethod | null => {
  const eligible = methods.filter((m) =>
    home ? !m.service_point_input || m.service_point_input === 'none' : m.service_point_input && m.service_point_input !== 'none'
  );
  // Méthodes « QR code » (dépôt sans étiquette) : Sendcloud ne renvoie qu'un
  // QR code au lieu d'un bordereau imprimable — à n'utiliser qu'en dernier recours.
  const isQr = (m: SendcloudShippingMethod) => /\bqr\b|qr[ -]?code|label[ -]?less|paperless|sans [ée]tiquette/i.test(m.name);
  const fits = (m: SendcloudShippingMethod) => weightKg >= Number(m.min_weight) && weightKg <= Number(m.max_weight);
  const withLabel = eligible.filter((m) => !isQr(m));
  return withLabel.find(fits) || eligible.filter(isQr).find(fits) || withLabel[0] || eligible[0] || null;
};

// L'API v3 (utilisée pour la création du colis) n'accepte pas un id de
// méthode v2 directement — Sendcloud le confirme dans sa doc de migration
// v2→v3 : v3 attend un `shipping_option_code`. L'endpoint de compatibilité
// officiel `/api/v3/compat/shipping-options` fait cette traduction id→code
// sans qu'on ait besoin de deviner le code nous-mêmes.
const resolveShippingOptionCode = async (
  publicKey: string,
  secretKey: string,
  methodId: number,
): Promise<string | null> => {
  const res = await fetch('https://panel.sendcloud.sc/api/v3/compat/shipping-options', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + btoa(`${publicKey}:${secretKey}`) },
    body: JSON.stringify({ shipping_method_ids: [methodId] }),
  });
  const data = await res.json().catch(() => null) as { data?: Record<string, string | null> } | null;
  const code = data?.data?.[String(methodId)];
  return typeof code === 'string' ? code : null;
};

interface ItemRow {
  id: string;
  line_total: number;
  insured: boolean;
  insurance_cost: number;
  fulfillment_status: string;
  shipment_id: string | null;
  product_snapshot: { weight?: number; name?: string; category_id?: string | null } | null;
}

// Poids estimé (kg) d'un article sans poids renseigné, selon sa catégorie —
// aucun produit n'a de poids saisi en pratique : sans estimation, chaque
// colis partait à 1 kg quel que soit son contenu. Clé = nom de catégorie
// en minuscules. Emballage (carton + calage) ajouté une fois par colis.
const CATEGORY_WEIGHT_KG: Record<string, number> = {
  sacs: 0.5,
  portefeuille: 0.15,
  pochettes: 0.2,
  accessoires: 0.15,
};
const DEFAULT_ITEM_WEIGHT_KG = 0.3;
const PACKAGING_WEIGHT_KG = 0.15;

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const sendcloudPublicKey = Deno.env.get('SENDCLOUD_PUBLIC_KEY');
    const sendcloudSecretKey = Deno.env.get('SENDCLOUD_SECRET_KEY');

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Non authentifié' }, 401);

    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userError } = await callerClient.auth.getUser();
    if (userError || !user) return json({ error: 'Non authentifié' }, 401);

    const { data: callerProfile } = await callerClient
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (!(await hasAdminAccess(callerClient, user.id))) {
      return json({ error: 'Action réservée aux administrateurs' }, 403);
    }

    if (!sendcloudPublicKey || !sendcloudSecretKey) {
      return json({ error: 'Clés Sendcloud manquantes côté serveur' }, 500);
    }

    const { shipment_id, parcels, phone_override, carrier_override } = await req.json();
    if (!shipment_id || !Array.isArray(parcels) || parcels.length === 0) {
      return json({ error: 'shipment_id et parcels (au moins 1 colis) sont requis' }, 400);
    }
    const carrierOverride: CarrierOverride =
      carrier_override === 'mondial_relay' || carrier_override === 'colissimo' ? carrier_override : null;
    for (const p of parcels) {
      if (!Array.isArray(p.item_ids) || p.item_ids.length === 0) {
        return json({ error: 'Chaque colis doit contenir au moins un article' }, 400);
      }
    }
    const allItemIds = parcels.flatMap((p: { item_ids: string[] }) => p.item_ids);
    if (new Set(allItemIds).size !== allItemIds.length) {
      return json({ error: 'Un même article ne peut pas être présent dans deux colis' }, 400);
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    const { data: shipment, error: shipmentError } = await adminClient
      .from('shipments')
      .select('id, reseller_id, requested_by_profile_id, delivery_type, parcel_point, delivery_instructions, status')
      .eq('id', shipment_id)
      .maybeSingle();
    if (shipmentError || !shipment) {
      return json({ error: 'Shipment introuvable' }, 404);
    }

    const { data: pendingItems, error: itemsError } = await adminClient
      .from('order_items')
      .select('id, line_total, insured, insurance_cost, fulfillment_status, shipment_id, product_snapshot')
      .in('id', allItemIds);
    if (itemsError) {
      return json({ error: itemsError.message }, 500);
    }
    const itemsById = new Map<string, ItemRow>((pendingItems || []).map((it: ItemRow) => [it.id, it]));
    // Noms de catégorie (minuscules) pour l'estimation du poids des colis.
    const { data: categories } = await adminClient.from('categories').select('id, name');
    const categoryNameById = new Map<string, string>(
      (categories || []).map((c: { id: string; name: string }) => [c.id, (c.name || '').trim().toLowerCase()])
    );
    const ineligible = allItemIds.filter((id: string) => {
      const it = itemsById.get(id);
      return !it || it.shipment_id !== shipment_id || it.fulfillment_status !== 'delivery_requested';
    });
    if (ineligible.length > 0) {
      return json({ error: `Articles non éligibles (déjà expédiés ou hors de ce shipment) : ${ineligible.join(', ')}` }, 400);
    }

    // Adresse de destination, résolue une fois — partagée par tous les colis
    // de cet appel (ils appartiennent au même shipment/demande). Pour un VRAI
    // point relais (code Sendcloud connu), le routage physique passe par
    // to_service_point/ship_with plus bas ; to_address garde l'identité du
    // revendeur (nom, coordonnées) — MAIS pas son pays/code postal, qui
    // doivent être ceux du point relais (voir plus bas, cas réel Jette/
    // Belgique où profil et point relais étaient dans deux pays différents,
    // ce que Sendcloud rejette). Un point relais saisi manuellement (pas de
    // code réel) utilise l'adresse du point relais en intégralité, seule
    // information disponible pour acheminer le colis.
    const pp = (shipment.parcel_point || {}) as Record<string, unknown>;
    const network = shipment.delivery_type === 'point_relais' ? String(pp.network || '') : '';
    const hasRealCode = shipment.delivery_type === 'point_relais' && Boolean(pp.code);
    // Pays RÉEL du point relais — jamais celui de to_address (qui, pour un
    // point avec code Sendcloud connu, reste l'identité/adresse du revendeur,
    // voir plus bas) : le choix du transporteur doit se baser sur où le colis
    // part PHYSIQUEMENT, pas sur l'adresse de facturation du destinataire.
    const relayCountry = shipment.delivery_type === 'point_relais'
      ? toCountryCode(String(pp.country || ''), String(pp.zipCode || ''))
      : 'FR';
    // Point relais hors France AVEC code Sendcloud réel : plus aucun carrier
    // statique deviné à l'avance (voir resolveCarrier ci-dessus) — la méthode
    // d'expédition est résolue dynamiquement par colis (elle dépend du poids,
    // voir dans la boucle plus bas) à partir de ce que CE compte a réellement
    // d'actif pour ce pays + ce point relais précis.
    const isInternationalRelay = hasRealCode && relayCountry !== 'FR';
    const carrier = isInternationalRelay ? null : resolveCarrier(network, carrierOverride);
    console.log('[Sendcloud] Résolution transporteur', {
      shipment_id, delivery_type: shipment.delivery_type, network, relayCountry, carrierOverride, hasRealCode, isInternationalRelay, carrier,
      parcel_point_country_raw: pp.country, parcel_point_zip: pp.zipCode,
    });
    const internationalMethods = isInternationalRelay
      ? await fetchShippingMethods(sendcloudPublicKey, sendcloudSecretKey, relayCountry, String(pp.code))
      : [];
    if (isInternationalRelay) {
      console.log('[Sendcloud] Méthodes actives pour ce pays/point relais', internationalMethods);
    }
    // Transporteur voulu pour un point relais à l'étranger : celui que l'admin
    // force (boutons Mondial Relay / Colissimo), sinon le réseau du point choisi
    // par le membre. Jamais un autre transporteur en silence (cas réel :
    // Belgique, point Mondial Relay expédié en Colissimo puis refusé au relais).
    const wantedInternationalCarrier = isInternationalRelay ? resolveCarrier(network, carrierOverride) : null;
    const wantedLabel = wantedInternationalCarrier === 'mondial_relay' ? 'Mondial Relay' : 'Colissimo';
    const matchingInternationalMethods = internationalMethods.filter((m) =>
      wantedInternationalCarrier === 'mondial_relay' ? m.carrier.toLowerCase().includes('mondial') : !m.carrier.toLowerCase().includes('mondial')
    );

    const { data: profile } = await adminClient
      .from('profiles')
      .select('email, phone, first_name, last_name, address, city, postal_code, country')
      .eq('id', shipment.requested_by_profile_id)
      .maybeSingle();
    const email = profile?.email || '';
    // Saisie de secours admin : si le profil n'a pas de téléphone valide,
    // l'admin peut en fournir un depuis la modale de génération plutôt que
    // d'échouer — enregistré sur le profil du demandeur pour ne plus jamais
    // avoir à le ressaisir aux prochaines générations.
    const phone = isPlausiblePhone(profile?.phone) ? profile!.phone! : (isPlausiblePhone(phone_override) ? String(phone_override).trim() : '');
    const contactName = `${profile?.first_name || ''} ${profile?.last_name || ''}`.trim() || 'Revendeur';

    if (!email) {
      return json({
        error: `Impossible de générer l'étiquette : email manquant sur le profil du demandeur — requis par Sendcloud. Complétez-le puis réessayez.`,
      }, 400);
    }
    if (!phone) {
      return json({
        error: `Numéro de téléphone manquant ou invalide sur le profil du demandeur — requis par Sendcloud (Mondial Relay en particulier). Saisissez un numéro valide pour générer le bordereau.`,
      }, 400);
    }
    if (isPlausiblePhone(phone_override) && phone_override.trim() !== (profile?.phone || '')) {
      await adminClient.from('profiles').update({ phone: String(phone_override).trim() }).eq('id', shipment.requested_by_profile_id);
    }

    let toAddress: Record<string, unknown>;
    if (shipment.delivery_type === 'point_relais' && !hasRealCode) {
      const { line1, houseNumber } = splitAddress(String(pp.address || pp.name || ''));
      const zipCode = String(pp.zipCode || '');
      toAddress = {
        name: truncate(contactName, 30),
        address_line_1: truncate(pp.name || line1 || '', 30),
        ...(pp.address && pp.name ? { address_line_2: truncate(pp.address, 30) } : {}),
        ...(houseNumber ? { house_number: houseNumber } : {}),
        city: truncate(pp.city, 26),
        postal_code: truncate(zipCode, 10),
        country_code: toCountryCode(String(pp.country || ''), zipCode),
        phone_number: phone,
        email,
      };
    } else if (shipment.delivery_type === 'point_relais') {
      // Point relais avec code Sendcloud réel : l'adresse postale est celle
      // du POINT RELAIS (cohérente avec son code postal/pays, voir cas Jette
      // ci-dessous), jamais celle du profil — un revendeur qui livre en point
      // relais n'a souvent aucune adresse sur son profil, ce qui envoyait un
      // address_line_1 vide ("address_1 cannot be blank"). L'identité (nom,
      // téléphone, email) reste celle du revendeur.
      const { line1, houseNumber } = splitAddress(String(pp.address || profile?.address || pp.name || ''));
      toAddress = {
        name: truncate(contactName, 30),
        address_line_1: truncate(line1, 30),
        ...(houseNumber ? { house_number: houseNumber } : {}),
        city: truncate(pp.city || profile?.city, 26),
        postal_code: truncate(pp.zipCode, 10),
        country_code: relayCountry,
        phone_number: phone,
        email,
      };
    } else {
      const { line1, houseNumber } = splitAddress(profile?.address);
      // Livraison à domicile : l'adresse du profil est la seule vraie
      // destination. (Pour un point relais, pays/code postal sont ceux du
      // point relais — cas réel Jette/Belgique : Sendcloud rejetait un
      // to_address français face à un to_service_point belge avec "No
      // shipping option could be found for the given country or postal code
      // combination". Voir la branche point_relais ci-dessus.)
      toAddress = {
        name: truncate(contactName, 30),
        address_line_1: truncate(line1, 30),
        ...(houseNumber ? { house_number: houseNumber } : {}),
        city: truncate(profile?.city, 26),
        postal_code: truncate(profile?.postal_code, 10),
        country_code: toCountryCode(profile?.country, profile?.postal_code),
        phone_number: phone,
        email,
      };
    }

    // Garde-fou AVANT tout appel Sendcloud : une adresse incomplète échoue
    // ici avec un message clair, au lieu de créer un colis en échec
    // ("address_1 cannot be blank") qui décale la numérotation des colis.
    const missingFields = [
      !toAddress.address_line_1 && 'adresse',
      !toAddress.city && 'ville',
      !toAddress.postal_code && 'code postal',
    ].filter(Boolean);
    if (missingFields.length > 0) {
      const where = shipment.delivery_type === 'point_relais' ? 'du point relais choisi' : 'du profil du demandeur';
      return json({
        error: `Adresse de livraison incomplète (${missingFields.join(', ')} manquant) — vérifiez l'adresse ${where} puis réessayez.`,
      }, 400);
    }

    // Domicile hors France (cas réel : Eupen, Belgique) : sans ship_with,
    // Sendcloud ne trouvait aucune option (« No shipping option could be
    // found… »). Comme pour le point relais international, la méthode est
    // prise parmi celles réellement actives sur ce compte pour ce pays
    // (méthodes domicile uniquement), par tranche de poids dans la boucle.
    const homeCountry = shipment.delivery_type !== 'point_relais' ? String(toAddress.country_code || 'FR') : 'FR';
    const isInternationalHome = shipment.delivery_type !== 'point_relais' && homeCountry !== 'FR';
    const homeMethodsAll = isInternationalHome
      ? await fetchShippingMethods(sendcloudPublicKey, sendcloudSecretKey, homeCountry, null)
      : [];
    const homeMethods = carrierOverride
      ? homeMethodsAll.filter((m) => (carrierOverride === 'mondial_relay') === m.carrier.toLowerCase().includes('mondial'))
      : homeMethodsAll;
    if (isInternationalHome) console.log('[Sendcloud] Méthodes domicile actives', homeCountry, homeMethodsAll);

    // Les colis en échec d'un essai précédent sont remplacés par cette
    // nouvelle tentative : on les supprime pour que la numérotation reparte
    // des colis réellement créés (sinon un seul colis affichait "Colis 2"
    // après un premier essai raté). Seuls les colis 'failed' sont touchés —
    // aucun article n'y est rattaché (parcel_id n'est posé qu'en cas de succès).
    await adminClient.from('shipment_parcels').delete().eq('shipment_id', shipment_id).eq('status', 'failed');

    // Pour un point relais international, deliveryIndicator/shipWith sont
    // résolus PAR COLIS dans la boucle (la méthode dépend du poids) — ces
    // valeurs par défaut ne servent qu'aux autres cas (FR domestique,
    // domicile, point relais manuel).
    const deliveryIndicator = isInternationalRelay ? '' : checkoutMethodName(shipment.delivery_type, carrier!);
    const shipWith = shipment.delivery_type === 'point_relais' && !isInternationalRelay ? shipWithFor(carrier!, hasRealCode) : null;

    // Boucle SÉQUENTIELLE (pas Promise.all) : chaque colis est commité
    // indépendamment dès son propre succès, sans attendre les autres — un
    // échec sur le colis 2 ne doit jamais remettre en cause le colis 1.
    const results: Array<Record<string, unknown>> = [];

    for (let i = 0; i < parcels.length; i++) {
      const parcel = parcels[i] as { item_ids: string[]; weight_kg?: number };
      const items = parcel.item_ids.map((id: string) => itemsById.get(id)!);

      // Poids réel du produit (grammes) s'il est renseigné, sinon estimation
      // par catégorie ; + emballage. Plancher 0.5 kg (un poids trop faible
      // peut être rejeté comme irréaliste, Mondial Relay en particulier).
      const itemsKg = items.reduce((sum, it) => {
        const grams = Number(it.product_snapshot?.weight || 0);
        if (grams > 0) return sum + grams / 1000;
        const category = categoryNameById.get(it.product_snapshot?.category_id || '') || '';
        return sum + (CATEGORY_WEIGHT_KG[category] ?? DEFAULT_ITEM_WEIGHT_KG);
      }, 0);
      const weightKg = parcel.weight_kg ?? Math.max(0.5, Math.round((itemsKg + PACKAGING_WEIGHT_KG) * 1000) / 1000);
      const totalValue = items.reduce((sum, it) => sum + Number(it.line_total) + (it.insured ? Number(it.insurance_cost) : 0), 0);
      // Assurance de chaque envoi : prix de vente des articles du colis (sans
      // la prime d'assurance), règle partagée (_shared/sendcloudInsurance.ts).
      const insurance = computeSendcloudInsurance(items.reduce((sum, it) => sum + Number(it.line_total || 0), 0));

      // Toujours recalculé juste avant l'insert : jamais fourni par le
      // client, pour qu'une relance après échec partiel ne puisse jamais
      // entrer en conflit avec un colis déjà expédié (contrainte unique
      // shipment_id+parcel_index).
      const { data: maxRow } = await adminClient
        .from('shipment_parcels')
        .select('parcel_index')
        .eq('shipment_id', shipment_id)
        .order('parcel_index', { ascending: false })
        .limit(1)
        .maybeSingle();
      const parcelIndex = (maxRow?.parcel_index || 0) + 1;

      // Résolution par colis pour un point relais international : le poids
      // détermine quelle méthode réellement active sur ce compte s'applique
      // (ex. Colissimo Point Retrait International 0.5-1kg vs 1-2kg pour la
      // Belgique) — jamais un carrier/contrat deviné à l'avance.
      let parcelCarrier: 'mondial_relay' | 'colissimo' | null = carrier;
      let parcelShipWith = shipWith;
      let parcelDeliveryIndicator = deliveryIndicator;
      if (isInternationalRelay) {
        const method = selectShippingMethod(matchingInternationalMethods, weightKg);
        if (!method) {
          const others = [...new Set(internationalMethods.map((m) => m.carrier))].join(', ');
          const errorMessage = `${wantedLabel} n'a aucune méthode active pour ce point relais (${relayCountry}, ${weightKg.toFixed(2)} kg) sur ce compte Sendcloud${others ? ` (seulement : ${others})` : ''}. Activez ${wantedLabel} pour ce pays dans Sendcloud (Settings → Carriers / Shipping methods), ou faites choisir au membre un point relais du bon réseau. Aucun bordereau n'a été créé avec un autre transporteur.`;
          await adminClient.from('shipment_parcels').insert({
            shipment_id, parcel_index: parcelIndex, status: 'failed', weight_kg: weightKg, error_message: errorMessage,
          });
          results.push({ parcel_index: parcelIndex, item_ids: parcel.item_ids, status: 'failed', carrier: null, error: errorMessage });
          continue;
        }
        const optionCode = await resolveShippingOptionCode(sendcloudPublicKey, sendcloudSecretKey, method.id);
        if (!optionCode) {
          const errorMessage = `Méthode "${method.name}" (id ${method.id}) trouvée mais impossible à traduire en code d'expédition v3 via l'endpoint de compatibilité Sendcloud.`;
          await adminClient.from('shipment_parcels').insert({
            shipment_id, parcel_index: parcelIndex, status: 'failed', weight_kg: weightKg, error_message: errorMessage,
          });
          results.push({ parcel_index: parcelIndex, item_ids: parcel.item_ids, status: 'failed', carrier: null, error: errorMessage });
          continue;
        }
        parcelCarrier = method.carrier.toLowerCase().includes('mondial') ? 'mondial_relay' : 'colissimo';
        parcelShipWith = { type: 'shipping_option_code', properties: { shipping_option_code: optionCode } };
        parcelDeliveryIndicator = `${method.name} - Point Relais International`;
        console.log('[Sendcloud] Méthode internationale résolue pour ce colis', { shipment_id, parcel_index: parcelIndex, weightKg, method, optionCode });
      } else if (isInternationalHome) {
        const method = selectShippingMethod(homeMethods, weightKg, true);
        const optionCode = method ? await resolveShippingOptionCode(sendcloudPublicKey, sendcloudSecretKey, method.id) : null;
        if (!method || !optionCode) {
          const available = homeMethodsAll.filter((m) => !m.service_point_input || m.service_point_input === 'none').map((m) => `${m.name} (${m.min_weight}-${m.max_weight} kg)`).join(', ');
          const errorMessage = !method
            ? `Aucune méthode de livraison à domicile active pour ${homeCountry} (${weightKg.toFixed(2)} kg${carrierOverride ? `, ${carrierOverride === 'mondial_relay' ? 'Mondial Relay' : 'Colissimo'} imposé` : ''}) sur ce compte Sendcloud${available ? ` (disponibles : ${available})` : ''}. Activez une méthode domicile pour ce pays dans Sendcloud (Settings → Carriers), ou repassez le transporteur sur « Automatique ».`
            : `Méthode "${method.name}" (id ${method.id}) trouvée mais impossible à traduire en code d'expédition v3 via l'endpoint de compatibilité Sendcloud.`;
          await adminClient.from('shipment_parcels').insert({
            shipment_id, parcel_index: parcelIndex, status: 'failed', weight_kg: weightKg, error_message: errorMessage,
          });
          results.push({ parcel_index: parcelIndex, item_ids: parcel.item_ids, status: 'failed', carrier: null, error: errorMessage });
          continue;
        }
        parcelCarrier = method.carrier.toLowerCase().includes('mondial') ? 'mondial_relay' : 'colissimo';
        parcelShipWith = { type: 'shipping_option_code', properties: { shipping_option_code: optionCode } };
        parcelDeliveryIndicator = `${method.name} - Domicile International`;
        console.log('[Sendcloud] Méthode domicile internationale résolue', { shipment_id, parcel_index: parcelIndex, weightKg, method, optionCode });
      }

      // apply_shipping_rules: false — cas réel qui cassait Jette (Belgique)
      // malgré un carrier/contrat déjà correct (Mondial Relay) : Sendcloud
      // applique côté panel une règle d'expédition dashboard ("Assurance
      // pour les commandes de haute valeur", id 325800, visible dans
      // applied_shipping_rules de la réponse d'erreur) qui force une option
      // d'assurance non supportée par ce transporteur/cette destination,
      // provoquant "No shipping option could be found...". Les règles du
      // dashboard restent donc désactivées : l'assurance est envoyée
      // explicitement par ce code, colis par colis, via
      // parcels[].additional_insured_price (API v3, assurance XCover de 2 € à
      // 5000 €) — elle ne dépend jamais d'une règle opaque. Si l'assurance
      // est refusée pour une destination, l'erreur Sendcloud s'affiche et
      // aucune étiquette n'est créée sans assurance.
      const payload: Record<string, unknown> = {
        apply_shipping_rules: false,
        apply_shipping_defaults: true,
        delivery_indicator: parcelDeliveryIndicator,
        shipping_method_checkout_name: parcelDeliveryIndicator,
        order_number: `B2B-SHIP-${shipment_id.slice(0, 8)}-${parcelIndex}`,
        total_order_price: { currency: 'EUR', value: totalValue.toFixed(2) },
        from_address: SENDER_ADDRESS,
        to_address: toAddress,
        parcels: [{
          weight: { value: weightKg.toFixed(3), unit: 'kg' },
          ...insuredParcelFields(insurance),
        }],
      };
      if (parcelShipWith) payload.ship_with = parcelShipWith;
      if (hasRealCode) {
        payload.to_service_point = { id: String(pp.code) };
      }

      // Log intégral avant l'appel Sendcloud — permet de voir exactement ce
      // qui a été transmis en cas de nouvel échec, sans devoir reproduire
      // l'appel manuellement pour inspecter le payload.
      console.log('[Sendcloud] Payload envoyé', JSON.stringify(payload));

      try {
        const res = await fetch('https://panel.sendcloud.sc/api/v3/shipments/announce-with-shipping-rules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + btoa(`${sendcloudPublicKey}:${sendcloudSecretKey}`) },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const errorMessage = describeSendcloudError(data, res.status);
          console.error('[Sendcloud] Échec création colis', { status: res.status, payload, response: data });
          await adminClient.from('shipment_parcels').insert({
            shipment_id, parcel_index: parcelIndex, status: 'failed', weight_kg: weightKg, error_message: errorMessage,
          });
          results.push({ parcel_index: parcelIndex, item_ids: parcel.item_ids, status: 'failed', carrier: parcelCarrier, error: errorMessage });
          continue;
        }

        const sendcloudShipment = data.data || {};
        const p = (sendcloudShipment.parcels || [])[0] || {};
        const labelDoc = (p.documents || []).find((d: { type: string }) => d.type === 'label');
        const sendcloudParcelId = p.id != null ? String(p.id) : (sendcloudShipment.id != null ? String(sendcloudShipment.id) : '');
        const trackingNumber = p.tracking_number || null;
        const trackingUrl = p.tracking_url || sendcloudShipment.tracking_url || null;
        const labelUrl = labelDoc?.link || null;

        // 'label_created', pas 'shipped' : le bordereau est imprimé mais rien
        // ne garantit que le colis a déjà été remis au transporteur — voir
        // 0086_shipment_tracking_lifecycle.sql. Le passage à 'shipped' (vraie
        // prise en charge) puis 'delivered' arrive plus tard, via
        // sendcloud-webhook ou sendcloud-sync-tracking.
        const { data: newParcel, error: insertError } = await adminClient
          .from('shipment_parcels')
          .insert({
            shipment_id, parcel_index: parcelIndex, status: 'label_created',
            sendcloud_parcel_id: sendcloudParcelId, tracking_number: trackingNumber, tracking_url: trackingUrl, label_url: labelUrl,
            weight_kg: weightKg, label_created_at: new Date().toISOString(),
          })
          .select('id')
          .single();
        if (insertError || !newParcel) {
          results.push({ parcel_index: parcelIndex, item_ids: parcel.item_ids, status: 'failed', carrier: parcelCarrier, error: `Colis créé chez Sendcloud mais échec d'enregistrement : ${insertError?.message}` });
          continue;
        }

        await adminClient
          .from('order_items')
          .update({ fulfillment_status: 'label_created', parcel_id: newParcel.id, label_created_at: new Date().toISOString() })
          .in('id', parcel.item_ids);

        results.push({ parcel_index: parcelIndex, item_ids: parcel.item_ids, status: 'label_created', carrier: parcelCarrier, tracking_number: trackingNumber, tracking_url: trackingUrl, label_url: labelUrl, insured_value: insurance.insuredValue, warning: insurance.warning });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : 'Erreur réseau Sendcloud inconnue';
        await adminClient.from('shipment_parcels').insert({
          shipment_id, parcel_index: parcelIndex, status: 'failed', weight_kg: weightKg, error_message: errorMessage,
        });
        results.push({ parcel_index: parcelIndex, item_ids: parcel.item_ids, status: 'failed', carrier: parcelCarrier, error: errorMessage });
      }
    }

    // Agrégat partagé avec apply_sendcloud_parcel_status / admin_revert_item_
    // to_received / admin_unassign_items_from_parcel — voir
    // recompute_shipment_status (0086_shipment_tracking_lifecycle.sql) :
    // 'preparing' dès qu'au moins un colis a une étiquette, peu importe s'il
    // en reste d'autres encore à préparer.
    let newStatus: string | null = null;
    const anySucceeded = results.some((r) => r.status === 'label_created');
    if (anySucceeded) {
      const { data: recomputed } = await adminClient.rpc('recompute_shipment_status', { p_shipment_id: shipment_id });
      newStatus = recomputed as string | null;
    }

    return json({ success: true, shipment_status: newStatus || shipment.status, parcels: results });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Erreur inconnue' }, 500);
  }
});
