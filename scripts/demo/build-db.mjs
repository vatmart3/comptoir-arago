#!/usr/bin/env node
// Construit la base de démonstration (PGlite) : migrations + seed, puis l'archive chargée par le
// navigateur en mode démo, et copie les fichiers de PGlite dans public/demo.
//   node scripts/demo/build-db.mjs [--force]
// Sans --force, ne fait rien si un projet Supabase est configuré (NEXT_PUBLIC_SUPABASE_URL).
import { readFile, readdir, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'public/demo');
const force = process.argv.includes('--force');

if (!force && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_DEMO !== '1') {
  console.log('demo: projet Supabase configuré, base de démonstration non construite');
  process.exit(0);
}

const t0 = Date.now();
const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`set timezone = 'UTC'`);
const run = async (file) => {
  const sql = await readFile(file, 'utf8');
  try { await db.exec(sql); } catch (e) { throw new Error(`${path.basename(file)} : ${e.message}`); }
};
await run(path.join(ROOT, 'scripts/demo/bootstrap.sql'));
const migDir = path.join(ROOT, 'supabase/migrations');
for (const f of (await readdir(migDir)).filter((f) => f.endsWith('.sql')).sort()) await run(path.join(migDir, f));
await run(path.join(ROOT, 'supabase/seed.sql'));
await db.exec('vacuum analyze');
const { rows: [c] } = await db.query(`select (select count(*) from public.tickets) tickets, (select count(*) from public.stock_movements) mvts`);

await mkdir(OUT, { recursive: true });
const dump = await db.dumpDataDir('gzip');
await writeFile(path.join(OUT, 'comptoir-demo.tar.gz'), Buffer.from(await dump.arrayBuffer()));
await db.close();

const require = createRequire(import.meta.url);
const dist = path.dirname(require.resolve('@electric-sql/pglite'));
for (const f of ['pglite.wasm', 'pglite.data', 'initdb.wasm', 'pgcrypto.tar.gz']) await copyFile(path.join(dist, f), path.join(OUT, f));
await writeFile(path.join(OUT, 'version.json'), JSON.stringify({ built_at: new Date().toISOString() }));
console.log(`demo: base construite en ${((Date.now() - t0) / 1000).toFixed(1)} s (${c.tickets} tickets, ${c.mvts} mouvements), archive ${(dump.size / 1e6).toFixed(1)} Mo`);
