// Cœur de la synchronisation Whatnot (API Seller REST v2), sans dépendance
// à Deno ni à Supabase : testable hors production avec un faux serveur
// Whatnot et une base locale.
//
// LECTURE SEULE : le client n'accepte qu'une liste fermée d'adresses GET,
// plus POST /reports (génération du rapport financier, seule exception
// autorisée). Aucune annulation, annonce ou étiquette ne peut partir.
//
// Le jeton n'est jamais écrit dans un message, un log ou une réponse : les
// erreurs sont nettoyées (maskSecrets) avant de sortir.
//
// Champs Whatnot utilisés (documentation REST v2) :
//   pagination : limit (max 50), cursor ; réponse { data, next_cursor }
//   Order : id, status, show_id, transaction_type, amounts, created_at, updated_at
//   OrderItem (GET /orders/{id}/items) : id, purchased_item, quantity, unit_price, price_includes_tax
//   Show : id, title, status, scheduled_start_at, ended_at
//   Report : id, status, report_url ; POST /reports { report_type, start_date, end_date }
//   User (GET /users/me) : seller_currency

export const WHATNOT_BASE_URL = 'https://api.whatnot.com/seller-api/rest/v2';

const GET_ALLOWED = [
  /^\/users\/me$/,
  /^\/shows$/,
  /^\/shows\/[A-Za-z0-9_-]+$/,
  /^\/orders$/,
  /^\/orders\/[A-Za-z0-9_-]+\/items$/,
  /^\/reports$/,
  /^\/reports\/[A-Za-z0-9_-]+$/,
];
const POST_ALLOWED = [/^\/reports$/];

export class WhatnotError extends Error {
  status: number;
  kind: 'auth' | 'permission' | 'rate_limit' | 'server' | 'network' | 'forbidden_call' | 'other';
  constructor(message: string, status: number, kind: WhatnotError['kind']) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

/** Retire tout ce qui ressemble à un jeton Whatnot (ou le jeton connu) d'un texte. */
export function maskSecrets(text: string, token?: string): string {
  let out = String(text ?? '');
  if (token) out = out.split(token).join('[jeton masqué]');
  return out.replace(/wn_[a-z]+_tk_[A-Za-z0-9_-]+/g, '[jeton masqué]').replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [masqué]');
}

export interface ClientOptions {
  baseUrl?: string;
  token: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Intervalle minimal entre deux requêtes (10 req/s documentées : 125 ms = 8 req/s). */
  minIntervalMs?: number;
  maxRetries?: number;
}

export class WhatnotClient {
  private baseUrl: string;
  private token: string;
  private fetchFn: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private minIntervalMs: number;
  private maxRetries: number;
  private lastCallAt = 0;
  requestCount = 0;

  constructor(opts: ClientOptions) {
    this.baseUrl = (opts.baseUrl ?? WHATNOT_BASE_URL).replace(/\/$/, '');
    this.token = opts.token;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.minIntervalMs = opts.minIntervalMs ?? 125;
    this.maxRetries = opts.maxRetries ?? 5;
  }

  private assertAllowed(method: 'GET' | 'POST', path: string) {
    const list = method === 'GET' ? GET_ALLOWED : POST_ALLOWED;
    if (!list.some((re) => re.test(path))) {
      throw new WhatnotError(`Appel Whatnot refusé (lecture seule) : ${method} ${path}`, 0, 'forbidden_call');
    }
  }

  async request<T>(method: 'GET' | 'POST', path: string, query?: Record<string, string | number | undefined>, body?: unknown): Promise<T> {
    this.assertAllowed(method, path);
    const qs = query
      ? '?' + Object.entries(query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
      : '';
    const url = `${this.baseUrl}${path}${qs === '?' ? '' : qs}`;
    let attempt = 0;
    for (;;) {
      const wait = this.lastCallAt + this.minIntervalMs - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.lastCallAt = Date.now();
      this.requestCount++;
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        if (attempt++ < 3) {
          await this.sleep(1000 * attempt);
          continue;
        }
        throw new WhatnotError(`Whatnot injoignable : ${maskSecrets(err instanceof Error ? err.message : String(err), this.token)}`, 0, 'network');
      }
      if (res.status === 429) {
        if (attempt++ >= this.maxRetries) throw new WhatnotError('Limite de requêtes Whatnot dépassée, réessaie plus tard', 429, 'rate_limit');
        const retryAfter = Number(res.headers.get('Retry-After'));
        const backoff = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** (attempt - 1);
        await this.sleep(backoff + Math.floor(Math.random() * 250));
        continue;
      }
      if (res.status >= 500) {
        if (attempt++ < 3) {
          await this.sleep(1000 * attempt);
          continue;
        }
        throw new WhatnotError(`Erreur du serveur Whatnot (${res.status})`, res.status, 'server');
      }
      if (res.status === 401) {
        throw new WhatnotError('Jeton Whatnot invalide ou expiré : régénère-le dans Whatnot (Développeur › Jetons) puis mets à jour le secret WHATNOT_API_KEY.', 401, 'auth');
      }
      if (res.status === 403) {
        throw new WhatnotError(`Permission manquante sur le jeton Whatnot pour ${method} ${path} (cocher read:orders, read:shows, read:reports, write:reports).`, 403, 'permission');
      }
      if (!res.ok) {
        let detail = '';
        try {
          const j = await res.json();
          detail = j?.detail || j?.title || '';
        } catch {
          // corps illisible
        }
        throw new WhatnotError(`Whatnot a répondu ${res.status} pour ${method} ${path}${detail ? ` : ${maskSecrets(String(detail), this.token)}` : ''}`, res.status, 'other');
      }
      return (await res.json()) as T;
    }
  }

  /** Parcourt toutes les pages d'une liste ; onPage peut arrêter (return false). */
  async paginate<T>(path: string, query: Record<string, string | number | undefined>, onPage: (items: T[]) => Promise<boolean | void> | boolean | void): Promise<void> {
    let cursor: string | undefined;
    for (;;) {
      const page = await this.request<{ data?: T[]; next_cursor?: string | null }>('GET', path, { ...query, limit: 50, cursor });
      const keepGoing = await onPage(page.data ?? []);
      if (keepGoing === false || !page.next_cursor) return;
      cursor = page.next_cursor;
    }
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

export interface SyncState {
  full_history_synced_at: string | null;
  pending_report_id: string | null;
  pending_report_requested_at: string | null;
  pending_report_full: boolean;
  last_report_at: string | null;
  full_report_imported_at: string | null;
  /** Début de l'import : les commandes antérieures ne sont ni lues ni comptées. */
  import_from: string | null;
}

export interface SyncDeps {
  client: WhatnotClient;
  /** Appelle une fonction de la base (clé de service). Doit lever en cas d'erreur. */
  rpc: (fn: string, args: Json) => Promise<unknown>;
  state: SyncState;
  now?: () => Date;
  /** Télécharge le CSV d'un rapport terminé (URL pré-signée : SANS le jeton). */
  download?: (url: string) => Promise<string>;
  /** Durée maximale de la synchro (ms) avant de s'arrêter proprement. */
  budgetMs?: number;
  /** Fenêtre de revérification des commandes récentes. */
  recentDays?: number;
}

export interface SyncResult {
  status: 'ok' | 'partial' | 'error';
  error: string | null;
  stats: Json;
  statePatch: Json;
}

const REPORT_TYPE = 'seller_financial_report';
const DAY = 86400000;

export async function runSync(deps: SyncDeps): Promise<SyncResult> {
  const now = deps.now ?? (() => new Date());
  const started = Date.now();
  const budget = deps.budgetMs ?? 110000;
  const recentDays = deps.recentDays ?? 60;
  const outOfTime = () => Date.now() - started > budget;
  const fullMode = !deps.state.full_history_synced_at;
  const stats: Json = { mode: fullMode ? 'historique complet' : 'récent', orders_seen: 0, orders_changed: 0, requests: 0 };
  const statePatch: Json = {};
  const ingestTotals: Record<string, number> = {};
  const addTotals = (r: unknown) => {
    if (r && typeof r === 'object') {
      for (const [k, v] of Object.entries(r as Json)) if (typeof v === 'number') ingestTotals[k] = (ingestTotals[k] ?? 0) + v;
    }
  };

  try {
    // 1. Jeton valide ? (aucune permission requise)
    const me = await deps.client.request<{ seller_currency?: string }>('GET', '/users/me');
    if (me?.seller_currency) statePatch.seller_currency = me.seller_currency;

    // 2. Commandes : historique complet la première fois, sinon les commandes
    //    des `recentDays` derniers jours. Seules les commandes nouvelles ou
    //    modifiées (updated_at) sont relues article par article.
    const cutoff = now().getTime() - recentDays * DAY;
    const importFrom = deps.state.import_from ? new Date(deps.state.import_from).getTime() : null;
    const showIds = new Set<string>();
    let stoppedEarly = false;
    await deps.client.paginate<Json>('/orders', {}, async (orders) => {
      if (orders.length === 0) return false;
      stats.orders_seen = (stats.orders_seen as number) + orders.length;
      const inScope = importFrom === null ? orders : orders.filter((o) => new Date(String(o.created_at)).getTime() >= importFrom);
      const ids = inScope.map((o) => String(o.id));
      const known = (await deps.rpc('whatnot_known_orders', { p_ids: ids })) as { order_id: string; updated_at: string | null }[] | null;
      const knownMap = new Map((known ?? []).map((k) => [k.order_id, k.updated_at]));
      const changed = inScope.filter((o) => !knownMap.has(String(o.id)) || knownMap.get(String(o.id)) !== (o.updated_at ?? null));
      const batch: Json[] = [];
      for (const o of changed) {
        const items: Json[] = [];
        await deps.client.paginate<Json>(`/orders/${encodeURIComponent(String(o.id))}/items`, {}, (page) => {
          items.push(...page);
        });
        batch.push({ ...o, items });
        if (o.show_id) showIds.add(String(o.show_id));
        if (outOfTime()) break;
      }
      if (batch.length) {
        addTotals(await deps.rpc('whatnot_ingest', { p_payload: { shows: [], orders: batch } }));
        stats.orders_changed = (stats.orders_changed as number) + batch.length;
      }
      if (outOfTime()) {
        stoppedEarly = true;
        return false;
      }
      // Page entièrement antérieure au début de l'import : inutile d'aller plus loin.
      if (importFrom !== null && inScope.length === 0) return false;
      // Mode récent : on s'arrête quand toute la page est plus ancienne que la fenêtre.
      if (!fullMode && orders.every((o) => new Date(String(o.created_at)).getTime() < cutoff)) return false;
      return true;
    });

    // 3. Lives : ceux des commandes lues + ceux programmés / en cours (préparation).
    const shows: Json[] = [];
    for (const id of showIds) {
      if (outOfTime()) break;
      shows.push(await deps.client.request<Json>('GET', `/shows/${encodeURIComponent(id)}`));
    }
    for (const status of ['scheduled', 'live']) {
      if (outOfTime()) break;
      await deps.client.paginate<Json>('/shows', { status }, (page) => {
        shows.push(...page);
      });
    }
    if (shows.length) addTotals(await deps.rpc('whatnot_ingest', { p_payload: { shows, orders: [] } }));

    if (fullMode && !stoppedEarly) statePatch.full_history_done = true;

    // 4. Rapport financier (frais réels, remboursements, pays). Une demande à
    //    la fois ; le premier couvre tout l'historique, puis un par jour sur
    //    les 90 derniers jours (les doublons sont ignorés en base).
    if (!outOfTime()) await handleReport(deps, now, statePatch, stats);

    stats.requests = deps.client.requestCount;
    stats.ingest = ingestTotals;
    return { status: stoppedEarly ? 'partial' : 'ok', error: stoppedEarly ? 'Synchronisation interrompue (durée maximale) : elle reprendra au prochain passage.' : null, stats, statePatch };
  } catch (err) {
    stats.requests = deps.client.requestCount;
    stats.ingest = ingestTotals;
    const message = err instanceof WhatnotError ? err.message : `Erreur inattendue : ${err instanceof Error ? err.message : String(err)}`;
    return { status: 'error', error: maskSecrets(message), stats, statePatch };
  }
}

async function handleReport(deps: SyncDeps, now: () => Date, statePatch: Json, stats: Json) {
  const st = deps.state;
  try {
    if (st.pending_report_id) {
      const rep = await deps.client.request<{ id: string; status: string; report_url?: string | null }>('GET', `/reports/${encodeURIComponent(st.pending_report_id)}`);
      if (rep.status === 'completed' && rep.report_url) {
        if (!deps.download) throw new Error('Téléchargement du rapport indisponible');
        if (!/^https:\/\//.test(rep.report_url)) throw new Error('Adresse du rapport inattendue');
        const csv = await deps.download(rep.report_url);
        const { parseCsv } = await import('./csv.ts');
        const rows = parseCsv(csv);
        let lines = 0;
        for (let i = 0; i < rows.length; i += 500) {
          const r = (await deps.rpc('whatnot_ingest_ledger', { p_rows: rows.slice(i, i + 500) })) as Json;
          lines += Number(r?.lines_new ?? 0) + Number(r?.lines_updated ?? 0);
        }
        stats.report_lines = lines;
        statePatch.pending_report_id = null;
        statePatch.report_imported = true;
        statePatch.report_error = null;
        if (st.pending_report_full) statePatch.full_report_imported = true;
        statePatch.pending_report_full = false;
      } else if (rep.status === 'failed' || rep.status === 'error') {
        statePatch.pending_report_id = null;
        statePatch.pending_report_full = false;
        statePatch.report_error = 'Whatnot n’a pas pu générer le rapport financier ; nouvelle demande au prochain passage.';
      } else if (st.pending_report_requested_at && now().getTime() - new Date(st.pending_report_requested_at).getTime() > 6 * 3600000) {
        statePatch.pending_report_id = null;
        statePatch.pending_report_full = false;
        statePatch.report_error = 'Rapport financier toujours en attente après 6 h ; nouvelle demande au prochain passage.';
      }
      return;
    }
    const needFull = !st.full_report_imported_at;
    const due = needFull || !st.last_report_at || now().getTime() - new Date(st.last_report_at).getTime() > 23 * 3600000;
    if (!due) return;
    let start: Date;
    if (needFull) {
      const first = (await deps.rpc('whatnot_first_order_at', {})) as string | null;
      start = first ? new Date(first) : new Date(deps.state.import_from ?? '2026-12-17T00:00:00+01:00');
    } else {
      start = new Date(now().getTime() - 90 * DAY);
    }
    const created = await deps.client.request<{ id: string; status: string }>('POST', '/reports', undefined, {
      report_type: REPORT_TYPE,
      start_date: start.toISOString(),
      end_date: now().toISOString(),
    });
    statePatch.pending_report_id = created.id;
    statePatch.pending_report_requested_at = now().toISOString();
    statePatch.pending_report_full = needFull;
    stats.report_requested = needFull ? 'complet' : '90 jours';
  } catch (err) {
    // Le rapport ne bloque pas la synchro des ventes.
    statePatch.report_error = maskSecrets(err instanceof Error ? err.message : String(err));
  }
}
