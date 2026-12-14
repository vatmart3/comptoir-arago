// Parcours étape 4 : ouverture d'une soirée (transferts suggérés), direct, QR, réappro livré,
// encaisser en tant que membre, clôtures de caisse et de comptoir, clôture de soirée, bilan + PDF.
// Prérequis : base fraîche (npm run db:reset && npm run db:start) et `next dev` sur BASE_URL.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
import pg from 'pg';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SHOTS = process.env.SHOTS ?? '/tmp/claude-0/s/092921044202/scratchpad/shots';
const db = new pg.Client({ host: '127.0.0.1', user: 'postgres', password: 'postgres', database: 'comptoir' });
await db.connect();
const q = async (sql, args) => (await db.query(sql, args)).rows;
const log = (...a) => console.log('✓', ...a);
const fail = (m) => { console.error('✗', m); process.exitCode = 1; };
const check = (cond, ok, ko) => (cond ? log(ok) : fail(ko ?? ok));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const t = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return v; await sleep(300); }
}
const num = (s) => Number(String(s).replace(/[^\d,-]/g, '').replace(',', '.'));

async function login(ctx, email) {
  const p = await ctx.newPage();
  await p.goto(`${BASE}/connexion`);
  await p.getByLabel('E-mail').fill(email);
  await p.getByLabel('Mot de passe').fill('comptoir-demo');
  await p.getByRole('button', { name: 'Se connecter' }).click();
  await p.waitForURL('**/gestion');
  return p;
}

const browser = await chromium.launch();
try {
  const [ev] = await q(`select id from events where status = 'prevue' order by starts_at limit 1`);
  const resCtx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
  const d = await login(resCtx, 'resp@comptoir.demo');

  // 1) Liste et création d'une soirée
  await d.goto(`${BASE}/gestion/soirees`);
  await d.getByText('Arago vs Chaumont').waitFor();
  await d.getByRole('button', { name: 'Nouvelle soirée' }).click();
  await d.getByLabel('Adversaire').fill('Narbonne');
  await d.getByLabel('Date').fill('2027-01-16');
  await d.getByRole('button', { name: 'Créer la soirée' }).click();
  await d.waitForURL(/\/gestion\/soirees\/[0-9a-f-]{36}$/);
  check((await q(`select count(*) c from events where name = 'Arago vs Narbonne' and status = 'prevue'`))[0].c === '1', 'soirée « Arago vs Narbonne » créée');
  await d.goto(`${BASE}/gestion/soirees`);
  await d.screenshot({ path: `${SHOTS}/20-soirees.png`, fullPage: true });

  // 2) Ouverture : caisses + transferts suggérés
  await d.goto(`${BASE}/gestion/soirees/${ev.id}`);
  await d.getByText('Mise en place des comptoirs').waitFor();
  await d.getByLabel('Canette soda 33 cl vers Comptoir 1').waitFor();
  const sug = await d.getByLabel('Canette soda 33 cl vers Comptoir 1').inputValue();
  check(Number(sug) > 0, `suggestion de transfert calculée (soda vers Comptoir 1 : ${sug})`);
  await d.screenshot({ path: `${SHOTS}/21-ouverture.png`, fullPage: true });
  await d.getByRole('button', { name: 'Ouvrir la soirée' }).click();
  await d.getByText('En direct').first().waitFor({ timeout: 20000 });
  const tr = await q(`select count(distinct t.id) n, count(*) lines from transfers t join transfer_lines l on l.transfer_id = t.id where t.event_id = $1`, [ev.id]);
  check(Number(tr[0].n) === 3, `ouverture : 3 transferts réserve → comptoirs (${tr[0].lines} lignes)`, JSON.stringify(tr));
  const [soda1] = await q(`select sl.quantity from stock_levels sl join stock_items si on si.id = sl.stock_item_id join locations l on l.id = sl.location_id where l.name = 'Comptoir 1' and si.name = 'Canette soda 33 cl'`);
  check(Number(soda1.quantity) === Number(sug), `stock Comptoir 1 = quantité transférée (${soda1.quantity})`);

  // 3) QR code de la Caisse 1
  await d.getByRole('button', { name: 'QR code' }).first().click();
  await d.getByRole('img', { name: /QR code pour rejoindre Caisse 1/ }).waitFor();
  await d.screenshot({ path: `${SHOTS}/22-qr.png` });
  const link = await d.getByText(/\/rejoindre\//).innerText();
  await d.keyboard.press('Escape');
  log('QR code affiché pour la caisse');

  // 4) Un bénévole vend sur la Caisse 1 et demande du réappro
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const p = await phone.newPage();
  await p.goto(link.trim());
  await p.getByLabel('Prénom').fill('Chloé');
  await p.getByRole('button', { name: 'Continuer' }).click();
  for (const c of '1234') await p.getByRole('button', { name: c, exact: true }).click();
  await p.waitForURL('**/caisse');
  const sell = async (name, method) => {
    await p.getByRole('button', { name: new RegExp(`^${name},`) }).click();
    await p.getByRole('button', { name: method === 'cb' ? 'CB' : 'Espèces', exact: true }).click();
    await p.getByRole('button', { name: method === 'cb' ? 'Paiement CB accepté' : 'Valider (compte juste)' }).click();
    await p.getByRole('button', { name: /Toucher pour continuer/ }).click();
  };
  await sell('Canette soda 33 cl', 'especes');
  await sell('Bière pression 25 cl', 'especes');
  await sell('Chips', 'cb');
  await p.getByRole('button', { name: 'Menu de la caisse' }).click();
  await p.getByRole('button', { name: 'Il manque…' }).click();
  await p.getByRole('dialog').getByRole('button', { name: /Chips/ }).click();
  await p.getByRole('button', { name: '24', exact: true }).click();
  await p.getByRole('button', { name: 'Envoyer' }).click();
  await until(async () => (await q(`select 1 from restock_requests where event_id = $1`, [ev.id])).length);

  // 5) Le direct se met à jour, la demande est livrée depuis la réserve
  await d.getByText(/Chips pour Comptoir 1/).waitFor({ timeout: 15000 });
  const ca = await until(async () => num(await d.locator('.scoreboard').first().innerText()) === 6.5, 15000);
  check(ca, 'direct : CA à 6,50 € après les 3 ventes');
  await d.screenshot({ path: `${SHOTS}/23-direct.png`, fullPage: true });
  await d.getByRole('button', { name: 'Livré…' }).click();
  await d.getByRole('button', { name: 'Valider le transfert' }).click();
  const rr = await until(async () => (await q(`select status, transfer_id from restock_requests where event_id = $1 and status = 'livre'`, [ev.id]))[0]);
  check(rr?.transfer_id, 'demande « il manque » livrée : transfert réserve → Comptoir 1 créé');

  // 6) Un responsable encaisse depuis son propre appareil
  const adminCtx = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true });
  const a = await login(adminCtx, 'admin@comptoir.demo');
  await a.getByRole('link', { name: 'Encaisser' }).click();
  await a.getByRole('button', { name: /Caisse 2/ }).click();
  await a.waitForURL('**/caisse');
  await a.getByRole('button', { name: /^Café,/ }).waitFor();
  check(true, 'un membre (admin) prend la Caisse 2 depuis « Encaisser »');

  // 7) Clôture des caisses : Caisse 1 avec 0,50 € de trou, les autres justes
  const regs = await q(`select rs.id, r.name, rs.opening_float from register_sessions rs join registers r on r.id = rs.register_id where rs.event_id = $1 order by r.name`, [ev.id]);
  for (const r of regs) {
    const [t] = await q(`select coalesce(sum(total) filter (where payment_method='especes'),0) cash, coalesce(sum(total) filter (where payment_method='cb'),0) card from tickets where register_session_id = $1 and status = 'valide'`, [r.id]);
    const expectedCash = Number(r.opening_float) + Number(t.cash);
    const counted = r.name === 'Caisse 1' ? expectedCash - 0.5 : expectedCash;
    const row = d.locator('div.flex.flex-wrap', { hasText: r.name }).filter({ has: d.getByRole('button', { name: 'Clôturer' }) }).first();
    await row.getByRole('button', { name: 'Clôturer' }).click();
    await d.getByLabel('Espèces comptées dans le tiroir').fill(String(counted).replace('.', ','));
    await d.getByLabel('Total du ticket de fin de journée du TPE (CB)').fill(String(t.card).replace('.', ','));
    await d.getByRole('button', { name: 'Clôturer la caisse' }).click();
    await d.getByText(r.name === 'Caisse 1' ? 'Les écarts sont enregistrés' : 'Caisse juste, au centime près.').waitFor();
    if (r.name === 'Caisse 1') await d.screenshot({ path: `${SHOTS}/24-cloture-caisse.png` });
    await d.getByRole('button', { name: 'Terminé' }).click();
  }
  const diffs = await q(`select r.name, counted_cash - expected_cash diff from register_sessions rs join registers r on r.id = rs.register_id where event_id = $1 order by r.name`, [ev.id]);
  check(Number(diffs[0].diff) === -0.5 && diffs.slice(1).every((x) => Number(x.diff) === 0), 'clôtures de caisse : −0,50 € sur Caisse 1, justes ailleurs', JSON.stringify(diffs));
  await p.getByText('Caisse clôturée').waitFor({ timeout: 45000 });
  log('le téléphone du bénévole affiche « Caisse clôturée »');

  // 8) Clôture du Comptoir 1 : une canette manque, retour du reste en réserve
  await d.getByRole('button', { name: 'Compter et clôturer' }).first().click();
  const sodaInput = d.getByLabel('Canette soda 33 cl compté');
  const expectedSoda = Number(sug) - 1;
  await sodaInput.fill(String(expectedSoda - 1));
  await d.screenshot({ path: `${SHOTS}/25-cloture-comptoir.png` });
  await d.getByRole('button', { name: 'Valider le comptage' }).click();
  await d.getByText('Écart valorisé au coût moyen').waitFor();
  await d.getByRole('button', { name: 'Terminé' }).click();
  const [c1] = await q(`select coalesce(sum(sl.quantity),0) q from stock_levels sl join locations l on l.id = sl.location_id where l.name = 'Comptoir 1'`);
  check(Math.abs(Number(c1.q)) < 1e-6, 'Comptoir 1 vidé : tout le restant est redescendu en réserve');
  const [adj] = await q(`select quantity from stock_movements m join stock_items si on si.id = m.stock_item_id where m.event_id = $1 and m.type = 'ajustement_inventaire' and si.name = 'Canette soda 33 cl'`, [ev.id]);
  check(Number(adj?.quantity) === -1, 'écart de comptage enregistré en mouvement d’ajustement (−1 canette)');

  // 9) Clôture de la soirée et bilan
  await d.getByRole('button', { name: 'Clôturer la soirée' }).click();
  await d.getByRole('button', { name: 'Clôturer et voir le bilan' }).click();
  await d.waitForURL('**/bilan', { timeout: 15000 });
  await d.getByText('Affluence par quart d\'heure').waitFor();
  await sleep(2000);
  const hero = num(await d.locator('.scoreboard').first().innerText());
  check(hero === 6.5, `bilan : le compteur s'arrête sur le CA (${hero} €)`);
  check(await d.getByText(/par rapport à la moyenne des 3 soirées/).isVisible(), 'bilan : comparaison avec la moyenne des 3 soirées précédentes');
  await d.screenshot({ path: `${SHOTS}/26-bilan.png`, fullPage: true });
  const [dl] = await Promise.all([d.waitForEvent('download'), d.getByRole('button', { name: 'Exporter en PDF' }).click()]);
  const file = await dl.path();
  const buf = fs.readFileSync(file);
  check(buf.subarray(0, 4).toString() === '%PDF' && buf.length > 5000, `export PDF généré (${Math.round(buf.length / 1024)} Ko, ${dl.suggestedFilename()})`);
  fs.copyFileSync(file, `${SHOTS}/bilan.pdf`);
  const [st] = await q(`select status from events where id = $1`, [ev.id]);
  check(st.status === 'cloturee', 'soirée clôturée');

  // 10) Bilan d'une soirée de démo (avec écarts, offerts, casse)
  const [demo] = await q(`select id from events where name = 'Arago vs Cannes'`);
  await d.goto(`${BASE}/gestion/soirees/${demo.id}/bilan`);
  await d.getByText('Clôture des comptoirs').waitFor();
  await sleep(2200);
  await d.screenshot({ path: `${SHOTS}/27-bilan-demo.png`, fullPage: true });
  log('bilan de démo affiché');
} catch (e) {
  fail(e.stack ?? e.message);
} finally {
  await browser.close();
  await db.end();
}
