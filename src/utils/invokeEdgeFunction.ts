import { supabase } from '../lib/supabase';

interface InvokeResult<T> {
  data: T | null;
  error: string | null;
  /** Code machine optionnel renvoyé par l'Edge Function (`{ code, error }`). */
  code?: string;
}

/**
 * Appelle une Edge Function et récupère le vrai message d'erreur renvoyé
 * dans le corps JSON, même sur une réponse non-2xx.
 *
 * supabase-js ne parse PAS automatiquement le corps d'une réponse en erreur :
 * `error` contient un message générique ("Edge Function returned a non-2xx
 * status code") et `data` reste `null`, même si l'Edge Function a renvoyé un
 * JSON `{ error: "raison précise" }`. Le vrai corps est accessible via
 * `error.context` (le Response brut) — c'est ce qu'on va chercher ici.
 */
export const invokeEdgeFunction = async <T = Record<string, unknown>>(
  functionName: string,
  body: Record<string, unknown>
): Promise<InvokeResult<T>> => {
  // Session à jour : un onglet resté ouvert longtemps (veille, réseau coupé)
  // peut garder un jeton expiré que le rafraîchissement automatique n'a pas
  // renouvelé — l'Edge Function répond alors 401 « Non authentifié » alors
  // que l'utilisateur est bien connecté. On rafraîchit avant l'appel si le
  // jeton expire dans moins d'une minute, et on retente une fois sur 401.
  const freshToken = async (force: boolean): Promise<string | null> => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return null;
    const expiresSoon = !session.expires_at || session.expires_at * 1000 < Date.now() + 60_000;
    if (!force && !expiresSoon) return session.access_token;
    const { data: refreshed } = await supabase.auth.refreshSession();
    return refreshed.session?.access_token ?? null;
  };
  const call = (token: string | null) =>
    supabase.functions.invoke(functionName, token ? { body, headers: { Authorization: `Bearer ${token}` } } : { body });

  let { data, error } = await call(await freshToken(false));
  const status = (error as unknown as { context?: Response } | null)?.context?.status;
  let sessionLost = false;
  if (error && status === 401) {
    const token = await freshToken(true);
    if (token) ({ data, error } = await call(token));
    else sessionLost = true;
    if (error && (error as unknown as { context?: Response }).context?.status === 401) sessionLost = true;
  }

  if (error) {
    let message = error.message || 'Une erreur est survenue';
    let code: string | undefined;
    const context = (error as unknown as { context?: Response }).context;

    if (context && typeof context.json === 'function') {
      try {
        const parsed = await context.json();
        message = parsed?.error || parsed?.message || message;
        code = typeof parsed?.code === 'string' ? parsed.code : undefined;
      } catch {
        // corps non-JSON ou déjà consommé : on garde le message générique
      }
    }

    if (sessionLost) {
      message = 'Ta session a expiré : déconnecte-toi puis reconnecte-toi, et relance l\'opération.';
    }
    return { data: null, error: message, code };
  }

  if (data && typeof data === 'object' && 'error' in data && data.error) {
    return { data: null, error: String((data as { error: unknown }).error) };
  }

  return { data: data as T, error: null };
};
