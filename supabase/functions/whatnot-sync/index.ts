// Edge Function : whatnot-sync
//
// Synchronise les ventes Whatnot (API Seller REST v2) vers live_sales /
// live_shows (0322) : commandes et articles, lives, puis rapport financier
// (frais réels, remboursements, pays de l'acheteur).
//   - bouton « Synchroniser Whatnot » (admin connecté) : synchro immédiate ;
//   - appel automatique (pg_cron, sans utilisateur) : au plus une fois toutes
//     les 50 minutes (verrou en base), le reste est ignoré.
// Lecture seule côté Whatnot (voir core.ts) ; seule exception : génération
// du rapport financier (POST /reports).
//
// Secret : WHATNOT_API_KEY (jeton personnel Whatnot, saisi par OZË dans les
// secrets Supabase). Il n'est jamais renvoyé, loggé ni stocké en base.
// Déploiement (avec accord) : supabase functions deploy whatnot-sync --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';
import { hasAdminAccess } from '../_shared/adminAccess.ts';
import { WhatnotClient, maskSecrets, runSync, type SyncState } from './core.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const admin = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const token = Deno.env.get('WHATNOT_API_KEY') ?? '';

  try {
    // Admin connecté = synchro forcée ; sinon appel automatique (limité).
    let force = false;
    const authHeader = req.headers.get('Authorization');
    if (authHeader) {
      const caller = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authHeader } } });
      const { data: { user } } = await caller.auth.getUser();
      if (user) {
        if (!(await hasAdminAccess(admin, user.id))) return reply({ error: 'Accès refusé' }, 403);
        force = true;
      }
    }

    const { data: claimed, error: claimError } = await admin.rpc('whatnot_sync_claim', { p_force: force });
    if (claimError) return reply({ error: claimError.message }, 500);
    if (!claimed) return reply({ skipped: true, reason: force ? 'Une synchronisation est déjà en cours' : 'Synchronisation récente' });

    if (!token) {
      await admin.rpc('whatnot_sync_finish', { p_status: 'error', p_error: 'Secret WHATNOT_API_KEY absent : ajoute le jeton Whatnot dans les secrets Supabase.', p_stats: {}, p_state: {} });
      return reply({ error: 'Secret WHATNOT_API_KEY absent' }, 400);
    }

    const { data: settings } = await admin.from('whatnot_settings').select('*').eq('id', true).maybeSingle();
    const state: SyncState = {
      full_history_synced_at: settings?.full_history_synced_at ?? null,
      pending_report_id: settings?.pending_report_id ?? null,
      pending_report_requested_at: settings?.pending_report_requested_at ?? null,
      pending_report_full: Boolean(settings?.pending_report_full),
      last_report_at: settings?.last_report_at ?? null,
      full_report_imported_at: settings?.full_report_imported_at ?? null,
      import_from: settings?.import_from ?? null,
    };

    const result = await runSync({
      client: new WhatnotClient({ token }),
      state,
      rpc: async (fn, args) => {
        const { data, error } = await admin.rpc(fn, args);
        if (error) throw new Error(`${fn} : ${error.message}`);
        return data;
      },
      // URL pré-signée du rapport : téléchargée SANS le jeton Whatnot.
      download: async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Téléchargement du rapport impossible (${res.status})`);
        return await res.text();
      },
    });

    await admin.rpc('whatnot_sync_finish', {
      p_status: result.status,
      p_error: result.error,
      p_stats: result.stats,
      p_state: result.statePatch,
    });
    return reply({ status: result.status, error: result.error, stats: result.stats }, result.status === 'error' ? 502 : 200);
  } catch (err) {
    const message = maskSecrets(err instanceof Error ? err.message : String(err), token);
    console.error('[whatnot-sync]', message);
    try {
      await admin.rpc('whatnot_sync_finish', { p_status: 'error', p_error: message, p_stats: {}, p_state: {} });
    } catch {
      // état non mis à jour : le verrou expire seul après 10 minutes
    }
    return reply({ error: message }, 500);
  }
});
