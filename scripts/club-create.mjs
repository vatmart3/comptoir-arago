#!/usr/bin/env node
// Crée un nouveau club (catalogue de départ, lieux, rôles, réglages) et son premier administrateur.
//
//   npm run club:create -- --nom "Arago de Sète" --court "Arago" --slug arago-sete --ville "Sète" \
//     --couleurs "#0B3D91,#FFFFFF,#F2C230" --admin-email bureau@club.fr --admin-nom "Marie" [--admin-mdp "..."] [--pin 1234]
//
// Variables lues (dans .env.local ou l'environnement) :
//   DATABASE_URL               connexion Postgres directe (Supabase : Project Settings > Database > Connection string)
//   NEXT_PUBLIC_SUPABASE_URL   URL du projet
//   SUPABASE_SERVICE_ROLE_KEY  clé service_role (création du compte de connexion)
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const HELP = `Usage : npm run club:create -- --nom <nom> --court <nom court> --slug <slug> --admin-email <email> --admin-nom <prénom>
Options : --ville <ville>  --couleurs "#principale,#secondaire,#accent"  --admin-mdp <mot de passe>  --pin <4 chiffres>`;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.help = true;
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
      else out[a.slice(2)] = argv[++i];
    }
  }
  return out;
}

function fail(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

const args = parseArgs(process.argv.slice(2));
if (args.help) { console.log(HELP); process.exit(0); }

const name = args.nom?.trim();
const short = args.court?.trim() || name;
const slug = args.slug?.trim();
const city = args.ville?.trim() || null;
const email = args['admin-email']?.trim().toLowerCase();
const adminName = args['admin-nom']?.trim();
const pin = args.pin?.trim() || null;
const colors = (args.couleurs || '').split(',').map((c) => c.trim()).filter(Boolean);

if (!name || !slug || !email || !adminName) fail(`Il manque des informations.\n${HELP}`);
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) fail('Le slug ne doit contenir que des minuscules, des chiffres et des tirets (ex. arago-sete).');
if (!/^\S+@\S+\.\S+$/.test(email)) fail(`Adresse e-mail invalide : ${email}`);
if (pin && !/^\d{4}$/.test(pin)) fail('Le code PIN doit faire 4 chiffres.');
if (colors.length && (colors.length !== 3 || !colors.every((c) => /^#[0-9a-fA-F]{6}$/.test(c))))
  fail('--couleurs attend trois couleurs au format #RRGGBB, séparées par des virgules.');

const { DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!DATABASE_URL) fail('DATABASE_URL manque (chaîne de connexion Postgres du projet Supabase).');
if (!NEXT_PUBLIC_SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) fail('NEXT_PUBLIC_SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont nécessaires.');

const password = args['admin-mdp'] || randomBytes(9).toString('base64url');
if (password.length < 8) fail('Le mot de passe doit faire au moins 8 caractères.');

const db = new pg.Client({ connectionString: DATABASE_URL });
await db.connect();

try {
  const { rows: taken } = await db.query('select name from public.clubs where slug = $1', [slug]);
  if (taken.length) fail(`Le slug « ${slug} » est déjà utilisé par « ${taken[0].name} ».`);

  // 1. Le compte de connexion (réutilisé s'il existe déjà, par ex. pour un admin MJAGENCY de plusieurs clubs)
  let authId;
  let accountExisted = false;
  const { rows: existing } = await db.query('select id from auth.users where lower(email) = $1 limit 1', [email]);
  if (existing.length) {
    authId = existing[0].id;
    accountExisted = true;
  } else {
    const admin = createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data, error } = await admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { display_name: adminName },
    });
    if (error) fail(`Création du compte impossible : ${error.message}`);
    authId = data.user.id;
  }

  // 2. Le club, son profil admin et l'adhésion, en une seule transaction
  await db.query('begin');
  const [primary, secondary, accent] = colors.length ? colors : [null, null, null];
  const { rows: [{ club }] } = await db.query(
    `select app.bootstrap_club($1, $2, $3, $4,
       coalesce($5, '#0B3D91'), coalesce($6, '#FFFFFF'), coalesce($7, '#F2C230')) as club`,
    [name, short, slug, city, primary, secondary, accent],
  );
  const { rows: [{ id: profileId }] } = await db.query(
    `insert into public.profiles (auth_user_id, display_name, email) values ($1, $2, $3)
     on conflict (auth_user_id) do update set display_name = public.profiles.display_name
     returning id`,
    [authId, adminName, email],
  );
  await db.query('select app.add_member($1, $2, $3, $4, $5)', [club, profileId, 'Admin', adminName, pin]);
  await db.query('commit');

  console.log(`\n✓ Club « ${name} » créé (slug ${slug}).`);
  console.log(`  Administrateur : ${adminName} <${email}>`);
  if (accountExisted) console.log('  Compte existant réutilisé : son mot de passe ne change pas.');
  else console.log(`  Mot de passe provisoire : ${password}  (à changer à la première connexion)`);
  if (pin) console.log(`  PIN caisse : ${pin}`);
  console.log('\n  Étapes suivantes : se connecter sur /connexion, puis Gestion > Réglages (logo, couleurs, lieux, fournisseurs)');
  console.log('  et Gestion > Catalogue pour ajuster les prix. Les bénévoles se créent dans Gestion > Équipe.\n');
} catch (e) {
  await db.query('rollback').catch(() => {});
  fail(e.message);
} finally {
  await db.end();
}
