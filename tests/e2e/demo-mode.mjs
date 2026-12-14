// Parcours du MODE DÉMO (aucun Supabase : la base tourne dans le navigateur).
// Prérequis : build en mode démo puis `next start` sur BASE_URL (par défaut :3100) :
//   NEXT_PUBLIC_DEMO=1 npx next build && npx next start -p 3100
//   NODE_PATH=/opt/node-tools/node_modules node tests/e2e/demo-mode.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:3100';
const SHOTS = process.env.SHOTS ?? '/tmp/claude-0/s/092921044202/scratchpad/shots';
const log = (...a) => console.log('✓', ...a);
const fail = (m) => { console.error('✗', m); process.exitCode = 1; };
const check = (cond, ok, ko) => (cond ? log(ok) : fail(ko ?? ok));
const BAD = /PGRST|does not exist|Could not find|schema cache|permission denied|Failed to fetch|Erreur \d{3}/i;

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));

  // 1) Connexion en un clic avec un compte d'essai
  const t0 = Date.now();
  await p.goto(`${BASE}/connexion`);
  await p.getByRole('heading', { name: 'Essayer la démo' }).waitFor();
  await p.getByRole('button', { name: /Entrer comme Admin/ }).click();
  await p.waitForURL('**/gestion', { timeout: 60000 });
  await p.getByText("Chiffre d'affaires", { exact: true }).waitFor({ timeout: 30000 });
  check(true, `connexion démo et tableau de bord en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  check(await p.getByText('Mode démo').first().isVisible(), 'rappel « Mode démo » dans le menu');

  // 2) Tous les écrans de gestion s'ouvrent sans erreur
  const pages = [
    ['/gestion/soirees', 'Arago vs Chaumont'], ['/gestion/stock', 'Stock'], ['/gestion/transferts', 'Transferts'],
    ['/gestion/receptions', 'Réceptions'], ['/gestion/commande', 'Liste de commande'], ['/gestion/inventaire', 'Inventaire'],
    ['/gestion/journal', 'Journal'], ['/gestion/catalogue', 'Produits'], ['/gestion/equipe', 'Équipe'],
  ];
  for (const [path, text] of pages) {
    await p.goto(`${BASE}${path}`);
    await p.getByText(text).first().waitFor({ timeout: 20000 });
    await p.waitForTimeout(1200);
    const body = await p.locator('main').innerText();
    if (BAD.test(body)) fail(`${path} : ${body.match(BAD)[0]}`);
  }
  check(!errors.length, `${pages.length} écrans de gestion ouverts sans erreur`, errors.join(' | '));

  // 3) Ouverture de la soirée à venir (transferts suggérés vers les comptoirs)
  await p.goto(`${BASE}/gestion/soirees`);
  await p.getByRole('link', { name: "Préparer l'ouverture" }).click();
  await p.getByText('Mise en place des comptoirs').waitFor({ timeout: 20000 });
  await p.getByRole('button', { name: 'Ouvrir la soirée' }).click();
  await p.getByText('En direct').first().waitFor({ timeout: 30000 });
  check(true, 'soirée ouverte (caisses et transferts vers les comptoirs)');
  const eventUrl = p.url();

  // 4) Le responsable encaisse depuis cet appareil : 2 ventes
  await p.goto(`${BASE}/gestion/soirees?encaisser=1`);
  await p.getByRole('button', { name: /Caisse 1/ }).click();
  await p.waitForURL('**/caisse', { timeout: 20000 });
  const soda = p.getByRole('button', { name: /^Canette soda 33 cl,/ });
  await soda.waitFor({ timeout: 20000 });
  for (const method of ['cb', 'especes']) {
    await soda.click();
    await p.getByRole('button', { name: method === 'cb' ? 'CB' : 'Espèces', exact: true }).first().click();
    await p.getByRole('button', { name: method === 'cb' ? 'Paiement CB accepté' : 'Valider (compte juste)' }).click();
    await p.getByRole('button', { name: /Toucher pour continuer/ }).click();
  }
  // les ventes partent de la file locale (IndexedDB) : attendre qu'elles soient toutes envoyées
  const pending = () => p.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('comptoir');
    r.onsuccess = () => { const a = r.result.transaction('ops').objectStore('ops').getAll(); a.onsuccess = () => res(a.result.filter((o) => o.status !== 'synced').length); };
    r.onerror = () => res(-1);
  }));
  for (let i = 0; i < 40 && (await pending()) !== 0; i++) await p.waitForTimeout(500);
  check((await pending()) === 0, 'file locale de la caisse vidée (ventes envoyées à la base)');
  await p.screenshot({ path: `${SHOTS}/demo-caisse.png` });
  check(true, 'caisse : 2 ventes encaissées (CB et espèces)');

  // 5) Les ventes apparaissent dans le suivi en direct, et survivent au rechargement
  const liveTickets = async () => {
    await p.goto(eventUrl);
    await p.getByText('En direct').first().waitFor({ timeout: 20000 });
    await p.waitForTimeout(1500);
    return (await p.locator('main').innerText());
  };
  const live = await liveTickets();
  check(/\b2 tickets?\b/.test(live) || /\b2\s*\n?\s*tickets?/i.test(live), 'suivi en direct : 2 tickets', live.slice(0, 400));
  await p.reload();
  const after = await liveTickets();
  check(/\b2 tickets?\b/.test(after) || /\b2\s*\n?\s*tickets?/i.test(after), 'après rechargement : les ventes sont toujours là (base gardée dans le navigateur)');

  // 6) Invitation d'un compte de gestion (sans serveur)
  await p.goto(`${BASE}/gestion/equipe`);
  await p.getByRole('button', { name: 'Ajouter un responsable' }).click();
  const dlg = p.getByRole('dialog');
  await dlg.getByLabel('Prénom').fill('Karim');
  await dlg.getByLabel('E-mail').fill('karim@comptoir.demo');
  await dlg.getByLabel('Mot de passe provisoire').fill('karim-demo-1');
  await dlg.getByRole('button', { name: /Ajouter|Créer/ }).last().click();
  await p.getByRole('dialog', { name: 'Responsable ajouté' }).waitFor({ timeout: 15000 });
  await p.getByRole('button', { name: 'Terminé' }).click();
  await p.getByText('Karim').first().waitFor();
  check(true, 'compte de gestion créé en démo');

  // 7) Deuxième onglet : la démo ne tourne que dans un onglet à la fois
  const p2 = await ctx.newPage();
  await p2.goto(`${BASE}/connexion`);
  await p2.getByText('La démo est déjà ouverte dans un autre onglet.').waitFor({ timeout: 20000 });
  await p2.getByRole('button', { name: 'Utiliser la démo ici' }).click();
  await p.getByText('La démo a été reprise dans un autre onglet.').waitFor({ timeout: 20000 });
  await p2.getByRole('heading', { name: 'Essayer la démo' }).waitFor();
  check(true, 'deuxième onglet : reprise de la démo, le premier se met en pause');
  await p.close();

  // 8) Réinitialisation : retour aux données d'origine
  const q = p2;
  await q.goto(`${BASE}/gestion`);
  await q.getByText('Réinitialiser la démo').waitFor({ timeout: 30000 });
  q.once('dialog', (d) => d.accept());
  await q.getByText('Réinitialiser la démo').click();
  await q.waitForURL(`${BASE}/`, { timeout: 30000 });
  await q.goto(`${BASE}/connexion`);
  await q.getByRole('button', { name: /Entrer comme Responsable/ }).click();
  await q.waitForURL('**/gestion', { timeout: 60000 });
  await q.goto(`${BASE}/gestion/soirees`);
  await q.getByText('Arago vs Chaumont').first().waitFor({ timeout: 20000 });
  const status = await q.locator('main').innerText();
  check(!/En direct/.test(status), 'après réinitialisation : la soirée est de nouveau « à venir »', status.slice(0, 300));

  // 9) Téléphone : la page de connexion démo tient sur un petit écran
  const phone = await browser.newContext({ ...devices['iPhone SE'] });
  const m = await phone.newPage();
  await m.goto(`${BASE}/connexion`);
  await m.getByRole('heading', { name: 'Essayer la démo' }).waitFor({ timeout: 60000 });
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  await m.screenshot({ path: `${SHOTS}/demo-connexion-iphone.png`, fullPage: true });
  check(overflow <= 0, 'iPhone SE : connexion démo sans débordement', `déborde de ${overflow}px`);
  check(!errors.length, 'aucune erreur JavaScript pendant le parcours', errors.join(' | '));
} catch (e) {
  fail(e.message.split('\n').slice(0, 6).join('\n'));
} finally {
  await browser.close();
}
