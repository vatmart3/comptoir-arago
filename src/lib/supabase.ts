'use client';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { DEMO, DEMO_ANON_KEY, DEMO_URL } from './demo/config';

let client: SupabaseClient | null = null;

/** Client Supabase du navigateur (session persistée : survit au hors ligne et au redémarrage). */
export function supabase(): SupabaseClient {
  if (!client) {
    if (DEMO) {
      // Mode démo : la base tourne dans le navigateur (voir src/lib/demo), pas de temps réel
      client = createClient(DEMO_URL, DEMO_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, storageKey: 'comptoir-auth', detectSessionInUrl: false },
        realtime: { transport: SilentSocket as unknown as typeof WebSocket },
        global: { fetch: (input, init) => import('./demo/server').then((m) => m.demoFetch(input, init)) },
      });
      return client;
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) throw new Error('Variables NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY manquantes');
    client = createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'comptoir-auth', detectSessionInUrl: true },
      realtime: { params: { eventsPerSecond: 20 } },
      // jamais d'attente infinie en salle : au-delà de 12 s, on considère le réseau absent
      global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(12000) }) },
    });
  }
  return client;
}

/** Socket qui ne se connecte jamais : en démo, l'appli retombe sur ses rafraîchissements réguliers. */
class SilentSocket {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  readyState = 0;
  binaryType = 'arraybuffer';
  protocol = '';
  onopen: unknown = null; onclose: unknown = null; onerror: unknown = null; onmessage: unknown = null;
  constructor(public url: string) {}
  send() {}
  close() { this.readyState = 3; }
  addEventListener() {}
  removeEventListener() {}
}

/** Appel RPC qui lève une erreur lisible. */
export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase().rpc(fn, args);
  if (error) throw new RpcError(error.message, error.code);
  return data as T;
}

export class RpcError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

/** Erreur réseau (à réessayer) vs erreur métier (à afficher). */
export function isNetworkError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /Failed to fetch|NetworkError|Load failed|fetch failed|ECONNREFUSED|network|timeout|timed out|aborted|AbortError|502|503|504/i.test(msg);
}
