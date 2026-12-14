// « Serveur » Supabase de démonstration, dans le navigateur : /rest/v1 (PostgREST), /auth/v1
// (comptes, sessions anonymes des bénévoles), /storage/v1 (photos de bons de livraison), et les
// routes /api de l'appli qui ont besoin de la clé de service.
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { DEMO_URL } from './config';
import { demoDb } from './db';
import { makeToken, readToken, type Claims } from './jwt';
import { ApiError, handleRest, loadCatalog, type Catalog } from './postgrest';

const ORIGIN = new URL(DEMO_URL).origin;
const SESSION_SECONDS = 7 * 24 * 3600;
let catalog: Promise<Catalog> | null = null;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** Exécute fn sous le rôle et les claims de l'appelant (RLS comprise), dans une transaction. */
async function asCaller<T>(claims: Claims, fn: (tx: Transaction) => Promise<T>, write = true): Promise<T> {
  const db = await demoDb();
  const run = async (tx: Transaction) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await tx.exec(`set local role ${claims.role === 'authenticated' ? 'authenticated' : 'anon'}`);
    return fn(tx);
  };
  return write ? durable(db, run) : db.transaction(run);
}

/** PGlite n'écrit pas dans IndexedDB à la fin d'une transaction : on force l'écriture, sinon elle est perdue au rechargement. */
async function durable<T>(db: Awaited<ReturnType<typeof demoDb>>, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(fn);
  } finally {
    await db.syncToFs();
  }
}

function bearer(h: Headers): Claims {
  const token = (h.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  return readToken(token);
}

function pgError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const err = e as { code?: string; message?: string; detail?: string; hint?: string };
  const code = err.code ?? '';
  const status = code === '42501' ? 403 : code === '23505' || code === '23503' ? 409 : code.startsWith('PGRST') ? 400 : 400;
  return new ApiError(status, code || 'XX000', err.message ?? String(e), err.detail ?? null, err.hint ?? null);
}

/** Point d'entrée : remplace fetch pour le client Supabase en mode démo. */
export async function demoFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.origin !== ORIGIN) return fetch(input, init);
  try {
    if (url.pathname.startsWith('/rest/v1/')) {
      const db = await demoDb();
      catalog ??= loadCatalog(db);
      const cat = await catalog;
      const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
      const res = await asCaller(bearer(req.headers), (tx) => handleRest(tx, cat, req.method, url, req.headers, body),
        req.method !== 'GET' && req.method !== 'HEAD');
      return json(res.status, res.status === 204 ? undefined : res.body, res.headers);
    }
    if (url.pathname.startsWith('/auth/v1/')) return await auth(req, url);
    if (url.pathname.startsWith('/storage/v1/')) return await storage(req, url);
    return json(404, { message: 'Introuvable en mode démo' });
  } catch (e) {
    const err = pgError(e);
    if (url.pathname.startsWith('/auth/v1/')) return json(err.status, { code: err.code, error_code: err.code, msg: err.message });
    return json(err.status, { code: err.code, message: err.message, details: err.details, hint: err.hint });
  }
}

// ------------------------------------------------------------------ comptes et sessions

interface UserRow { id: string; email: string | null; is_anonymous: boolean; raw_user_meta_data: Record<string, unknown> | null; created_at: string }

function userJson(u: UserRow) {
  return {
    id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email ?? '', phone: '',
    email_confirmed_at: u.email ? u.created_at : null, confirmed_at: u.created_at,
    app_metadata: u.is_anonymous ? {} : { provider: 'email', providers: ['email'] },
    user_metadata: u.raw_user_meta_data ?? {}, identities: [], created_at: u.created_at, updated_at: u.created_at,
    is_anonymous: u.is_anonymous,
  };
}

function session(u: UserRow) {
  const now = Math.floor(Date.now() / 1000);
  const claims: Claims = {
    sub: u.id, role: 'authenticated', aud: 'authenticated', email: u.email ?? '', is_anonymous: u.is_anonymous,
    iat: now, exp: now + SESSION_SECONDS, session_id: crypto.randomUUID(),
  };
  return {
    access_token: makeToken(claims), token_type: 'bearer', expires_in: SESSION_SECONDS, expires_at: now + SESSION_SECONDS,
    refresh_token: `demo.${u.id}.${crypto.randomUUID()}`, user: userJson(u),
  };
}

const USER_COLS = 'id, email, is_anonymous, raw_user_meta_data, created_at';
async function findUser(db: PGlite, id: string): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>(`select ${USER_COLS} from auth.users where id = $1`, [id]);
  return rows[0] ?? null;
}

const authError = (status: number, code: string, msg: string) => new ApiError(status, code, msg);

async function auth(req: Request, url: URL): Promise<Response> {
  const db = await demoDb();
  const path = url.pathname.replace(/^\/auth\/v1/, '');
  const body = req.method === 'GET' ? {} : await req.json().catch(() => ({})) as Record<string, string>;

  if (path === '/token') {
    const grant = url.searchParams.get('grant_type');
    if (grant === 'password') {
      const { rows } = await db.query<UserRow>(
        `select ${USER_COLS} from auth.users where lower(email) = lower($1) and encrypted_password = extensions.crypt($2, encrypted_password)`,
        [body.email ?? '', body.password ?? '']);
      if (!rows[0]) throw authError(400, 'invalid_credentials', 'Invalid login credentials');
      await db.query(`update auth.users set last_sign_in_at = now() where id = $1`, [rows[0].id]);
      return json(200, session(rows[0]));
    }
    if (grant === 'refresh_token') {
      const id = String(body.refresh_token ?? '').split('.')[1];
      const u = id ? await findUser(db, id) : null;
      if (!u) throw authError(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found');
      return json(200, session(u));
    }
    throw authError(400, 'unsupported_grant_type', 'unsupported grant type');
  }

  if (path === '/signup') {
    if (body.email) throw authError(422, 'signup_disabled', 'Les inscriptions se font dans Gestion > Équipe');
    // session anonyme : bénévole qui rejoint une caisse ou tablette appairée
    const { rows } = await db.query<UserRow>(
      `insert into auth.users (id, aud, role, is_anonymous, created_at, updated_at) values (gen_random_uuid(), 'authenticated', 'authenticated', true, now(), now())
       returning ${USER_COLS}`);
    return json(200, session(rows[0]));
  }

  if (path === '/user') {
    const claims = bearer(req.headers);
    const u = claims.sub ? await findUser(db, claims.sub) : null;
    if (!u) throw authError(401, 'bad_jwt', 'invalid JWT');
    if (req.method === 'PUT') {
      if (body.password) {
        if (String(body.password).length < 8) throw authError(422, 'weak_password', 'Password should be at least 8 characters.');
        await db.query(`update auth.users set encrypted_password = extensions.crypt($2, extensions.gen_salt('bf')), updated_at = now() where id = $1`, [u.id, body.password]);
      }
    }
    return json(200, userJson(u));
  }

  if (path === '/logout') return new Response(null, { status: 204 });
  if (path === '/recover') return json(200, {});
  if (path === '/settings') return json(200, { external: { email: true, anonymous_users: true }, disable_signup: false, mailer_autoconfirm: true });
  throw authError(404, 'not_found', `${path} indisponible en mode démo`);
}

// ------------------------------------------------------------------ fichiers (bons de livraison)

const FILES_DB = 'comptoir-demo-files';
function files(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(FILES_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function fileOp<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await files();
  return new Promise((resolve, reject) => {
    const r = fn(db.transaction('files', mode).objectStore('files'));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Adresse locale (blob:) d'un fichier envoyé en mode démo. */
export async function demoFileUrl(bucket: string, path: string): Promise<string | null> {
  const blob = await fileOp<Blob | undefined>('readonly', (s) => s.get(`${bucket}/${path}`));
  return blob ? URL.createObjectURL(blob) : null;
}

async function storage(req: Request, url: URL): Promise<Response> {
  const m = /^\/storage\/v1\/object\/(?:(sign|public|authenticated)\/)?([^/]+)\/(.+)$/.exec(url.pathname);
  if (!m) return json(404, { statusCode: '404', error: 'not_found', message: 'Introuvable en mode démo' });
  const [, kind, bucket, rawPath] = m;
  const key = `${bucket}/${decodeURIComponent(rawPath)}`;
  if (!kind && (req.method === 'POST' || req.method === 'PUT')) {
    if (!bearer(req.headers).sub) return json(403, { statusCode: '403', error: 'Unauthorized', message: 'Connexion requise' });
    const blob = await req.blob();
    await fileOp('readwrite', (s) => s.put(blob, key));
    return json(200, { Key: key, Id: crypto.randomUUID() });
  }
  if (kind === 'sign') return json(200, { signedURL: `/object/public/${key}` });
  return json(404, { statusCode: '404', error: 'not_found', message: 'Fichier disponible seulement dans cet onglet en mode démo' });
}

// ------------------------------------------------------------------ routes /api de l'appli

/** Invitation d'un compte de gestion (équivalent démo de /api/equipe/inviter). */
export async function demoInvite(token: string | undefined, input: { club_id: string; display_name: string; email: string; role_id: string; password: string }) {
  const claims = readToken(token);
  if (!claims.sub) throw new Error('Non connecté');
  const ctx = await asCaller(claims, async (tx) => (await tx.query<{ c: { memberships: { club_id: string; role: { permissions: string[] } }[] } }>('select public.my_context() as c')).rows[0].c, false);
  if (!ctx.memberships.some((m) => m.club_id === input.club_id && m.role.permissions.includes('equipe'))) throw new Error('Permission refusée');
  const name = input.display_name.trim(); const email = input.email.trim().toLowerCase();
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) throw new Error('Nom et e-mail valides requis');
  const db = await demoDb();
  return durable(db, async (tx) => {
    const role = (await tx.query('select id from public.roles where club_id = $1 and id = $2', [input.club_id, input.role_id])).rows[0];
    if (!role) throw new Error('Rôle inconnu');
    const existing = (await tx.query<{ id: string }>('select id from public.profiles where lower(email) = $1 limit 1', [email])).rows[0];
    let profileId = existing?.id;
    if (!profileId) {
      if ((input.password ?? '').length < 8) throw new Error('Mot de passe provisoire : 8 caractères minimum');
      const uid = (await tx.query<{ id: string }>(
        `insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
         values (gen_random_uuid(), 'authenticated', 'authenticated', $1, extensions.crypt($2, extensions.gen_salt('bf')), now(), $3, now(), now())
         on conflict (email) do update set updated_at = now() returning id`, [email, input.password, JSON.stringify({ display_name: name })])).rows[0].id;
      profileId = (await tx.query<{ id: string }>('insert into public.profiles (auth_user_id, display_name, email) values ($1, $2, $3) returning id', [uid, name, email])).rows[0].id;
    }
    try {
      const m = (await tx.query<{ id: string }>('insert into public.memberships (club_id, profile_id, role_id, display_name) values ($1, $2, $3, $4) returning id',
        [input.club_id, profileId, input.role_id, name])).rows[0];
      return { status: 'ok', membership_id: m.id, account_existed: !!existing };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/memberships_club_name_uq/.test(msg)) throw new Error(`Le prénom « ${name} » est déjà utilisé dans l'équipe : ajoutez une initiale.`);
      if (/memberships_club_id_profile_id_key/.test(msg)) throw new Error("Cette personne fait déjà partie de l'équipe.");
      throw e;
    }
  });
}
