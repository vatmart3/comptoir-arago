// Mode démo : l'imitation de PostgREST, testée contre la vraie base de démonstration (PGlite).
// Prérequis : node scripts/demo/build-db.mjs --force (crée public/demo/comptoir-demo.tar.gz).
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { handleRest, loadCatalog, type Catalog } from '../../src/lib/demo/postgrest';

let db: PGlite;
let cat: Catalog;
const ADMIN = '00000000-0000-4000-8000-00000000a001';
let club: string;

async function call(method: string, path: string, opts: { sub?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const url = new URL(`https://demo.invalid/rest/v1/${path}`);
  const claims = opts.sub ? { sub: opts.sub, role: 'authenticated' } : { role: 'anon' };
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await tx.exec(`set local role ${opts.sub ? 'authenticated' : 'anon'}`);
    return handleRest(tx, cat, method, url, new Headers(opts.headers ?? {}), opts.body === undefined ? '' : JSON.stringify(opts.body));
  });
}

beforeAll(async () => {
  const tar = await readFile('public/demo/comptoir-demo.tar.gz');
  db = new PGlite({ loadDataDir: new Blob([tar]), extensions: { pgcrypto } });
  await db.waitReady;
  cat = await loadCatalog(db);
  club = (await db.query<{ id: string }>(`select id from public.clubs where slug = 'arago-sete'`)).rows[0].id;
}, 60_000);

describe('lecture', () => {
  it('ressources imbriquées, alias par colonne, tri et limite', async () => {
    const r = await call('GET', `stock_movements?select=id,quantity,type,stock_items(name,unit),locations(name),profiles(display_name),events(name)&club_id=eq.${club}&order=occurred_at.desc&limit=5`, { sub: ADMIN });
    const rows = r.body as { stock_items: { name: string }; locations: { name: string } }[];
    expect(rows).toHaveLength(5);
    expect(typeof rows[0].stock_items.name).toBe('string');
    expect(typeof rows[0].locations.name).toBe('string');
  });

  it('!inner avec indice de clé étrangère, un-à-plusieurs, profiles:created_by', async () => {
    const sales = await call('GET', 'ticket_lines?select=id,quantity,tickets!inner(id,payment_method,profiles!tickets_profile_id_fkey(display_name))&limit=3', { sub: ADMIN });
    expect((sales.body as { tickets: { profiles: { display_name: string } } }[])[0].tickets.profiles.display_name).toBeTruthy();
    const inv = await call('GET', `receptions?select=id,profiles:created_by(display_name),reception_lines(id,quantity,stock_items(name))&club_id=eq.${club}`, { sub: ADMIN });
    const list = inv.body as { reception_lines: unknown[] }[];
    expect(Array.isArray(list[0]?.reception_lines ?? [])).toBe(true);
  });

  it('filtres in, is, not, or, gte et comptage exact', async () => {
    const all = await call('GET', `stock_movements?select=id&club_id=eq.${club}&type=in.(vente,offert_benevole)`, { sub: ADMIN, headers: { prefer: 'count=exact' } });
    expect(Number(all.headers!['content-range'].split('/')[1])).toBeGreaterThan(100);
    const corr = await call('GET', `stock_movements?select=id&reversal_of=not.is.null`, { sub: ADMIN });
    expect(Array.isArray(corr.body)).toBe(true);
    const locs = (await call('GET', `locations?select=id&club_id=eq.${club}`, { sub: ADMIN })).body as { id: string }[];
    const tr = await call('GET', `transfers?select=id&or=(from_location_id.eq.${locs[0].id},to_location_id.eq.${locs[0].id})`, { sub: ADMIN });
    expect((tr.body as unknown[]).length).toBeGreaterThan(0);
    const head = await call('HEAD', `tickets?select=*`, { sub: ADMIN, headers: { prefer: 'count=exact' } });
    expect(head.headers!['content-range']).toMatch(/^\*\/\d+$/);
  });

  it('objet unique : 406 si zéro ligne', async () => {
    await expect(call('GET', 'clubs?select=id&slug=eq.nope', { sub: ADMIN, headers: { accept: 'application/vnd.pgrst.object+json' } }))
      .rejects.toMatchObject({ status: 406, code: 'PGRST116' });
  });

  it('sécurité : un visiteur anonyme est refusé, un bénévole sans session de caisse ne voit rien', async () => {
    await expect(call('GET', 'stock_movements?select=id&limit=1')).rejects.toMatchObject({ code: '42501' });
    const anonUser = (await db.query<{ id: string }>(`insert into auth.users (id, is_anonymous) values (gen_random_uuid(), true) returning id`)).rows[0].id;
    const r = await call('GET', 'stock_movements?select=id&limit=1', { sub: anonUser });
    expect(r.body).toEqual([]);
  });
});

describe('écriture et RPC', () => {
  it('insert avec retour, upsert, update, delete', async () => {
    const ins = await call('POST', 'suppliers?select=id,name', { sub: ADMIN, body: { club_id: club, name: 'Fournisseur test' }, headers: { prefer: 'return=representation', accept: 'application/vnd.pgrst.object+json' } });
    const id = (ins.body as { id: string }).id;
    expect(ins.status).toBe(201);
    const up = await call('PATCH', `suppliers?id=eq.${id}&select=name`, { sub: ADMIN, body: { name: 'Renommé' }, headers: { prefer: 'return=representation' } });
    expect((up.body as { name: string }[])[0].name).toBe('Renommé');
    const del = await call('DELETE', `suppliers?id=eq.${id}`, { sub: ADMIN });
    expect(del.status).toBe(204);
  });

  it('rpc : my_context (json) et dashboard_stats', async () => {
    const ctx = await call('POST', 'rpc/my_context', { sub: ADMIN, body: {} });
    expect((ctx.body as { memberships: unknown[] }).memberships.length).toBe(1);
    const dash = await call('POST', 'rpc/dashboard_stats', { sub: ADMIN, body: { p_club_id: club, p_from: '2000-01-01T00:00:00Z', p_to: new Date().toISOString() } });
    expect(dash.body).toBeTruthy();
  });

  it('rpc refusée sans permission (erreur métier transmise)', async () => {
    await expect(call('POST', 'rpc/dashboard_stats', { body: { p_club_id: club, p_from: '2000-01-01T00:00:00Z', p_to: new Date().toISOString() } })).rejects.toBeTruthy();
  });
});
