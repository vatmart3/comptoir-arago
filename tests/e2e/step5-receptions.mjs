// Parcours étape 5 : réception (cartons → unités, DLC, photo du bon, CMP) et catalogue
// (nouvel article en stock avec conditionnement et seuils, nouveau produit avec recette, changement de prix).
// Prérequis : base fraîche et `next dev` sur BASE_URL. En local, Supabase Storage n'est pas lancé :
// l'envoi de la photo échoue et l'on vérifie le repli « Enregistrer sans la photo ».
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
import pg from 'pg';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SHOTS = process.env.SHOTS ?? '/tmp/claude-0/s/092921044202/scratchpad/shots';
const db = new pg.Client({ host: '127.0.0.1', user: 'postgres', password: 'postgres', database: 'comptoir' });
await db.connect();
const q = async (sql, args) => (await db.query(sql, args)).rows;
const log = (...a) => console.log('✓', ...a);
const fail = (m) => { console.error('✗', m); process.exitCode = 1; };
const check = (cond, ok, ko) => (cond ? log(ok) : fail(ko ?? ok));
const close = (a, b, eps = 0.0002) => Math.abs(Number(a) - Number(b)) < eps;

async function login(ctx, email) {
  const p = await ctx.newPage();
  await p.goto(`${BASE}/connexion`);
  await p.getByLabel('E-mail').fill(email);
  await p.getByLabel('Mot de passe').fill('comptoir-demo');
  await p.getByRole('button', { name: 'Se connecter' }).click();
  await p.waitForURL('**/gestion');
  return p;
}
// PNG 1×1 pour simuler la photo du bon
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const browser = await chromium.launch();
try {
  const totalOf = async (name) => Number((await q(`select coalesce(sum(m.quantity),0) q from stock_movements m join stock_items si on si.id = m.stock_item_id where si.name = $1`, [name]))[0].q);
  const [soda] = await q(`select id, avg_cost from stock_items where name = 'Canette soda 33 cl'`);
  const sodaBefore = await totalOf('Canette soda 33 cl');

  // 1) Réception par la responsable
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const d = await login(ctx, 'resp@comptoir.demo');
  await d.goto(`${BASE}/gestion/receptions`);
  await d.getByRole('button', { name: 'Nouvelle réception' }).click();
  await d.getByLabel('Article ligne 1').selectOption({ label: 'Canette soda 33 cl' });
  await d.getByLabel('Quantité ligne 1').fill('2');
  await d.getByLabel('Prix ligne 1').fill('12');
  await d.getByText('= 48').waitFor();
  const expectedCmp = (Math.max(0, sodaBefore) * Number(soda.avg_cost) + 48 * 0.5) / (Math.max(0, sodaBefore) + 48);
  check(await d.getByText(/CMP .* → /).first().isVisible(), `aperçu du CMP avant validation (attendu ${expectedCmp.toFixed(4)})`);
  await d.getByRole('button', { name: 'Ajouter une ligne' }).click();
  await d.getByLabel('Article ligne 2').selectOption({ label: 'Saucisse' });
  await d.getByLabel('Quantité ligne 2').fill('3');
  await d.getByLabel('DLC ligne 2').fill('2026-12-28');
  await d.getByLabel('Photo du bon de livraison').setInputFiles({ name: 'bon.png', mimeType: 'image/png', buffer: png });
  await d.screenshot({ path: `${SHOTS}/30-reception.png` });
  await d.getByRole('button', { name: 'Entrer en réserve' }).click();
  await d.getByText("La photo n'a pas pu être envoyée").waitFor({ timeout: 15000 });
  log('échec d’envoi de la photo signalé, sans perdre la saisie');
  await d.getByRole('button', { name: 'Enregistrer sans la photo' }).click();
  await d.getByRole('dialog').waitFor({ state: 'detached', timeout: 15000 });

  const [rec] = await q(`select r.id, r.total, r.supplier_id, l.name loc from receptions r join locations l on l.id = r.location_id order by r.created_at desc limit 1`);
  const lines = await q(`select si.name, rl.quantity, rl.package_qty, rl.unit_cost, rl.dlc, rl.avg_cost_after from reception_lines rl join stock_items si on si.id = rl.stock_item_id where rl.reception_id = $1 order by si.name`, [rec.id]);
  const sodaLine = lines.find((l) => l.name === 'Canette soda 33 cl');
  const saus = lines.find((l) => l.name === 'Saucisse');
  check(Number(sodaLine.quantity) === 48 && Number(sodaLine.package_qty) === 2 && close(sodaLine.unit_cost, 0.5), '2 cartons de 24 à 12 € convertis en 48 canettes à 0,50 €');
  check(saus && Number(saus.quantity) === 30 && saus.dlc, `3 paquets de saucisses = 30 unités, DLC ${saus?.dlc?.toISOString?.().slice(0, 10)}`);
  check(rec.loc === 'Réserve' && rec.supplier_id, 'réception entrée en réserve, fournisseur proposé automatiquement');
  const [after] = await q(`select avg_cost from stock_items where id = $1`, [soda.id]);
  check(close(after.avg_cost, expectedCmp), `CMP soda recalculé : ${Number(soda.avg_cost)} → ${Number(after.avg_cost)} (attendu ${expectedCmp.toFixed(4)})`);
  check(close(await totalOf('Canette soda 33 cl'), sodaBefore + 48), 'mouvement « réception » de +48 dans le journal');
  check(Number(rec.total) === 24 + 12, `total de la réception ${rec.total} €`);
  await d.getByRole('button', { name: /Sans photo/ }).first().click();
  await d.getByText('CMP avant → après').waitFor();
  await d.screenshot({ path: `${SHOTS}/31-receptions.png` });

  // 2) La responsable n'a pas le catalogue
  await d.goto(`${BASE}/gestion/catalogue`);
  const navHasCatalogue = await d.locator('aside nav').getByText('Produits et prix').count();
  check(navHasCatalogue === 0, 'le catalogue n’apparaît pas dans le menu de la responsable');

  // 3) Catalogue par l'admin
  const actx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const a = await login(actx, 'admin@comptoir.demo');
  await a.goto(`${BASE}/gestion/catalogue`);
  await a.getByText('Bière pression 25 cl').waitFor();
  await a.screenshot({ path: `${SHOTS}/32-catalogue.png`, fullPage: true });
  // nouvel article en stock : caramel
  await a.getByRole('tab', { name: 'Articles en stock' }).click();
  await a.getByRole('button', { name: 'Nouvel article' }).click();
  await a.getByLabel('Nom', { exact: true }).fill('Caramel');
  await a.getByLabel('Unité de stock').fill('portion');
  await a.getByLabel('Coût de départ (€ / unité)').fill('0,10');
  await a.getByRole('button', { name: 'Ajouter un conditionnement' }).click();
  await a.getByLabel('Nom du conditionnement 1').fill('Pot de 40 portions');
  await a.getByLabel('Contenance du conditionnement 1').fill('40');
  await a.getByLabel('Prix du conditionnement 1').fill('4');
  await a.getByLabel("Seuil d'alerte Réserve").fill('20');
  await a.getByRole('button', { name: 'Enregistrer' }).click();
  await a.getByRole('dialog').waitFor({ state: 'detached' });
  const [car] = await q(`select si.id, si.avg_cost, p.units, p.is_default, sil.alert_threshold from stock_items si join packagings p on p.stock_item_id = si.id join stock_item_locations sil on sil.stock_item_id = si.id join locations l on l.id = sil.location_id and l.name = 'Réserve' where si.name = 'Caramel'`);
  check(car && Number(car.units) === 40 && car.is_default && Number(car.alert_threshold) === 20, 'article « Caramel » créé avec conditionnement et seuil d’alerte');

  // nouveau produit vendu : crêpe caramel = 1 pâte + 1 caramel
  await a.getByRole('tab', { name: 'Produits vendus' }).click();
  await a.getByRole('button', { name: 'Nouveau produit' }).click();
  await a.getByLabel('Nom', { exact: true }).fill('Crêpe caramel');
  await a.getByLabel('Libellé du bouton').fill('Crêpe caramel');
  await a.getByLabel('Emoji').fill('🥞');
  await a.getByLabel('Prix de vente (€)').fill('2,50');
  await a.getByLabel('Catégorie').selectOption({ label: 'Chaud' });
  await a.getByRole('button', { name: 'Ajouter un ingrédient' }).click();
  await a.getByLabel('Ingrédient 1', { exact: true }).selectOption({ label: 'Pâte à crêpe' });
  await a.getByRole('button', { name: 'Ajouter un ingrédient' }).click();
  await a.getByLabel('Ingrédient 2', { exact: true }).selectOption({ label: 'Caramel' });
  await a.screenshot({ path: `${SHOTS}/33-produit.png` });
  await a.getByRole('button', { name: 'Enregistrer' }).click();
  await a.getByRole('dialog').waitFor({ state: 'detached' });
  const rec2 = await q(`select si.name, r.quantity from recipes r join sale_items s on s.id = r.sale_item_id join stock_items si on si.id = r.stock_item_id where s.name = 'Crêpe caramel' order by si.name`);
  check(rec2.length === 2 && rec2.every((x) => Number(x.quantity) === 1), 'produit « Crêpe caramel » créé avec sa recette (pâte + caramel)');

  // changement de prix du café
  await a.getByRole('button', { name: 'Modifier Café' }).click();
  await a.getByLabel('Prix de vente (€)').fill('1,20');
  await a.getByRole('button', { name: 'Enregistrer' }).click();
  await a.getByRole('dialog').waitFor({ state: 'detached' });
  const [cafe] = await q(`select price from sale_items where name = 'Café'`);
  check(Number(cafe.price) === 1.2, 'prix du café passé à 1,20 €');
  const [oldCafe] = await q(`select count(*) c from ticket_lines where name = 'Café' and unit_price = 1.00`);
  check(Number(oldCafe.c) > 0, 'les anciens tickets gardent leur prix de 1,00 €');
  const audit = await q(`select entity, action, details from audit_log where entity in ('sale_items', 'recipes', 'stock_items') and created_at > now() - interval '5 minutes' order by id`);
  const priceChange = audit.find((x) => x.entity === 'sale_items' && x.action === 'update' && x.details?.price);
  check(priceChange && Number(priceChange.details.price.avant) === 1 && Number(priceChange.details.price.apres) === 1.2, 'changement de prix tracé dans le journal d’audit (1,00 → 1,20)');
  check(!audit.some((x) => x.entity === 'stock_items' && x.action === 'update' && x.details?.avg_cost), 'le recalcul du CMP ne pollue pas le journal d’audit');
} catch (e) {
  fail(e.stack ?? e.message);
} finally {
  await browser.close();
  await db.end();
}
