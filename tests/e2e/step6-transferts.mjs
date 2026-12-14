// Parcours étape 6 : lieux et caisses (réglages), transferts manuels, niveau cible,
// demande « Il manque… » traitée depuis le bureau, transfert inverse, retour en réserve, archivage.
// Prérequis : base fraîche et `next dev` sur BASE_URL.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
import pg from 'pg';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SHOTS = process.env.SHOTS ?? '/tmp/claude-0/s/092921044202/scratchpad/shots';
const RESP = '00000000-0000-4000-8000-00000000a002';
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

const browser = await chromium.launch();
try {
  const [club] = await q(`select id from clubs where slug = 'arago-sete'`);
  const C = club.id;
  const level = async (loc, item) => Number((await q(
    `select coalesce(sum(m.quantity), 0) q from stock_movements m join locations l on l.id = m.location_id join stock_items si on si.id = m.stock_item_id
     where m.club_id = $1 and l.name = $2 and si.name = $3`, [C, loc, item]))[0].q);

  // 1) Réglages : nouveau comptoir et nouvelle caisse
  const actx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const a = await login(actx, 'admin@comptoir.demo');
  await a.goto(`${BASE}/gestion/reglages`);
  await a.getByRole('heading', { name: 'Lieux de stock' }).waitFor();
  await a.getByLabel(/Nom du nouveau comptoir/).fill('Buvette tribune sud');
  await a.getByRole('button', { name: 'Ajouter un comptoir' }).click();
  await a.getByLabel('Nom du lieu Buvette tribune sud').waitFor();
  await a.getByLabel(/Nom de la nouvelle caisse/).fill('Caisse 4');
  await a.getByRole('button', { name: 'Ajouter une caisse' }).click();
  await a.getByLabel('Comptoir de Caisse 4').selectOption({ label: 'Buvette tribune sud' });
  await a.getByLabel('Nom de la caisse Caisse 4').fill('Caisse sud');
  await a.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await a.getByLabel('Nom de la caisse Caisse sud').waitFor();
  const [reg] = await q(`select r.name, l.name loc from registers r join locations l on l.id = r.location_id where r.club_id = $1 and r.name = 'Caisse sud'`, [C]);
  check(reg?.loc === 'Buvette tribune sud', 'comptoir « Buvette tribune sud » créé, « Caisse sud » rattachée');
  // la réserve pleine ne s'archive pas
  await a.locator('li', { has: a.getByLabel('Nom du lieu Réserve') }).getByRole('button', { name: 'Archiver' }).click();
  check(await a.getByText(/articles en stock : transférez-les d'abord/).isVisible(), 'archiver un lieu qui a du stock est refusé, avec la marche à suivre');
  await a.screenshot({ path: `${SHOTS}/40-reglages.png`, fullPage: true });

  // niveaux cibles du comptoir 1 (saisis normalement dans le catalogue)
  await q(`update stock_item_locations s set par_level = v.p from (values ('Canette soda 33 cl', 48), ('Eau 50 cl', 24)) v(n, p), stock_items si, locations l
           where si.id = s.stock_item_id and si.name = v.n and l.id = s.location_id and l.name = 'Comptoir 1' and l.club_id = $1`, [C]);

  // 2) Responsable : transferts
  const rctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const r = await login(rctx, 'resp@comptoir.demo');
  check(await r.locator('aside nav').getByText('Réglages du club').count() === 0, 'la responsable ne voit pas les réglages');
  await r.goto(`${BASE}/gestion/transferts`);
  await r.getByRole('heading', { name: 'Historique' }).waitFor();
  const reserveSoda = await level('Réserve', 'Canette soda 33 cl');

  await r.getByRole('button', { name: 'Nouveau transfert' }).click();
  await r.getByLabel('Vers', { exact: true }).selectOption({ label: 'Buvette tribune sud' });
  await r.getByLabel('Article 1', { exact: true }).selectOption({ label: 'Canette soda 33 cl' });
  await r.getByLabel('Quantité 1', { exact: true }).fill('24');
  await r.getByRole('button', { name: 'Ajouter un article' }).click();
  await r.getByLabel('Article 2', { exact: true }).selectOption({ label: 'Eau 50 cl' });
  await r.getByLabel('Quantité 2', { exact: true }).fill('12');
  check(await r.getByText(/Réserve : .*, Buvette tribune sud : 0/).first().isVisible(), 'stock au départ et à l’arrivée affiché sur chaque ligne');
  await r.screenshot({ path: `${SHOTS}/41-transfert.png` });
  await r.getByRole('button', { name: 'Valider le transfert' }).click();
  await r.getByRole('dialog').waitFor({ state: 'detached' });
  check(await level('Buvette tribune sud', 'Canette soda 33 cl') === 24 && await level('Buvette tribune sud', 'Eau 50 cl') === 12
    && await level('Réserve', 'Canette soda 33 cl') === reserveSoda - 24, 'transfert réserve → buvette : 24 canettes et 12 eaux');

  // niveau cible
  const c1Soda = await level('Comptoir 1', 'Canette soda 33 cl');
  await r.getByRole('button', { name: 'Nouveau transfert' }).click();
  await r.getByLabel('Vers', { exact: true }).selectOption({ label: 'Comptoir 1' });
  await r.getByRole('button', { name: 'Compléter au niveau cible de Comptoir 1' }).click();
  const v1 = await r.getByLabel('Quantité 1', { exact: true }).inputValue();
  check(Number(v1.replace(',', '.')) === 48 - c1Soda, `« Compléter au niveau cible » propose ${v1} canettes (cible 48, déjà ${c1Soda})`);
  await r.getByRole('button', { name: 'Valider le transfert' }).click();
  await r.getByRole('dialog').waitFor({ state: 'detached' });
  check(await level('Comptoir 1', 'Canette soda 33 cl') === 48 && await level('Comptoir 1', 'Eau 50 cl') >= 24, 'comptoir 1 complété à son niveau cible');

  // 3) Demande « Il manque… » arrivée d'une caisse, traitée depuis le bureau
  await q(`select set_config('request.jwt.claims', $1, false), set_config('role', 'authenticated', false)`, [JSON.stringify({ sub: RESP, role: 'authenticated' })]);
  const [{ id: sudId }] = await q(`select id from locations where club_id = $1 and name = 'Buvette tribune sud'`, [C]);
  const [{ id: chipsId }] = await q(`select id from stock_items where club_id = $1 and name = 'Chips'`, [C]);
  const reqId = crypto.randomUUID();
  await q(`select public.create_restock_request($1::jsonb)`, [JSON.stringify({ id: reqId, location_id: sudId, stock_item_id: chipsId, quantity: 10 })]);
  await q(`reset role; select set_config('request.jwt.claims', '', false)`);
  await r.reload();
  await r.getByText(/Chips pour Buvette tribune sud, 10 demandés/).waitFor();
  await r.getByRole('button', { name: 'Je m\'en occupe' }).click();
  await r.getByText('En cours', { exact: true }).waitFor();
  await r.getByRole('button', { name: 'Livré…' }).click();
  await r.getByLabel('Quantité livrée').fill('12');
  await r.getByRole('button', { name: 'Valider le transfert' }).click();
  await r.getByText(/Aucune demande des comptoirs/).waitFor();
  const [rq] = await q(`select rr.status, t.id tid from restock_requests rr left join transfers t on t.restock_request_id = rr.id where rr.id = $1`, [reqId]);
  check(rq.status === 'livre' && rq.tid && await level('Buvette tribune sud', 'Chips') === 12, 'demande « il manque des chips » livrée : 12 paquets transférés, demande close');

  check(await r.getByRole('link', { name: /Il manque/ }).count() === 0, 'le bandeau « Il manque » disparaît dès que la demande est livrée');

  // 4) Transfert inverse depuis l'historique
  await r.getByRole('button', { name: /Réserve → Buvette tribune sud.*2 articles/ }).click();
  await r.getByRole('button', { name: 'Faire le transfert inverse' }).click();
  check(await r.getByLabel('Depuis', { exact: true }).inputValue() === sudId && (await r.getByLabel('Quantité 1', { exact: true }).inputValue()) === '24', 'le transfert inverse est prérempli (buvette → réserve, 24)');
  await r.getByRole('button', { name: 'Retirer l\'article 2' }).click();
  await r.getByRole('button', { name: 'Valider le transfert' }).click();
  await r.getByRole('dialog').waitFor({ state: 'detached' });
  check(await level('Buvette tribune sud', 'Canette soda 33 cl') === 0, 'correction par mouvement inverse : les 24 canettes sont revenues en réserve');

  // 5) Tout redescendre en réserve
  await r.getByRole('button', { name: 'Nouveau transfert' }).click();
  await r.getByLabel('Depuis', { exact: true }).selectOption({ label: 'Buvette tribune sud' });
  await r.getByLabel('Vers', { exact: true }).selectOption({ label: 'Réserve' });
  await r.getByRole('button', { name: 'Tout redescendre en réserve' }).click();
  await r.getByRole('button', { name: 'Valider le transfert' }).click();
  await r.getByRole('dialog').waitFor({ state: 'detached' });
  const leftover = await q(`select count(*) c from stock_levels where location_id = $1 and quantity <> 0`, [sudId]);
  check(Number(leftover[0].c) === 0, 'buvette vidée en un geste');
  await r.getByLabel('Filtrer par lieu').selectOption({ label: 'Buvette tribune sud' });
  await r.getByText(/Buvette tribune sud → Réserve/).first().waitFor();
  const rows = await r.locator('main button[aria-expanded]').count();
  check(rows === 4, `historique filtré sur la buvette : ${rows} transferts`);
  await r.screenshot({ path: `${SHOTS}/42-transferts.png`, fullPage: true });

  // 6) Archivage : caisse d'abord, puis le comptoir vide
  await a.reload();
  await a.locator('li', { has: a.getByLabel('Nom du lieu Buvette tribune sud') }).getByRole('button', { name: 'Archiver' }).click();
  check(await a.getByText(/Des caisses y sont rattachées/).isVisible(), 'un comptoir avec une caisse ne s’archive pas');
  await a.locator('li', { has: a.getByLabel('Nom de la caisse Caisse sud') }).getByRole('button', { name: 'Archiver' }).click();
  await a.getByLabel('Nom de la caisse Caisse sud').waitFor({ state: 'detached' });
  await a.locator('li', { has: a.getByLabel('Nom du lieu Buvette tribune sud') }).getByRole('button', { name: 'Archiver' }).click();
  await a.getByLabel('Nom du lieu Buvette tribune sud').waitFor({ state: 'detached' });
  const [arch] = await q(`select archived from locations where id = $1`, [sudId]);
  const [moves] = await q(`select count(*) c from stock_movements where location_id = $1`, [sudId]);
  check(arch.archived && Number(moves.c) > 0, 'buvette archivée, son historique de mouvements est conservé');
} catch (e) {
  fail(e.stack ?? e.message);
} finally {
  await browser.close();
  await db.end();
}
