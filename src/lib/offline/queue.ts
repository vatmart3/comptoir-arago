'use client';
/**
 * File d'attente hors ligne (IndexedDB).
 * Chaque opération porte un identifiant créé SUR L'APPAREIL ; les RPC serveur sont
 * idempotentes sur cet identifiant : un renvoi (coupure réseau en plein envoi,
 * double onglet…) ne crée jamais de doublon.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { isNetworkError, rpc, supabase } from '../supabase';
import { DEMO } from '@/lib/demo/config';

export type OpKind = 'ticket' | 'cancel' | 'loss' | 'restock';
export type OpStatus = 'pending' | 'synced' | 'failed';

export interface Op {
  id: string;
  kind: OpKind;
  payload: Record<string, unknown>;
  created_at: number;
  status: OpStatus;
  attempts: number;
  error?: string;
  synced_at?: number;
}

interface ComptoirDB extends DBSchema {
  ops: { key: string; value: Op; indexes: { by_created: number } };
  kv: { key: string; value: unknown };
}

let dbPromise: Promise<IDBPDatabase<ComptoirDB>> | null = null;
function db() {
  if (!dbPromise) {
    dbPromise = openDB<ComptoirDB>('comptoir', 1, {
      upgrade(d) {
        const ops = d.createObjectStore('ops', { keyPath: 'id' });
        ops.createIndex('by_created', 'created_at');
        d.createObjectStore('kv');
      },
    });
  }
  return dbPromise;
}

// ---------------------------------------------------------------- clé/valeur
export async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get('kv', key)) as T | undefined;
}
export async function kvSet(key: string, value: unknown) {
  await (await db()).put('kv', value, key);
}

// ---------------------------------------------------------------- abonnés
type Listener = () => void;
const listeners = new Set<Listener>();
export function subscribe(fn: Listener) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
const emit = () => listeners.forEach((l) => l());

// ---------------------------------------------------------------- opérations
export async function enqueue(kind: OpKind, payload: Record<string, unknown> & { id?: string }): Promise<Op> {
  const op: Op = {
    id: (payload.id as string) ?? crypto.randomUUID(),
    kind,
    payload,
    created_at: Date.now(),
    status: 'pending',
    attempts: 0,
  };
  await (await db()).put('ops', op);
  emit();
  void syncNow();
  return op;
}

export async function listOps(): Promise<Op[]> {
  return (await db()).getAllFromIndex('ops', 'by_created');
}

export async function retryFailed() {
  const d = await db();
  for (const op of await d.getAll('ops')) {
    if (op.status === 'failed') await d.put('ops', { ...op, status: 'pending', error: undefined });
  }
  emit();
  void syncNow();
}

export async function discardOp(id: string) {
  await (await db()).delete('ops', id);
  emit();
}

async function send(op: Op) {
  switch (op.kind) {
    case 'ticket': return rpc('sync_ticket', { p: op.payload });
    case 'cancel': {
      // l'id local sert à la file d'attente ; le serveur n'attend que les arguments de cancel_ticket
      const { p_ticket_id, p_reason, p_client_at } = op.payload as Record<string, unknown>;
      return rpc('cancel_ticket', { p_ticket_id, p_reason, p_client_at });
    }
    case 'loss': return rpc('record_loss', { p: op.payload });
    case 'restock': return rpc('create_restock_request', { p: op.payload });
  }
}

/** Prévient les responsables (push / e-mail) : au mieux, sans jamais bloquer la caisse. */
function notifyRestock(requestId: string, token: string) {
  if (!requestId || DEMO) return;
  void fetch('/api/notify', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ kind: 'restock', request_id: requestId }), keepalive: true,
  }).catch(() => {});
}

let running: Promise<void> | null = null;
let runningSince = 0;
let generation = 0;

/** Une requête qui ne répond pas (réseau qui décroche) ne doit jamais bloquer la file. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new TypeError('Failed to fetch (timeout)')), ms))]);
}
export let lastSyncAt: number | null = null;
export let lastNetworkError = false;

/** Envoie les opérations en attente, dans l'ordre. S'arrête à la première coupure réseau. */
export function syncNow(): Promise<void> {
  // une passe bloquée depuis plus de 45 s est abandonnée (les envois sont idempotents)
  if (running && Date.now() - runningSince < 45_000) return running;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) { lastNetworkError = true; return Promise.resolve(); }
  const gen = ++generation;
  runningSince = Date.now();
  const current = (async () => {
    try {
      const { data } = await withTimeout(supabase().auth.getSession(), 10_000);
      if (!data.session) return;
      const d = await db();
      const ops = (await d.getAllFromIndex('ops', 'by_created')).filter((o) => o.status === 'pending');
      for (const op of ops) {
        if (gen !== generation) return;
        try {
          await withTimeout(send(op) as Promise<unknown>, 20_000);
          await d.put('ops', { ...op, status: 'synced', synced_at: Date.now(), attempts: op.attempts + 1, error: undefined });
          lastNetworkError = false;
          lastSyncAt = Date.now();
          emit();
          if (op.kind === 'restock') notifyRestock(String((op.payload as { id?: string }).id ?? ''), data.session.access_token);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (isNetworkError(e) || /JWT|token/i.test(msg)) {
            lastNetworkError = true;
            await d.put('ops', { ...op, attempts: op.attempts + 1 });
            emit();
            if (/JWT|token/i.test(msg)) await supabase().auth.refreshSession().catch(() => {});
            break; // on réessaiera au retour du réseau
          }
          // Erreur métier : on garde l'opération, visible, jamais perdue en silence
          await d.put('ops', { ...op, status: 'failed', attempts: op.attempts + 1, error: msg });
          emit();
        }
      }
      // ménage : opérations synchronisées depuis plus de 6 h
      const old = Date.now() - 6 * 3600_000;
      for (const op of await d.getAll('ops')) if (op.status === 'synced' && (op.synced_at ?? 0) < old) await d.delete('ops', op.id);
    } catch {
      lastNetworkError = true;
    } finally {
      if (gen === generation) running = null;
    }
  })();
  running = current;
  return current;
}

let started = false;
/** Démarre la synchro automatique : retour réseau, visibilité, et toutes les 5 s. */
export function startAutoSync() {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => { void syncNow(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void syncNow(); });
  setInterval(() => { void syncNow(); }, 5000);
  void syncNow();
}
