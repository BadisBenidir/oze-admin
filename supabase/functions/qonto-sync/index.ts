// Edge Function : qonto-sync
//
// Synchronise le solde et les transactions du compte Qonto d'OZË Paris dans
// bank_account_snapshot / bank_transactions (0114_qonto_bank_transactions.sql).
// La clé secrète Qonto ne quitte JAMAIS le serveur — même principe que
// STRIPE_SECRET_KEY dans wallet-topup/b2b-checkout : jamais lue depuis le
// corps de la requête, uniquement depuis les secrets Supabase.
//
// Deux modes d'appel, comme fetch-jpy-eur-rate : planifié via pg_cron
// (net.http_post, aucun JWT — la synchro elle-même n'expose aucune donnée
// sensible en retour, juste des compteurs) et manuel depuis le dashboard
// admin (bouton "Rafraîchir les données bancaires").
//
// ⚠️ Implémenté au meilleur de la documentation publique Qonto API v2 au
// moment de l'écriture (thirdparty.qonto.com) — sans accès à un compte
// Qonto réel pour tester en conditions live. Vérifier les noms de champs
// exacts de la réponse (`response.transactions[]`, `bank_account.balance`,
// pagination `meta.next_page`) lors du premier sync réel et ajuster si
// Qonto a fait évoluer son contrat depuis.
// Déploiement : `supabase functions deploy qonto-sync`

import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const QONTO_BASE_URL = 'https://thirdparty.qonto.com/v2';

interface QontoTransaction {
  transaction_id: string;
  status: string;
  side: 'debit' | 'credit';
  operation_type: string;
  amount: number;
  currency: string;
  label: string;
  emitted_at: string | null;
  settled_at: string | null;
  attachment_ids: string[];
  vat_amount?: number;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const secretKey = Deno.env.get('QONTO_SECRET_KEY');
    const orgSlug = Deno.env.get('QONTO_ORGANIZATION_SLUG');
    const targetIban = Deno.env.get('QONTO_IBAN');

    if (!secretKey || !orgSlug) {
      console.error('qonto-sync: QONTO_SECRET_KEY / QONTO_ORGANIZATION_SLUG manquants');
      return json({ error: 'QONTO_SECRET_KEY / QONTO_ORGANIZATION_SLUG manquants dans les secrets Supabase' }, 500);
    }

    const qontoHeaders = {
      Authorization: `${orgSlug}:${secretKey}`,
      'Content-Type': 'application/json',
    };

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    // 1. Solde live — /v2/organizations/{slug} renvoie tous les comptes
    // bancaires de l'organisation ; on cible celui dont l'IBAN correspond à
    // QONTO_IBAN si plusieurs comptes existent, sinon le premier.
    console.log(`qonto-sync: appel /organizations/${orgSlug}`);
    const orgRes = await fetch(`${QONTO_BASE_URL}/organizations/${orgSlug}`, { headers: qontoHeaders });
    if (!orgRes.ok) {
      const body = await orgRes.text();
      console.error(`qonto-sync: /organizations a échoué (${orgRes.status})`, body);
      throw new Error(`Qonto /organizations a échoué (${orgRes.status}) : ${body}`);
    }
    const orgData = await orgRes.json();
    const bankAccounts = orgData?.organization?.bank_accounts || [];
    const account = (targetIban && bankAccounts.find((a: { iban?: string }) => a.iban === targetIban)) || bankAccounts[0];

    if (!account) {
      console.error('qonto-sync: aucun compte bancaire trouvé', JSON.stringify(orgData));
      throw new Error('Aucun compte bancaire Qonto trouvé pour cette organisation');
    }
    console.log(`qonto-sync: compte trouvé (iban=${account.iban}), solde=${account.balance}`);

    await adminClient.from('bank_account_snapshot').upsert({
      id: 'main',
      balance: account.balance,
      currency: account.currency || 'EUR',
      iban: account.iban,
      fetched_at: new Date().toISOString(),
    });

    // 2. Transactions — paginé, plafonné pour ne jamais tourner
    // indéfiniment sur un très gros historique (voir consigne "cache" :
    // seules les nouvelles transactions doivent être re-synchronisées à
    // chaque appel une fois l'historique initial rapatrié).
    const MAX_PAGES = 20;
    let page = 1;
    let totalSynced = 0;
    const allTransactions: QontoTransaction[] = [];

    while (page <= MAX_PAGES) {
      const url = new URL(`${QONTO_BASE_URL}/transactions`);
      url.searchParams.set('iban', account.iban);
      url.searchParams.set('sort_by', 'settled_at:desc');
      url.searchParams.set('per_page', '100');
      url.searchParams.set('current_page', String(page));
      // Par défaut Qonto ne renvoie que les opérations débitées : un paiement
      // carte reste « pending » 1 à 3 jours, il manquait donc aux charges.
      // Refusés / annulés : récupérés pour mettre à jour leur statut (jamais
      // importés en charges, voir 0291).
      for (const st of ['pending', 'completed', 'declined', 'reversed']) url.searchParams.append('status[]', st);

      const txRes = await fetch(url.toString(), { headers: qontoHeaders });
      if (!txRes.ok) {
        const body = await txRes.text();
        console.error(`qonto-sync: /transactions a échoué (${txRes.status})`, body);
        throw new Error(`Qonto /transactions a échoué (${txRes.status}) : ${body}`);
      }
      const txData = await txRes.json();
      const transactions: QontoTransaction[] = txData?.transactions || [];
      allTransactions.push(...transactions);

      const hasNextPage = Boolean(txData?.meta?.next_page);
      if (!hasNextPage || transactions.length === 0) break;
      page += 1;
    }

    for (const tx of allTransactions) {
      const { error: upsertError } = await adminClient.from('bank_transactions').upsert(
        {
          qonto_transaction_id: tx.transaction_id,
          qonto_status: tx.status,
          side: tx.side,
          operation_type: tx.operation_type,
          amount: tx.amount,
          currency: tx.currency || 'EUR',
          label: tx.label,
          emitted_at: tx.emitted_at,
          settled_at: tx.settled_at,
          attachment_ids: tx.attachment_ids || [],
          raw: tx,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'qonto_transaction_id', ignoreDuplicates: false }
      );
      if (!upsertError) totalSynced += 1;
    }

    // 3. Rapprochement automatique — uniquement sur les transactions encore
    // non rapprochées, jamais sur celles déjà traitées manuellement (ne pas
    // écraser un rapprochement/ignore fait par un admin).
    const { data: unmatched } = await adminClient
      .from('bank_transactions')
      .select('id, label, side, amount, settled_at')
      .eq('reconciliation_status', 'unmatched')
      .is('matched_type', null);

    let totalMatched = 0;
    for (const row of unmatched || []) {
      const labelUpper = (row.label || '').toUpperCase();

      // Règle 1 : libellé Stripe -> reversement groupé des ventes B2C/B2B,
      // jamais rattachable à UNE commande précise (versement en lot) —
      // simple étiquette informative plutôt qu'un vrai rapprochement.
      if (labelUpper.includes('STRIPE')) {
        await adminClient
          .from('bank_transactions')
          .update({ matched_type: 'stripe_payout', note: 'Reversement Stripe (ventes groupées)' })
          .eq('id', row.id);
        totalMatched += 1;
        continue;
      }

      // Règle 2 : virement entrant dont le montant correspond exactement à
      // une avance de sourcing sur mesure encore non rapprochée, payée par
      // virement, dans les 7 jours autour du règlement bancaire.
      if (row.side === 'credit' && row.settled_at) {
        const settledDate = new Date(row.settled_at);
        const windowStart = new Date(settledDate);
        windowStart.setDate(windowStart.getDate() - 7);
        const windowEnd = new Date(settledDate);
        windowEnd.setDate(windowEnd.getDate() + 7);

        const { data: missionMatch } = await adminClient
          .from('b2b_sourcing_missions')
          .select('id, advance_amount, payment_method, paid_at')
          .eq('advance_amount', row.amount)
          .ilike('payment_method', '%virement%')
          .gte('paid_at', windowStart.toISOString())
          .lte('paid_at', windowEnd.toISOString())
          .limit(1)
          .maybeSingle();

        if (missionMatch) {
          // Une mission ne doit être suggérée que si aucune autre
          // transaction ne la référence déjà (évite un doublon si deux
          // avances ont exactement le même montant).
          // limit(1) et non maybeSingle : une mission payée en plusieurs
          // factures (0220/0325) a plusieurs virements rattachés.
          const { data: alreadyLinked } = await adminClient
            .from('bank_transactions')
            .select('id')
            .eq('matched_sourcing_mission_id', missionMatch.id)
            .limit(1);

          if (!alreadyLinked?.length) {
            await adminClient
              .from('bank_transactions')
              .update({
                matched_type: 'sourcing_mission',
                matched_sourcing_mission_id: missionMatch.id,
                reconciliation_status: 'matched',
                note: 'Avance de sourcing sur mesure (montant + date correspondants) — à confirmer',
              })
              .eq('id', row.id);
            totalMatched += 1;
          }
        }
      }
    }

    // 3 ter. Rechargements du portefeuille par virement (0292) : un virement
    // entrant dont le libellé contient la référence d'un membre (OZE-R-0042)
    // est crédité (montant + bonus), une seule fois par transaction. Sans
    // référence connue : rien, à attribuer dans l'admin. Coordonnées
    // bancaires affichées aux membres tenues à jour depuis Qonto.
    let walletCredited: unknown = null;
    {
      await adminClient.from('wallet_settings').update({ iban: account.iban || null, bic: account.bic || null, updated_at: new Date().toISOString() }).eq('id', true);
      const { data: wm, error: wmError } = await adminClient.rpc('wallet_match_transfers');
      if (wmError) console.error('qonto-sync: rechargements par virement', wmError.message);
      else walletCredited = wm;
      // Ventes Instagram (0302).
      const { error: igError } = await adminClient.rpc('instagram_match_transfers');
      if (igError) console.error('qonto-sync: ventes Instagram', igError.message);
    }

    // 3 bis. Débits importés en charges (accounting_import_bank_expenses,
    // 0276 / 0291) : à chaque synchro (cron 6 h / 18 h, « Actualiser »), plus
    // seulement au clic « Importer Qonto ».
    let expensesImported: unknown = null;
    {
      const { data: imp, error: impError } = await adminClient.rpc('accounting_import_bank_expenses');
      if (impError) console.error('qonto-sync: import des charges', impError.message);
      else expensesImported = imp;
    }

    // 4. Factures d'avance de sourcing (0196) émises sur Qonto : relit leur
    // statut ; une facture passée « paid » côté Qonto (virement rapproché
    // dans Qonto) marque l'avance de la mission comme encaissée.
    const { data: openAdvances } = await adminClient
      .from('invoices')
      .select('id, qonto_invoice_id, sourcing_mission_id, transmission_status, total_amount, invoice_number, qonto_invoice_number')
      .eq('kind', 'advance')
      .not('qonto_invoice_id', 'is', null)
      .not('transmission_status', 'in', '(paid,cancelled,canceled)');

    let advancesPaid = 0;
    for (const inv of openAdvances || []) {
      const res = await fetch(`${QONTO_BASE_URL}/client_invoices/${inv.qonto_invoice_id}`, { headers: qontoHeaders });
      if (!res.ok) {
        console.error('qonto-sync: lecture facture', inv.qonto_invoice_id, res.status, await res.text());
        continue;
      }
      const qontoInvoice = (await res.json())?.client_invoice;
      const status: string | undefined = qontoInvoice?.status;
      if (!status || status === inv.transmission_status) continue;

      // Qonto écrit « canceled » ; la base n'accepte que « cancelled ».
      const stored = status === 'canceled' ? 'cancelled' : status;
      await adminClient.from('invoices').update({ transmission_status: stored }).eq('id', inv.id);
      if (status === 'paid' && inv.sourcing_mission_id) {
        // Avance en plusieurs fois (0220) : encaissé = somme des factures
        // d'avance payées ; l'avance n'est « encaissée » (paid_at) qu'une fois
        // le budget total de la mission payé.
        const [{ data: mission }, { data: paidInvoices }] = await Promise.all([
          adminClient
            .from('b2b_sourcing_missions')
            .select('paid_at, payment_method, advance_amount')
            .eq('id', inv.sourcing_mission_id)
            .maybeSingle(),
          adminClient
            .from('invoices')
            .select('total_amount')
            .eq('sourcing_mission_id', inv.sourcing_mission_id)
            .eq('kind', 'advance')
            .eq('transmission_status', 'paid'),
        ]);
        if (mission) {
          const paidAmount = Math.round((paidInvoices || []).reduce((sum, i) => sum + Number(i.total_amount || 0), 0) * 100) / 100;
          const fullyPaid = paidAmount >= Number(mission.advance_amount || 0) - 0.005;
          await adminClient
            .from('b2b_sourcing_missions')
            .update({
              paid_amount: paidAmount,
              ...(fullyPaid && !mission.paid_at
                ? {
                    paid_at: qontoInvoice?.paid_at || new Date().toISOString(),
                    payment_method: mission.payment_method || 'Virement (facture Qonto)',
                  }
                : {}),
            })
            .eq('id', inv.sourcing_mission_id);
        }
        // Rapprochement bancaire (0325) : le virement entrant du même montant,
        // reçu autour du paiement et encore non rapproché, est rattaché à la
        // mission — y compris pour une facture partielle ou de pièces, que la
        // règle 2 (montant = avance totale) ne pouvait pas reconnaître.
        try {
          const paidAt = new Date(qontoInvoice?.paid_at || Date.now());
          const { data: candidates } = await adminClient
            .from('bank_transactions')
            .select('id, settled_at')
            .eq('side', 'credit')
            .eq('amount', Number(inv.total_amount))
            .eq('reconciliation_status', 'unmatched')
            .is('matched_type', null)
            .gte('settled_at', new Date(paidAt.getTime() - 10 * 86400000).toISOString())
            .lte('settled_at', new Date(paidAt.getTime() + 3 * 86400000).toISOString());
          const best = (candidates || []).sort(
            (a, b) => Math.abs(new Date(a.settled_at).getTime() - paidAt.getTime()) - Math.abs(new Date(b.settled_at).getTime() - paidAt.getTime())
          )[0];
          if (best) {
            await adminClient
              .from('bank_transactions')
              .update({
                matched_type: 'sourcing_mission',
                matched_sourcing_mission_id: inv.sourcing_mission_id,
                reconciliation_status: 'matched',
                note: `Facture ${inv.qonto_invoice_number || inv.invoice_number} payée (rapprochée sur Qonto)`,
              })
              .eq('id', best.id);
          }
        } catch (e) {
          console.error('qonto-sync: rapprochement du virement de la facture', inv.invoice_number, e instanceof Error ? e.message : e);
        }
        advancesPaid += 1;
      }
    }

    // 5. Factures à rectifier (TVA, 0281 / 0282) régularisées directement
    // sur Qonto : avoir sur la facture d'origine émise sur Qonto, ou nouvelle
    // facture AVEC TVA du même montant TTC émise après l'originale (ou citant
    // son numéro). La rectificative passe alors en « Régularisée ailleurs »
    // avec la référence Qonto — jamais renumérotée dans l'admin.
    let rectificationsMatched = 0;
    try {
      rectificationsMatched = await detectQontoRegularizations(adminClient, qontoHeaders);
    } catch (e) {
      console.error('qonto-sync: détection des régularisations', e instanceof Error ? e.message : e);
    }

    return json({
      success: true,
      balance: account.balance,
      transactions_synced: totalSynced,
      auto_matched: totalMatched,
      advances_paid: advancesPaid,
      rectifications_regularized: rectificationsMatched,
      expenses_imported: expensesImported,
      wallet_transfers: walletCredited,
    });
  } catch (err) {
    console.error('qonto-sync: erreur non gérée', err instanceof Error ? err.stack || err.message : err);
    return json({ error: err instanceof Error ? err.message : 'Erreur inconnue' }, 500);
  }
});

// ---------------------------------------------------------------------------
// Régularisations TVA faites sur Qonto (voir étape 5).
// ---------------------------------------------------------------------------
type Money = { value?: string | number } | string | number | null | undefined;
const money = (m: Money): number => Number(typeof m === 'object' && m !== null ? m.value : m) || 0;
const frDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' }) : '');

const fetchAllQonto = async (path: string, key: string, headers: Record<string, string>) => {
  const out: Record<string, unknown>[] = [];
  for (let page = 1; page <= 20; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetch(`${QONTO_BASE_URL}${path}${sep}per_page=100&page=${page}`, { headers });
    if (!res.ok) {
      console.error(`qonto-sync: ${path} a échoué (${res.status})`, await res.text());
      break;
    }
    const body = await res.json();
    const rows = (body?.[key] || []) as Record<string, unknown>[];
    out.push(...rows);
    if (!body?.meta?.next_page || rows.length === 0) break;
  }
  return out;
};

// deno-lint-ignore no-explicit-any
async function detectQontoRegularizations(adminClient: any, headers: Record<string, string>): Promise<number> {
  const { data: drafts } = await adminClient
    .from('vat_invoice_rectifications')
    .select('id, invoice_id, original_number, original_issued_at, amount_ttc, invoice:invoices(qonto_invoice_id)')
    .eq('status', 'draft');
  if (!drafts?.length) return 0;

  const [qontoInvoices, creditNotes, { data: ours }] = await Promise.all([
    fetchAllQonto('/client_invoices', 'client_invoices', headers),
    fetchAllQonto('/credit_notes', 'credit_notes', headers),
    adminClient.from('invoices').select('qonto_invoice_id').not('qonto_invoice_id', 'is', null),
  ]);
  // Factures émises par l'admin : jamais prises pour une régularisation.
  const emittedByAdmin = new Set((ours || []).map((r: { qonto_invoice_id: string }) => r.qonto_invoice_id));
  const used = new Set<string>();
  let matched = 0;

  for (const d of drafts as { id: string; original_number: string; original_issued_at: string; amount_ttc: number; invoice: { qonto_invoice_id: string | null } | null }[]) {
    const ttc = Number(d.amount_ttc) || 0;
    const qontoId = d.invoice?.qonto_invoice_id || null;
    const parts: string[] = [];

    // a) Avoir Qonto sur la facture d'origine.
    const cn = qontoId ? creditNotes.find((c) => c.invoice_id === qontoId) : undefined;
    if (cn) parts.push(`Avoir Qonto ${cn.number || ''} du ${frDate((cn.issue_date || cn.created_at) as string)}`.trim());

    // b) Nouvelle facture avec TVA : cite le n° d'origine, ou même TTC émise après.
    const candidates = qontoInvoices.filter((q) =>
      !emittedByAdmin.has(q.id as string) && !used.has(q.id as string) && q.status !== 'canceled' && money(q.vat_amount as Money) > 0
    );
    const text = (q: Record<string, unknown>) => JSON.stringify([q.header, q.footer, q.terms_and_conditions, q.items]);
    const replacement =
      candidates.find((q) => text(q).includes(d.original_number)) ||
      candidates.find((q) =>
        Math.abs(money(q.total_amount as Money) - ttc) < 0.015 &&
        new Date((q.issue_date || q.created_at) as string).getTime() >= new Date(d.original_issued_at).setHours(0, 0, 0, 0)
      );
    if (replacement) {
      used.add(replacement.id as string);
      parts.push(`facture Qonto ${replacement.number || ''} du ${frDate((replacement.issue_date || replacement.created_at) as string)} (TVA ${money(replacement.vat_amount as Money).toFixed(2)} €)`.trim());
    }

    if (!parts.length) continue;
    const { error } = await adminClient.rpc('vat_mark_rectification_external', { p_id: d.id, p_note: `Régularisée sur Qonto : ${parts.join(' + ')}` });
    if (error) console.error('qonto-sync: marquage rectificative', d.original_number, error.message);
    else matched += 1;
  }
  return matched;
}
