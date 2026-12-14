// Parcours étape 8 : inventaire sur téléphone (colis + détail, comptage à l'aveugle, brouillon conservé
// au rechargement), vérification des écarts, validation, ajustements tracés, historique.
// Prérequis : base fraîche et `next dev` sur BASE_URL.
import { createRequire } from 'node:module';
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
const eurFr = (n) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(n);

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
  const cmp = async (item) => Number((await q(`select avg_cost from stock_items where club_id = $1 and name = $2`, [C, item]))[0].avg_cost);
  const soda0 = await level('Réserve', 'Canette soda 33 cl'), chips0 = await level('Réserve', 'Chips'), fut0 = await level('Réserve', 'Fût bière pression');

  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const p = await login(ctx, 'resp@comptoir.demo');
  await p.goto(`${BASE}/gestion/inventaire`);
  await p.getByLabel('Lieu à inventorier').selectOption({ label: 'Réserve' });
  await p.getByRole('link', { name: 'Commencer le comptage' }).click();
  await p.getByRole('heading', { name: 'Comptage : Réserve' }).waitFor();
  check(await p.getByText(/^théorique /).count() === 0, 'comptage à l’aveugle par défaut (théorique masqué)');

  // 9 cartons de 24 + 3 canettes = 219
  await p.getByLabel('Carton de 24 (Canette soda 33 cl)', { exact: true }).fill('9');
  await p.getByLabel('Au détail (Canette soda 33 cl)', { exact: true }).fill('3');
  check(await p.locator('li', { hasText: 'Canette soda 33 cl' }).getByText('= 219').isVisible(), '9 cartons de 24 + 3 = 219 canettes');
  // fûts : 7 fûts de 30 L + 20 L entamés = 230 L
  const futPack = await q(`select p.name from packagings p join stock_items si on si.id = p.stock_item_id where si.club_id = $1 and si.name = 'Fût bière pression' and p.is_default`, [C]);
  await p.getByLabel(`${futPack[0].name} (Fût bière pression)`, { exact: true }).fill(String(Math.floor(fut0 / 30)));
  await p.getByLabel('Au détail (Fût bière pression)', { exact: true }).fill(String(fut0 % 30).replace('.', ','));
  // chips : au détail avec les boutons
  const chipsPack = await q(`select p.units from packagings p join stock_items si on si.id = p.stock_item_id where si.club_id = $1 and si.name = 'Chips' and p.is_default`, [C]);
  const packsChips = Math.floor((chips0 - 3) / Number(chipsPack[0].units));
  await p.getByRole('textbox', { name: /^(Carton|Boîte|Colis|Sachet|Paquet).*\(Chips\)$/ }).fill(String(packsChips));
  const loose = chips0 - 3 - packsChips * Number(chipsPack[0].units);
  for (let i = 0; i < loose; i++) await p.getByRole('button', { name: 'Un de plus : Au détail (Chips)' }).click();
  await p.screenshot({ path: `${SHOTS}/60-inventaire-tel.png` });

  // le brouillon survit à un rechargement
  await p.reload();
  await p.getByRole('heading', { name: 'Comptage : Réserve' }).waitFor();
  check(await p.getByLabel('Carton de 24 (Canette soda 33 cl)', { exact: true }).inputValue() === '9' && await p.getByText('3 / ', { exact: false }).count() >= 1,
    'comptage conservé sur le téléphone après rechargement (3 articles comptés)');

  await p.getByRole('button', { name: 'Vérifier les écarts' }).click();
  const dlg = p.getByRole('dialog', { name: 'Vérifier les écarts' });
  await dlg.waitFor();
  const expectedValue = -1 * await cmp('Canette soda 33 cl') - 3 * await cmp('Chips');
  check((await dlg.innerText()).includes('2 écarts') && (await dlg.innerText()).includes(eurFr(Math.round(expectedValue * 100) / 100)),
    `2 écarts (−1 canette, −3 chips), valorisés ${eurFr(expectedValue)}`);
  await p.screenshot({ path: `${SHOTS}/61-ecarts.png` });
  await dlg.getByRole('button', { name: 'Valider l\'inventaire' }).click();
  await p.getByText('Inventaire validé').waitFor();
  check(await level('Réserve', 'Canette soda 33 cl') === soda0 - 1 && await level('Réserve', 'Chips') === chips0 - 3 && await level('Réserve', 'Fût bière pression') === fut0,
    'stock de la réserve = stock compté');
  const [inv] = await q(`select ic.id, ic.value_diff, ic.reason, (select count(*) from inventory_count_lines l where l.count_id = ic.id) n,
      (select count(*) from stock_movements m where m.inventory_count_id = ic.id and m.type = 'ajustement_inventaire') mv
    from inventory_counts ic where ic.club_id = $1 and ic.kind = 'inventaire' order by validated_at desc limit 1`, [C]);
  check(Number(inv.n) === 3 && Number(inv.mv) === 2 && Math.abs(Number(inv.value_diff) - expectedValue) < 0.01 && inv.reason.startsWith('Inventaire du'),
    'inventaire enregistré : 3 lignes comptées, 2 mouvements d’ajustement, motif daté');
  const draft = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('comptoir-inventaire-')).length);
  check(draft === 0, 'brouillon effacé après validation');

  // historique sur ordinateur
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const d = await login(dctx, 'resp@comptoir.demo');
  await d.goto(`${BASE}/gestion/inventaire`);
  await d.getByRole('button', { name: /Réserve.*Inventaire du/ }).click();
  check(await d.getByRole('cell', { name: /Canette soda 33 cl/ }).isVisible() && await d.getByRole('cell', { name: '-1', exact: true }).isVisible(), 'détail de l’inventaire : théorique, compté, écart, valeur');
  await d.getByLabel('Type de comptage').selectOption({ label: 'Clôtures de comptoir' });
  await d.getByRole('button', { name: /Inventaire du/ }).waitFor({ state: 'detached' });
  const n = await d.locator('main button[aria-expanded]').count();
  check(n === 9, `clôtures de comptoir des 3 soirées de démo : ${n}`);
  await d.getByLabel('Type de comptage').selectOption({ label: 'Inventaires et clôtures' });
  await d.screenshot({ path: `${SHOTS}/62-inventaires.png`, fullPage: true });
} catch (e) {
  fail(e.stack ?? e.message);
} finally {
  await browser.close();
  await db.end();
}
