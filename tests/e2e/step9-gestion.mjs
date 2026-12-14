// Parcours étape 9 : tableau de bord, journal des mouvements (filtres, correction par mouvement inverse),
// exports CSV / Excel, équipe (bénévole, PIN, responsable invité, rôle personnalisé, garde-fou admin)
// et réglages (buvette, couleurs, fournisseur, destinataires des alertes).
// Prérequis : base fraîche et `next dev` sur BASE_URL.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const { unzipSync, strFromU8 } = require('fflate');
import pg from 'pg';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SHOTS = process.env.SHOTS ?? '/tmp/claude-0/s/092921044202/scratchpad/shots';
const db = new pg.Client({ host: '127.0.0.1', user: 'postgres', password: 'postgres', database: 'comptoir' });
await db.connect();
const q = async (sql, args) => (await db.query(sql, args)).rows;
const log = (...a) => console.log('✓', ...a);
const fail = (m) => { console.error('✗', m); process.exitCode = 1; };
const check = (cond, ok, ko) => (cond ? log(ok) : fail(ko ?? ok));

async function login(ctx, email, password = 'comptoir-demo') {
  const p = await ctx.newPage();
  await p.goto(`${BASE}/connexion`);
  await p.getByLabel('E-mail').fill(email);
  await p.getByLabel('Mot de passe').fill(password);
  await p.getByRole('button', { name: 'Se connecter' }).click();
  await p.waitForURL('**/gestion**');
  return p;
}
async function download(p, group, format) {
  const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('group', { name: group }).getByRole('button', { name: format, exact: true }).click()]);
  const path = await dl.path();
  return { name: dl.suggestedFilename(), bytes: readFileSync(path) };
}

const browser = await chromium.launch();
try {
  const [club] = await q(`select id from clubs where slug = 'arago-sete'`);
  const C = club.id;

  // ------------------------------------------------------------ tableau de bord (responsable)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const p = await login(ctx, 'resp@comptoir.demo');
  await p.getByRole('heading', { name: 'Tableau de bord' }).waitFor();
  await p.getByText("Chiffre d'affaires", { exact: true }).waitFor();
  const [rev] = await q(`select sum(total) s, count(*) n from tickets where club_id = $1 and status = 'valide' and kind = 'vente'`, [C]);
  const caText = await p.getByText("Chiffre d'affaires", { exact: true }).locator('xpath=following-sibling::p[1]').innerText();
  const caShown = Number(caText.replace(/[^\d]/g, ''));
  check(Math.abs(caShown - Math.round(Number(rev.s))) <= 1, `CA de la saison affiché : ${caText} (base : ${Number(rev.s).toFixed(2)})`);
  check(await p.getByText('Arago vs Chaumont').first().isVisible(), 'carte « Prochaine soirée » : Arago vs Chaumont');
  check(await p.getByRole('figure', { name: 'Recette par soirée' }).locator('button').count() === 3, 'histogramme : une colonne par soirée clôturée (3)');
  await p.getByRole('button', { name: '30 jours' }).click();
  await p.waitForTimeout(800);
  check(await p.getByRole('button', { name: '30 jours' }).getAttribute('aria-pressed') === 'true', 'sélecteur de période');
  await p.getByRole('button', { name: /^Saison/ }).click();

  // exports du tableau de bord
  const xl = await download(p, 'Télécharger les ventes', 'Excel');
  const files = unzipSync(new Uint8Array(xl.bytes));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  const [lines] = await q(`select count(*) n from ticket_lines l join tickets t on t.id = l.ticket_id where t.club_id = $1`, [C]);
  const rows = (sheet.match(/<row /g) ?? []).length - 1;
  check(xl.name.endsWith('.xlsx') && rows === Number(lines.n), `export Excel des ventes : ${rows} lignes (base : ${lines.n})`);
  check(strFromU8(files['xl/workbook.xml']).includes('name="Ventes"'), 'classeur Excel valide (feuille « Ventes »)');
  const st = await download(p, "Télécharger l'état du stock", 'CSV');
  const csv = st.bytes.toString('utf8');
  check(csv.startsWith('﻿Article;Unité;Lieu;Type de lieu;Quantité;CMP;Valeur'), 'export CSV du stock : BOM + séparateur « ; »');
  check(/\d,\d/.test(csv), 'CSV : virgule décimale (Excel français)');

  // ------------------------------------------------------------ journal + correction
  await p.goto(`${BASE}/gestion/journal`);
  await p.getByLabel('Période').selectOption({ label: "Tout l'historique" });
  await p.getByLabel('Type de mouvement').selectOption({ label: 'Casse, périmés, pression' });
  const [nLoss] = await q(`select count(*) n from stock_movements where club_id = $1 and type in ('perte_casse','perime','perte_pression')`, [C]);
  await p.locator('p[aria-live]').filter({ hasText: `${Number(nLoss.n).toLocaleString('fr-FR')} mouvement` }).waitFor();
  log(`filtre « Casse, périmés, pression » : ${nLoss.n} mouvements`);

  await p.getByLabel('Type de mouvement').selectOption({ label: 'Tout sauf les ventes' });
  const [casse] = await q(`select m.id, m.quantity, si.name item, l.name loc from stock_movements m join stock_items si on si.id = m.stock_item_id
                           join locations l on l.id = m.location_id where m.club_id = $1 and m.type = 'perte_casse' and not si.is_draft order by m.occurred_at desc limit 1`, [C]);
  await p.getByLabel('Article').selectOption({ label: casse.item });
  await p.getByLabel('Type de mouvement').selectOption({ label: 'Casse, périmés, pression' });
  await p.waitForTimeout(800);
  const levelOf = async () => Number((await q(`select coalesce(sum(quantity),0) q from stock_movements where club_id = $1 and stock_item_id = (select id from stock_items where club_id = $1 and name = $2) and location_id = (select id from locations where club_id = $1 and name = $3)`, [C, casse.item, casse.loc]))[0].q);
  const before = await levelOf();
  const row = p.locator('li', { hasText: 'Casse / perte' }).first();
  await row.locator('button[aria-expanded]').click();
  await row.getByRole('button', { name: 'Corriger ce mouvement' }).click();
  const dlg = p.getByRole('dialog', { name: 'Corriger un mouvement' });
  check(await dlg.getByRole('button', { name: 'Enregistrer la correction' }).isDisabled(), 'correction impossible sans motif');
  await dlg.getByLabel('Motif de la correction').fill('Bouteille retrouvée intacte');
  await dlg.getByRole('button', { name: 'Enregistrer la correction' }).click();
  await dlg.waitFor({ state: 'detached' });
  await p.getByText('Corrigé', { exact: true }).first().waitFor();
  const after = await levelOf();
  const [rv] = await q(`select count(*) n, min(reason) reason from stock_movements where reversal_of = $1`, [casse.id]);
  check(Number(rv.n) === 1 && after - before === -Number(casse.quantity) && rv.reason === 'Correction : Bouteille retrouvée intacte',
    `correction = mouvement inverse avec motif (${casse.item} ${casse.loc} : ${before} → ${after}), l'original reste dans le journal`);
  check(await p.getByText('Correction', { exact: true }).count() >= 1, 'la correction apparaît dans le journal');
  await p.getByLabel('Article').selectOption({ label: 'Tous les articles' });
  const mv = await download(p, 'Exporter ces mouvements', 'CSV');
  check(mv.bytes.toString('utf8').split('\r\n')[0].includes('Date;Article;Unité;Lieu;Type;Quantité'), 'export des mouvements filtrés (CSV)');
  await p.screenshot({ path: `${SHOTS}/step9-journal.png` });

  // le responsable n'a pas accès à l'équipe
  check(await p.getByRole('link', { name: 'Équipe et rôles' }).count() === 0, 'responsable : pas de menu « Équipe et rôles »');
  await ctx.close();

  // ------------------------------------------------------------ équipe (admin)
  const actx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const a = await login(actx, 'admin@comptoir.demo');
  await a.goto(`${BASE}/gestion/equipe`);
  await a.getByRole('button', { name: 'Ajouter un bénévole' }).click();
  let d = a.getByRole('dialog', { name: 'Ajouter un bénévole' });
  await d.getByLabel('Prénom').fill('Zoé');
  await d.getByLabel('PIN').pressSequentially('12a34');
  check(await d.getByLabel('PIN').inputValue() === '1234', 'le PIN ne garde que 4 chiffres');
  await d.getByRole('button', { name: 'Ajouter le bénévole' }).click();
  await d.waitFor({ state: 'detached' });
  await a.locator('li', { hasText: 'Zoé' }).getByText('PIN défini').waitFor();
  log('bénévole Zoé ajouté avec son PIN');

  await a.getByRole('button', { name: 'Ajouter un bénévole' }).click();
  d = a.getByRole('dialog', { name: 'Ajouter un bénévole' });
  await d.getByLabel('Prénom').fill('zoé');
  await d.getByLabel('PIN').fill('9999');
  await d.getByRole('button', { name: 'Ajouter le bénévole' }).click();
  await d.getByText(/déjà utilisé/).waitFor(); log('homonyme refusé avec un message clair');
  await d.getByRole('button', { name: 'Annuler' }).click();

  await a.locator('li', { hasText: 'Zoé' }).getByRole('button', { name: 'Changer le PIN' }).click();
  d = a.getByRole('dialog', { name: 'PIN de Zoé' });
  await d.getByLabel('Nouveau PIN').fill('4321');
  await d.getByRole('button', { name: 'Enregistrer le PIN' }).click();
  await d.waitFor({ state: 'detached' });
  const [pinOk] = await q(`select (pin_hash = extensions.crypt('4321', pin_hash)) ok from member_pins mp join memberships m on m.id = mp.membership_id where m.club_id = $1 and m.display_name = 'Zoé'`, [C]);
  check(pinOk.ok === true, 'PIN de Zoé changé (stocké haché)');

  // rôle personnalisé
  await a.getByRole('tab', { name: 'Rôles et permissions' }).click();
  await a.getByRole('button', { name: 'Nouveau rôle' }).click();
  d = a.getByRole('dialog', { name: 'Nouveau rôle' });
  await d.getByLabel('Nom du rôle').fill('Trésorier');
  await d.getByLabel('Encaisser (mode caisse)').uncheck();
  await d.getByLabel('Bilans, tableau de bord, exports').check();
  await d.getByRole('button', { name: 'Enregistrer le rôle' }).click();
  await d.waitFor({ state: 'detached' });
  const [role] = await q(`select permissions from roles where club_id = $1 and name = 'Trésorier'`, [C]);
  check(JSON.stringify(role.permissions) === '["bilans"]', 'rôle « Trésorier » créé avec la seule permission « bilans »');

  // responsable invité
  await a.getByRole('tab', { name: 'Membres' }).click();
  await a.getByRole('button', { name: 'Ajouter un responsable' }).click();
  d = a.getByRole('dialog', { name: 'Ajouter un responsable' });
  await d.getByLabel('Prénom').fill('Paul');
  await d.getByLabel('E-mail').fill('paul.tresorier@comptoir.demo');
  await d.getByLabel('Mot de passe provisoire').fill('provisoire-2026');
  await d.getByLabel('Rôle').selectOption({ label: 'Trésorier' });
  await d.getByRole('button', { name: "Créer l'accès" }).click();
  await a.getByRole('dialog', { name: 'Responsable ajouté' }).getByText('provisoire-2026').waitFor();
  log('responsable ajouté : identifiants à transmettre affichés');
  await a.getByRole('button', { name: 'Terminé' }).click();

  const pctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const pp = await login(pctx, 'paul.tresorier@comptoir.demo', 'provisoire-2026');
  await pp.getByRole('heading', { name: 'Tableau de bord' }).waitFor();
  const nav = await pp.getByRole('navigation', { name: 'Navigation' }).innerText();
  check(nav.includes('Tableau de bord') && !nav.includes('Stock') && !nav.includes('Équipe'), 'Paul (Trésorier) se connecte : tableau de bord seulement');
  await pctx.close();

  // garde-fou : le club garde un administrateur
  await a.getByLabel('Rôle de MJAGENCY').selectOption({ label: 'Responsable' });
  await a.getByText('Le club doit garder au moins un administrateur actif.').waitFor();
  const [adm] = await q(`select r.name from memberships m join roles r on r.id = m.role_id where m.club_id = $1 and m.display_name = 'MJAGENCY'`, [C]);
  check(adm.name === 'Admin', 'impossible de retirer le dernier administrateur');
  check(await a.locator('li', { hasText: 'MJAGENCY' }).getByRole('button', { name: 'Désactiver' }).count() === 0, 'on ne peut pas se désactiver soi-même');

  // désactivation d'un bénévole
  await a.locator('li', { hasText: 'Zoé' }).getByRole('button', { name: 'Désactiver' }).click();
  await a.getByRole('button', { name: 'Afficher (1)' }).waitFor();
  log('Zoé désactivée (rangée dans « Membres désactivés »)');
  await a.screenshot({ path: `${SHOTS}/step9-equipe.png`, fullPage: true });

  // ------------------------------------------------------------ réglages
  await a.goto(`${BASE}/gestion/reglages`);
  await a.getByLabel('Perte pression').fill('6');
  await a.getByLabel('Billets rapides à la caisse').fill('50, 10, 5, 20, 100');
  await a.getByRole('button', { name: 'Enregistrer les réglages' }).click();
  await a.getByText('Réglages enregistrés.').waitFor();
  const [set] = await q(`select draft_loss_pct, cash_shortcuts from settings where club_id = $1`, [C]);
  check(Number(set.draft_loss_pct) === 6 && JSON.stringify(set.cash_shortcuts) === '[5,10,20,50,100]', 'réglages buvette enregistrés (billets triés)');
  await a.getByLabel('Délai pour annuler un ticket').fill('90');
  check(await a.getByRole('button', { name: 'Enregistrer les réglages' }).isDisabled(), 'valeur hors limites refusée avant envoi');

  await a.getByLabel('Couleur du texte', { exact: true }).fill('#2A5BD7');
  check(await a.getByText(/Le texte se lira mal/).isVisible(), 'alerte de contraste sur les couleurs');
  await a.getByLabel('Couleur du texte', { exact: true }).fill('#FFFFFF');
  await a.getByLabel('Couleur principale', { exact: true }).fill('#123F8C');
  await a.getByRole('button', { name: "Enregistrer l'identité" }).click();
  await a.getByText('Identité du club enregistrée.').waitFor();
  const [clubRow] = await q(`select color_primary from clubs where id = $1`, [C]);
  const cssVar = await a.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--club-primary').trim());
  check(clubRow.color_primary === '#123F8C' && cssVar.toUpperCase() === '#123F8C', 'couleur du club enregistrée et appliquée à l’interface');

  // palette proposée à partir du logo (calculée dans le navigateur)
  const logo = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#ffffff"/><circle cx="100" cy="100" r="90" fill="#7A1F2B"/><rect x="55" y="70" width="90" height="60" fill="#E7B41C"/></svg>`;
  await a.locator('#identite input[type=file]').setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(logo) });
  await a.getByRole('button', { name: 'Utiliser ces couleurs' }).click();
  const pal = [await a.getByLabel('Couleur principale', { exact: true }).inputValue(), await a.getByLabel("Couleur d'accent", { exact: true }).inputValue()];
  check(pal[0] === '#7A1F2B' && pal[1] === '#E7B41C', `couleurs tirées du logo : ${pal.join(', ')}`);

  await a.getByRole('button', { name: 'Ajouter un fournisseur' }).click();
  d = a.getByRole('dialog', { name: 'Nouveau fournisseur' });
  await d.getByLabel('Nom').fill('Primeur du port');
  await d.getByLabel('Téléphone').fill('06 00 00 00 05');
  await d.getByRole('button', { name: 'Enregistrer le fournisseur' }).click();
  await d.waitFor({ state: 'detached' });
  check((await q(`select 1 from suppliers where club_id = $1 and name = 'Primeur du port' and phone = '06 00 00 00 05'`, [C])).length === 1, 'fournisseur ajouté');

  await a.getByLabel('Prévenir MJAGENCY').click();
  await a.locator('li', { hasText: 'admin@comptoir.demo' }).getByLabel('Réappro').waitFor();
  await a.locator('li', { hasText: 'admin@comptoir.demo' }).getByLabel('E-mail').click();
  await a.waitForFunction(() => document.querySelectorAll('input[type=checkbox]:checked').length > 0);
  for (let i = 0; i < 20 && !(await q(`select 1 from notification_recipients where by_email`)).length; i++) await a.waitForTimeout(200);
  const [nr] = await q(`select on_restock, by_email from notification_recipients n join memberships m on m.id = n.membership_id where m.club_id = $1 and m.display_name = 'MJAGENCY'`, [C]);
  check(nr?.on_restock === true && nr?.by_email === true, 'MJAGENCY ajouté aux destinataires des alertes (e-mail activé)');
  await a.screenshot({ path: `${SHOTS}/step9-reglages.png`, fullPage: true });
  await actx.close();
} catch (e) {
  fail(e.stack ?? String(e));
} finally {
  await browser.close();
  await db.end();
}
