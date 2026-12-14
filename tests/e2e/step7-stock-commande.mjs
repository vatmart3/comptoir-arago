// Parcours étape 7 : vue du stock (alertes, DLC, autonomie, « déclarer périmé »), réappro prérempli,
// liste de commande (quantités, WhatsApp, message, PDF) et notifications (Web Push vers un faux service de push local).
// Prérequis : base fraîche, `next dev` sur BASE_URL avec des clés VAPID dans .env.local, lancé avec
// NODE_EXTRA_CA_CERTS=<PUSH_TLS_DIR>/cert.pem (certificat du faux service de push, en HTTPS comme les vrais).
import { createRequire } from 'node:module';
import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import https from 'node:https';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
import pg from 'pg';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SHOTS = process.env.SHOTS ?? '/tmp/claude-0/s/092921044202/scratchpad/shots';
const env = Object.fromEntries(readFileSync(new URL('../../.env.local', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const db = new pg.Client({ host: '127.0.0.1', user: 'postgres', password: 'postgres', database: 'comptoir' });
await db.connect();
const q = async (sql, args) => (await db.query(sql, args)).rows;
const log = (...a) => console.log('✓', ...a);
const fail = (m) => { console.error('✗', m); process.exitCode = 1; };
const check = (cond, ok, ko) => (cond ? log(ok) : fail(ko ?? ok));

async function login(ctx, email) {
  const p = await ctx.newPage();
  await p.goto(`${BASE}/connexion`);
  await p.getByLabel('E-mail').fill(email);
  await p.getByLabel('Mot de passe').fill('comptoir-demo');
  await p.getByRole('button', { name: 'Se connecter' }).click();
  await p.waitForURL('**/gestion');
  return p;
}
async function token(email) {
  const r = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'comptoir-demo' }) });
  return (await r.json()).access_token;
}
const notify = (tok, body) => fetch(`${BASE}/api/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) });

// Faux service de push : reçoit ce que le serveur envoie au navigateur
const received = [];
const TLS = process.env.PUSH_TLS_DIR ?? '/tmp/claude-0/s/092921044202/scratchpad/pushtls';
const pushServer = https.createServer({ key: readFileSync(`${TLS}/key.pem`), cert: readFileSync(`${TLS}/cert.pem`) }, (req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => { received.push({ url: req.url, headers: req.headers, size: Buffer.concat(chunks).length }); res.statusCode = req.url.includes('gone') ? 410 : 201; res.end(); });
}).listen(4999);

const browser = await chromium.launch();
try {
  const [club] = await q(`select id from clubs where slug = 'arago-sete'`);
  const C = club.id;
  const level = async (loc, item) => Number((await q(
    `select coalesce(sum(m.quantity), 0) q from stock_movements m join locations l on l.id = m.location_id join stock_items si on si.id = m.stock_item_id
     where m.club_id = $1 and l.name = $2 and si.name = $3`, [C, loc, item]))[0].q);

  // 1) Stock
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const r = await login(ctx, 'resp@comptoir.demo');
  await r.goto(`${BASE}/gestion/stock`);
  await r.getByRole('heading', { name: 'À traiter' }).waitFor();
  await r.getByText('Canette soda 33 cl', { exact: true }).first().waitFor();
  const [{ v }] = await q(`select round(sum(greatest(sl.quantity, 0) * si.avg_cost), 2) v from stock_levels sl join stock_items si on si.id = sl.stock_item_id where sl.club_id = $1`, [C]);
  const shown = await r.locator('main').getByText(/^[\d\s]+,\d\d\s€$/).first().innerText();
  check(Number(shown.replace(/[^\d,]/g, '').replace(',', '.')) === Number(v), `valeur du stock au CMP : ${shown}`);
  check(await r.getByText(/Pâte à crêpe.*périmé depuis/).isVisible(), 'lot de pâte à crêpe périmé signalé (DLC estimée « premier entré, premier sorti »)');
  check(await r.getByText(/Saucisse.*en réserve : 18 pour un seuil de 30/).isVisible(), 'saucisses sous le seuil de la réserve');
  check(await r.getByText(/Canette soda 33 cl.*à Comptoir 1 : 0/).count() === 0, 'pas d’alerte sur les comptoirs vides hors soirée');
  check(await r.getByText(/Saucisse.*environ 0,3 match d'autonomie/).isVisible(), 'autonomie calculée : saucisses pour 0,3 match');
  await r.screenshot({ path: `${SHOTS}/50-stock.png`, fullPage: true });
  await r.getByRole('button', { name: 'Déclarer périmé' }).click();
  const pate = await level('Réserve', 'Pâte à crêpe');
  check(await r.getByLabel('Quantité jetée (portion)').inputValue() === String(pate), `quantité proposée : tout le lot (${pate} portions)`);
  await r.getByRole('button', { name: 'Sortir du stock' }).click();
  await r.getByRole('dialog').waitFor({ state: 'detached' });
  const [mv] = await q(`select m.quantity, m.type from stock_movements m join stock_items si on si.id = m.stock_item_id where si.name = 'Pâte à crêpe' and si.club_id = $1 order by m.created_at desc limit 1`, [C]);
  check(mv.type === 'perime' && Number(mv.quantity) === -pate, 'mouvement « périmé » enregistré, la pâte passe en rupture');
  await r.getByText(/Pâte à crêpe.*rupture dans tout le club/).waitFor();
  log('la page se met à jour : rupture de pâte à crêpe à traiter');

  // 2) Réappro prérempli depuis un lien
  await q(`update stock_item_locations s set par_level = 48 from stock_items si, locations l
           where si.id = s.stock_item_id and si.name = 'Canette soda 33 cl' and l.id = s.location_id and l.name = 'Comptoir 1' and l.club_id = $1`, [C]);
  const [{ id: c1 }] = await q(`select id from locations where club_id = $1 and name = 'Comptoir 1'`, [C]);
  const [{ id: soda }] = await q(`select id from stock_items where club_id = $1 and name = 'Canette soda 33 cl'`, [C]);
  await r.goto(`${BASE}/gestion/transferts?vers=${c1}&article=${soda}`);
  await r.getByRole('dialog', { name: 'Nouveau transfert' }).waitFor();
  await r.waitForFunction(() => document.querySelector('[aria-label="Quantité 1"]')?.value === '48');
  check(await r.getByLabel('Vers', { exact: true }).inputValue() === c1, 'lien « Réapprovisionner » : transfert réserve → comptoir 1, 48 canettes (niveau cible)');
  await r.keyboard.press('Escape');

  // 3) Liste de commande
  await r.goto(`${BASE}/gestion/commande`);
  await r.getByRole('heading', { name: 'Boulangerie' }).waitFor();
  check(await r.getByRole('heading', { name: 'Pâte à crêpe' }).count() === 0 && await r.getByLabel('Quantité Pâte à crêpe').count() === 1, 'la pâte à crêpe en rupture est dans la commande');
  const pain = Number(await r.getByLabel('Quantité Pain à hot-dog').inputValue());
  // stock 52, 70,7/match × 2 + seuil 30 = 171,4 → manque 119,4 → 12 paquets de 10
  check(pain === 12, `pains à hot-dog : ${pain} paquets de 10 (pour 2 matchs + seuil)`);
  await r.getByLabel('Nombre de matchs à couvrir').fill('3');
  const pain3 = Number(await r.getByLabel('Quantité Pain à hot-dog').inputValue());
  check(pain3 === 19, `couvrir 3 matchs : ${pain3} paquets`);
  await r.getByLabel('Nombre de matchs à couvrir').fill('2');
  await r.getByLabel('Quantité Pain à hot-dog').fill('10');
  const boul = r.locator('section', { has: r.getByRole('heading', { name: 'Boulangerie' }) });
  check((await boul.locator('tfoot').innerText()).includes('15,00'), 'quantité modifiée : total Boulangerie 15,00 €');
  const href = await boul.getByRole('link', { name: 'Envoyer par WhatsApp' }).getAttribute('href');
  const text = decodeURIComponent(href.split('text=')[1]);
  check(href.startsWith('https://wa.me/33467000004?') && text.includes('Bonjour Marc,') && text.includes('- Pain à hot-dog : 10 × Paquet de 10') && text.includes('match du samedi 19 décembre'),
    'lien WhatsApp vers le 04 67 00 00 04 avec le message prêt');
  const cash = r.locator('section', { has: r.getByRole('heading', { name: 'Cash & carry' }) });
  await cash.getByLabel('Commander Sucre').uncheck();
  await cash.getByRole('button', { name: 'Copier le message' }).click();
  const clip = await r.evaluate(() => navigator.clipboard.readText());
  check(!clip.includes('Sucre') && clip.includes('Saucisse'), 'article décoché retiré du message copié');
  const [dl] = await Promise.all([r.waitForEvent('download'), r.getByRole('button', { name: 'Tout en PDF' }).click()]);
  const pdf = readFileSync(await dl.path());
  check(pdf.subarray(0, 4).toString() === '%PDF' && pdf.length > 3000, `PDF de commande (${Math.round(pdf.length / 1024)} Ko, ${dl.suggestedFilename()})`);
  await r.screenshot({ path: `${SHOTS}/51-commande.png`, fullPage: true });

  // 4) Notifications
  check((await notify(null, { kind: 'order_list', club_id: C })).status === 401, 'notification refusée sans session');
  const respTok = await token('resp@comptoir.demo');
  const [sandrine] = await q(`select m.profile_id from memberships m where m.club_id = $1 and m.display_name = 'Sandrine'`, [C]);
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const key = ecdh.getPublicKey().toString('base64url'), auth = randomBytes(16).toString('base64url');
  await q(`insert into push_subscriptions (profile_id, endpoint, p256dh, auth) values ($1, 'https://127.0.0.1:4999/push/tel-sandrine', $2, $3), ($1, 'https://127.0.0.1:4999/push/gone', $2, $3)`, [sandrine.profile_id, key, auth]);
  const reqId = crypto.randomUUID();
  await q(`select set_config('request.jwt.claims', $1, false), set_config('role', 'authenticated', false)`, [JSON.stringify({ sub: '00000000-0000-4000-8000-00000000a002', role: 'authenticated' })]);
  await q(`select public.create_restock_request($1::jsonb)`, [JSON.stringify({ id: reqId, location_id: c1, stock_item_id: soda, quantity: 24 })]);
  await q(`reset role; select set_config('request.jwt.claims', '', false)`);
  const res1 = await (await notify(respTok, { kind: 'restock', request_id: reqId })).json();
  if (process.env.DEBUG) console.log(JSON.stringify(res1), received);
  const hit = received.find((x) => x.url === '/push/tel-sandrine');
  check(res1.sent.push === 1 && hit && hit.headers['content-encoding'] === 'aes128gcm' && /^vapid t=/.test(hit.headers.authorization ?? ''),
    'push « Il manque » chiffré et signé (VAPID) reçu par le téléphone de Sandrine');
  const [gone] = await q(`select count(*) c from push_subscriptions where endpoint like '%/gone'`);
  check(Number(gone.c) === 0, 'abonnement expiré (410) supprimé automatiquement');
  check(res1.skipped.some((s) => s.includes('e-mail non configuré')), 'e-mail ignoré proprement sans clé Resend');
  const res2 = await (await notify(respTok, { kind: 'restock', request_id: reqId })).json();
  check(res2.sent.push === 0 && /déjà notifiée/.test(res2.skipped), 'une demande ne notifie qu’une fois');
  // rôle sans « commandes » : refusé
  await q(`update roles set permissions = array_remove(permissions, 'commandes') where id = (select role_id from memberships where club_id = $1 and display_name = 'Sandrine')`, [C]);
  check((await notify(respTok, { kind: 'order_list', club_id: C, items: 3, total: 40 })).status === 403, 'liste de commande : réservé au rôle « commandes »');
  await q(`update roles set permissions = array_append(permissions, 'commandes') where id = (select role_id from memberships where club_id = $1 and display_name = 'Sandrine')`, [C]);
} catch (e) {
  fail(e.stack ?? e.message);
} finally {
  await browser.close();
  await db.end();
  pushServer.close();
}
