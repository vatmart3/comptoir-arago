// Base Postgres de démonstration, dans le navigateur (PGlite, enregistrée dans IndexedDB).
// Au premier passage, elle est chargée depuis /demo/comptoir-demo.tar.gz (construite par
// scripts/demo/build-db.mjs à partir des migrations et du seed) ; ensuite, elle garde ce que
// l'utilisateur y a fait, jusqu'à la réinitialisation ou à une nouvelle version de l'appli.
import type { PGlite } from '@electric-sql/pglite';

const IDB_NAME = 'comptoir-demo';
const STAMP_KEY = 'comptoir-demo-build';

export type Progress = (step: string) => void;

// Une seule copie de la base à la fois : deux onglets écriraient chacun la leur dans IndexedDB.
// Le verrou est tenu tant que l'onglet garde la démo ; un autre onglet peut le reprendre.
const LOCK = 'comptoir-demo-db';
let takeOver: (() => void) | null = null;

/** « busy » : la démo est ouverte ailleurs ; « moved » : un autre onglet l'a reprise. */
export type TabState = 'busy' | 'moved';
const tabListeners = new Set<(s: TabState) => void>();
export function onDemoTab(fn: (s: TabState) => void): () => void { tabListeners.add(fn); return () => { tabListeners.delete(fn); }; }
/** Reprendre la démo dans cet onglet (l'autre se met en pause). */
export function takeDemoHere(): void { takeOver?.(); }

function acquire(): Promise<void> {
  if (!navigator.locks) return Promise.resolve();
  const hold = (resolve: () => void) => (lock: Lock | null) => {
    if (!lock) return null;
    resolve();
    return new Promise<void>(() => {}); // gardé jusqu'à la fermeture de l'onglet
  };
  return new Promise<void>((resolve) => {
    navigator.locks.request(LOCK, { ifAvailable: true }, hold(resolve)).then((r) => {
      if (r !== null) return;
      tabListeners.forEach((fn) => fn('busy'));
      takeOver = () => {
        navigator.locks.request(LOCK, { steal: true }, hold(resolve)).then(undefined, lost);
      };
    }, lost);
  });
}
// Verrou repris par un autre onglet : on arrête d'écrire ici
function lost() {
  void dbPromise?.then((db) => db.close()).catch(() => {});
  dbPromise = null;
  tabListeners.forEach((fn) => fn('moved'));
}

let dbPromise: Promise<PGlite> | null = null;
const listeners = new Set<Progress>();
let lastStep = '';

/** Suivre la préparation de la base (écran d'attente au premier passage). */
export function onDemoProgress(fn: Progress): () => void {
  listeners.add(fn);
  if (lastStep) fn(lastStep);
  return () => { listeners.delete(fn); };
}
const step = (s: string) => { lastStep = s; listeners.forEach((fn) => fn(s)); };

export function demoDb(): Promise<PGlite> {
  if (!dbPromise) {
    dbPromise = open().catch((e) => { dbPromise = null; step(''); throw e; });
  }
  return dbPromise;
}

async function wasm(url: string): Promise<WebAssembly.Module> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} : ${res.status}`);
  try {
    return await WebAssembly.compileStreaming(res.clone());
  } catch {
    return WebAssembly.compile(await res.arrayBuffer());
  }
}

async function blob(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} : ${res.status}`);
  return res.blob();
}

function deleteIdb(name: string): Promise<void> {
  return new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

async function open(): Promise<PGlite> {
  step('Préparation de la démo…');
  await acquire();
  const build = await fetch('/demo/version.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => null) as { built_at: string } | null;
  const stamp = localStorage.getItem(STAMP_KEY);
  // Nouvelle version de l'appli (ou premier passage) : on repart de la base de démonstration
  const fresh = !stamp || (build !== null && stamp !== build.built_at);
  if (fresh) await deleteIdb(`/pglite/${IDB_NAME}`);

  step(fresh ? 'Téléchargement de la base de démonstration…' : 'Ouverture de la base…');
  const [{ PGlite }, pgliteWasmModule, fsBundle, loadDataDir] = await Promise.all([
    import('@electric-sql/pglite'),
    wasm('/demo/pglite.wasm'),
    blob('/demo/pglite.data'),
    fresh ? blob('/demo/comptoir-demo.tar.gz') : Promise.resolve(undefined),
  ]);
  const pgcrypto = { name: 'pgcrypto', setup: async () => ({ bundlePath: new URL('/demo/pgcrypto.tar.gz', location.origin) }) };

  step('Démarrage de la base…');
  const db = new PGlite(`idb://${IDB_NAME}`, {
    pgliteWasmModule, fsBundle, loadDataDir, extensions: { pgcrypto },
  });
  await db.waitReady;
  await db.exec(`set timezone = 'UTC'`);
  if (fresh) localStorage.setItem(STAMP_KEY, build?.built_at ?? 'local');
  (window as unknown as { __comptoirDemo?: PGlite }).__comptoirDemo = db; // tests et dépannage
  step('');
  return db;
}

/** Efface les données de démonstration de ce navigateur, puis recharge la page. */
export async function resetDemo(): Promise<void> {
  if (dbPromise) { try { await (await dbPromise).close(); } catch { /* déjà fermée */ } }
  dbPromise = null;
  localStorage.removeItem(STAMP_KEY);
  await deleteIdb(`/pglite/${IDB_NAME}`);
  await deleteIdb('comptoir-demo-files');
  await deleteIdb('comptoir'); // file hors ligne de la caisse
  // la session et la file hors ligne appartiennent à l'ancienne base
  Object.keys(localStorage).filter((k) => k.startsWith('comptoir')).forEach((k) => localStorage.removeItem(k));
  location.href = '/';
}
