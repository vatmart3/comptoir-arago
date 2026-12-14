// Parcours étape 10 : appli installable et usage sur téléphone, sur un build de PRODUCTION
// (le service worker ne s'enregistre qu'en production) :
//   manifeste + icônes, service worker actif, caisse RECHARGÉE sans réseau, ventes hors ligne
//   resynchronisées, notification push reçue par le service worker, écrans de gestion sans
//   débordement horizontal sur un petit téléphone.
// Prérequis : base fraîche, `next build` puis `next start` sur BASE_URL (par défaut :3100).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
import pg from 'pg';

const BASE = process.env.BASE_URL ?? 'http://localhost:3100';
const SHOTS = process.env.SHOTS ?? '/tmp/claude-0/s/092921044202/scratchpad/shots';
const db = new pg.Client({ host: '127.0.0.1', user: 'postgres', password: 'postgres', database: 'comptoir' });
await db.connect();
const q = async (sql, args) => (await db.query(sql, args)).rows;
const log = (...a) => console.log('✓', ...a);
const fail = (m) => { console.error('✗', m); process.exitCode = 1; };
const check = (cond, ok, ko) => (cond ? log(ok) : fail(ko ?? ok));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(300); } }

// --- Préparation : soirée ouverte, Caisse 1 sur le Comptoir 1 avec des canettes
const [club] = await q(`select id from clubs where slug = 'arago-sete'`);
const [resp] = await q(`select p.id from profiles p where p.display_name = 'Sandrine'`);
const [loc1] = await q(`select id from locations where club_id = $1 and name = 'Comptoir 1'`, [club.id]);
const [reserve] = await q(`select id from locations where club_id = $1 and kind = 'reserve'`, [club.id]);
const [ev] = await q(`select id from events where club_id = $1 and status = 'prevue' order by starts_at limit 1`, [club.id]);
await q(`select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-00000000a002', 'role', 'authenticated')::text, false)`);
const regs = await q(`select id from registers where club_id = $1 and name = 'Caisse 1'`, [club.id]);
await q(`select public.open_event($1, $2::jsonb)`, [ev.id, JSON.stringify(regs.map((r) => ({ register_id: r.id, opening_float: 100 })))]);
const [soda] = await q(`select id from stock_items where club_id = $1 and name = 'Canette soda 33 cl'`, [club.id]);
await q(`select app.do_transfer($1::jsonb, $2, $3)`, [JSON.stringify({
  from_location_id: reserve.id, to_location_id: loc1.id, event_id: ev.id, note: 'Test PWA', lines: [{ stock_item_id: soda.id, quantity: 24 }],
}), club.id, resp.id]);
const [rs] = await q(`select rs.id, rs.join_token from register_sessions rs where rs.event_id = $1`, [ev.id]);
const soldCount = async () => Number((await q(`select count(*) c from tickets where register_session_id = $1`, [rs.id]))[0].c);

// nouveau mode sans tête : seul à gérer les notifications
const browser = await chromium.launch({ channel: 'chromium' });
try {
  // ------------------------------------------------------------ manifeste et icônes
  const api = await browser.newContext();
  const man = await (await api.request.get(`${BASE}/manifest.webmanifest`)).json();
  check(man.short_name === 'COMPTOIR' && man.display === 'standalone' && man.start_url === '/', 'manifeste : COMPTOIR, plein écran (standalone)');
  check(man.icons.some((i) => i.purpose === 'maskable') && man.icons.some((i) => i.sizes === '512x512'), 'icônes 192 / 512 + maskable');
  for (const i of [...man.icons.map((x) => x.src), '/apple-icon.png', '/icons/badge-96.png']) {
    const r = await api.request.get(`${BASE}${i}`);
    if (!r.ok() || r.headers()['content-type'] !== 'image/png') fail(`icône ${i} : ${r.status()}`);
  }
  log('toutes les icônes répondent (PNG)');
  const sw = await api.request.get(`${BASE}/sw.js`);
  check(sw.ok() && /no-cache/.test(sw.headers()['cache-control'] ?? ''), 'service worker servi sans cache HTTP (mises à jour immédiates)');
  await api.close();

  // ------------------------------------------------------------ caisse sur téléphone, sans réseau
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  const p = await phone.newPage();
  await p.goto(`${BASE}/rejoindre/${rs.join_token}`);
  await p.getByLabel('Prénom').fill('Chloé');
  await p.getByRole('button', { name: 'Continuer' }).click();
  for (const d of '1234') await p.getByRole('button', { name: d, exact: true }).click();
  await p.waitForURL('**/caisse', { timeout: 15000 });
  const sodaBtn = () => p.getByRole('button', { name: /^Canette soda 33 cl,/ });
  await sodaBtn().waitFor({ timeout: 15000 });
  const controlled = await until(() => p.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration('/');
    return !!reg?.active;
  }), 10000);
  check(controlled, 'service worker installé et actif');
  await p.reload();                              // la page est désormais servie par le service worker
  await sodaBtn().waitFor({ timeout: 15000 });
  check(await p.evaluate(() => !!navigator.serviceWorker.controller), 'la caisse est contrôlée par le service worker');

  await phone.setOffline(true);
  await p.reload();
  await sodaBtn().waitFor({ timeout: 15000 });
  log('sans réseau : la caisse se recharge et affiche les produits');
  check(await p.evaluate(() => document.styleSheets.length > 0 && [...document.styleSheets].every((s) => { try { return s.cssRules.length > 0; } catch { return false; } })),
    'sans réseau : la feuille de style vient du cache (mise en page intacte)');
  await p.getByText('hors ligne').waitFor({ timeout: 8000 });
  const before = await soldCount();
  for (let i = 0; i < 2; i++) {
    await sodaBtn().click();
    await p.getByRole('button', { name: 'CB', exact: true }).click();
    await p.getByRole('button', { name: 'Paiement CB accepté' }).click();
    await p.getByText('CB OK').waitFor({ state: 'detached' });
  }
  await p.getByText(/2 (tickets )?en attente/).waitFor({ timeout: 8000 });
  await p.screenshot({ path: `${SHOTS}/step10-caisse-hors-ligne.png` });
  check(await soldCount() === before, 'ventes gardées sur le téléphone (indicateur « 2 en attente »)');
  await phone.setOffline(false);
  await p.getByText('en ligne').waitFor({ timeout: 25000 });
  check(await until(async () => (await soldCount()) === before + 2), 'retour du réseau : les 2 ventes sont synchronisées');

  // ------------------------------------------------------------ notification push (via le protocole du navigateur)
  await phone.grantPermissions(['notifications'], { origin: BASE });
  const cdp = await phone.newCDPSession(p);
  await cdp.send('ServiceWorker.enable');
  const regId = await new Promise((resolve) => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const r = registrations.find((x) => x.scopeURL.startsWith(BASE));
      if (r) resolve(r.registrationId);
    });
  });
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: BASE, registrationId: regId,
    data: JSON.stringify({ title: 'Il manque Chips', body: 'Comptoir 1 demande 12.', url: '/gestion/transferts', tag: 'restock-test' }),
  });
  const notes = await until(() => p.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const n = await reg.getNotifications();
    return n.map((x) => `${x.title} | ${x.body} | ${x.data?.url}`);
  }).then((n) => (n.length ? n : null)), 8000);
  check(notes?.[0] === 'Il manque Chips | Comptoir 1 demande 12. | /gestion/transferts', `notification affichée : ${notes?.[0]}`);
  await phone.close();

  // ------------------------------------------------------------ gestion sur un petit téléphone
  const small = await browser.newContext({ ...devices['iPhone SE'] });
  await small.grantPermissions(['notifications'], { origin: BASE });
  const r = await small.newPage();
  await r.goto(`${BASE}/connexion`);
  await r.getByLabel('E-mail').fill('resp@comptoir.demo');
  await r.getByLabel('Mot de passe').fill('comptoir-demo');
  await r.getByRole('button', { name: 'Se connecter' }).click();
  await r.waitForURL('**/gestion');
  const pages = ['/gestion', '/gestion/soirees', `/gestion/soirees/${ev.id}`, '/gestion/stock', '/gestion/transferts', '/gestion/receptions',
    '/gestion/commande', '/gestion/inventaire', '/gestion/journal'];
  const over = [];
  for (const path of pages) {
    await r.goto(`${BASE}${path}`);
    await r.waitForLoadState('networkidle');
    await r.waitForTimeout(600);
    const w = await r.evaluate(() => document.documentElement.scrollWidth);
    if (w > 375) over.push(`${path} (${w}px)`);
  }
  check(!over.length, `iPhone SE (375 px) : aucun débordement horizontal sur ${pages.length} écrans de gestion`, `débordement : ${over.join(', ')}`);
  await r.goto(`${BASE}/gestion`);
  await r.getByRole('button', { name: 'Ouvrir le menu' }).click();
  check(await r.getByRole('button', { name: 'Recevoir les alertes sur cet appareil' }).isVisible(), 'menu : « Recevoir les alertes sur cet appareil » pour la responsable');
  await r.screenshot({ path: `${SHOTS}/step10-menu-telephone.png` });
  await small.close();
} catch (e) {
  fail(e.stack ?? String(e));
} finally {
  await browser.close();
  await db.end();
}
