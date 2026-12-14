// Parcours étape 2 : connexion bureau, QR + PIN bénévole, tablette.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
import pg from 'pg';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SHOTS = process.env.SHOTS ?? '/tmp/claude-0/s/092921044202/scratchpad/shots';
const db = new pg.Pool({ host: '127.0.0.1', user: 'postgres', password: 'postgres', database: 'comptoir' });
const log = (...a) => console.log('✓', ...a);
const fail = (m) => { console.error('✗', m); process.exitCode = 1; };

const browser = await chromium.launch();
try {
  // 1) Accueil + connexion bureau
  const desk = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await desk.goto(BASE + '/');
  await desk.getByText('Espace bureau').waitFor();
  await desk.screenshot({ path: `${SHOTS}/01-accueil-desktop.png` });
  await desk.goto(BASE + '/connexion');
  await desk.getByLabel('E-mail').fill('resp@comptoir.demo');
  await desk.getByLabel('Mot de passe').fill('mauvais');
  await desk.getByRole('button', { name: 'Se connecter' }).click();
  await desk.getByText('E-mail ou mot de passe incorrect.').waitFor();
  log('mauvais mot de passe refusé');
  await desk.getByLabel('Mot de passe').fill('comptoir-demo');
  await desk.getByRole('button', { name: 'Se connecter' }).click();
  await desk.waitForURL('**/gestion');
  await desk.getByRole('link', { name: 'Soirées' }).first().waitFor();
  const navText = await desk.locator('aside nav').innerText();
  if (navText.includes('Équipe')) fail('le responsable ne devrait pas voir Équipe');
  else log('responsable connecté, menu filtré par permissions');
  await desk.screenshot({ path: `${SHOTS}/02-gestion-resp.png` });

  // ouvrir la soirée à venir (via SQL pour cette étape : l'écran d'ouverture arrive à l'étape 4)
  await db.query(`select set_config('request.jwt.claims', '{}', false)`);
  const { rows: [ev] } = await db.query(`select id, club_id from events where status in ('prevue','ouverte') order by starts_at limit 1`);
  await db.query(`update events set status = 'ouverte', opened_at = now() where id = $1`, [ev.id]);
  await db.query(`insert into register_sessions (club_id, event_id, register_id, location_id, opening_float)
                  select club_id, $1, id, location_id, 100 from registers where club_id = $2 on conflict do nothing`, [ev.id, ev.club_id]);
  const { rows: [rs] } = await db.query(`select rs.join_token from register_sessions rs join registers r on r.id = rs.register_id where rs.event_id = $1 and r.name = 'Caisse 2'`, [ev.id]);

  // 2) Téléphone bénévole : QR → prénom → PIN
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const p = await phone.newPage();
  await p.goto(`${BASE}/rejoindre/${rs.join_token}`);
  await p.getByText('Votre prénom').waitFor();
  await p.screenshot({ path: `${SHOTS}/03-qr-prenom.png` });
  await p.getByLabel('Prénom').fill('Chloé');
  await p.getByRole('button', { name: 'Continuer' }).click();
  for (const d of '9876') await p.getByRole('button', { name: d, exact: true }).click();
  await p.getByText('PIN incorrect').waitFor();
  log('PIN faux refusé sur téléphone');
  await p.screenshot({ path: `${SHOTS}/04-qr-pin-faux.png` });
  for (const d of '1234') await p.getByRole('button', { name: d, exact: true }).click();
  await p.waitForURL('**/caisse', { timeout: 10000 });
  log('bénévole connecté à la caisse via QR + PIN');

  // 3) Tablette : appairage par le responsable puis connexion d'un bénévole
  const tab = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  const t = await tab.newPage();
  await t.goto(`${BASE}/connexion`);
  await t.getByLabel('E-mail').fill('resp@comptoir.demo');
  await t.getByLabel('Mot de passe').fill('comptoir-demo');
  await t.getByRole('button', { name: 'Se connecter' }).click();
  await t.waitForURL('**/gestion');
  await t.goto(`${BASE}/tablette`);
  await t.getByRole('button', { name: /Associer à/ }).click();
  await t.getByText('Quelle caisse ?').waitFor();
  await t.getByRole('button', { name: /Caisse 1/ }).waitFor();
  await t.screenshot({ path: `${SHOTS}/05-tablette-caisses.png` });
  await t.getByRole('button', { name: /Caisse 1/ }).click();
  await t.getByRole('button', { name: 'Hugo', exact: true }).click();
  await t.screenshot({ path: `${SHOTS}/06-tablette-pin.png` });
  for (const d of '1234') await t.getByRole('button', { name: d, exact: true }).click();
  await t.waitForURL('**/caisse', { timeout: 10000 });
  log('tablette appairée, bénévole connecté par PIN');
} catch (e) {
  fail(e.message);
} finally {
  await browser.close();
  await db.end();
}
