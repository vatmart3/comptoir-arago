// Parcours étape 3 : encaisser (tap, appui long), espèces avec rendu, CB, annulation,
// offert, casse, « il manque », hors ligne puis resynchro sans doublon, deux caisses sur un même comptoir.
// Prérequis : base fraîche (npm run db:reset && npm run db:start) et `next dev` sur BASE_URL.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t > ms) return v;
    await sleep(300);
  }
}

// --- Préparation : soirée ouverte, Caisse 1 et Caisse 2 sur le Comptoir 1, stock transféré
const [club] = await q(`select id from clubs where slug = 'arago-sete'`);
const [resp] = await q(`select p.id from profiles p where p.display_name = 'Sandrine'`);
const [loc1] = await q(`select id from locations where club_id = $1 and name = 'Comptoir 1'`, [club.id]);
const [reserve] = await q(`select id from locations where club_id = $1 and kind = 'reserve'`, [club.id]);
await q(`update registers set location_id = $1 where club_id = $2 and name = 'Caisse 2'`, [loc1.id, club.id]);
const [ev] = await q(`select id from events where club_id = $1 and status = 'prevue' order by starts_at limit 1`, [club.id]);
await q(`select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-00000000a002', 'role', 'authenticated')::text, false)`);
const regs = await q(`select id from registers where club_id = $1 and name in ('Caisse 1', 'Caisse 2')`, [club.id]);
await q(`select public.open_event($1, $2::jsonb)`, [ev.id, JSON.stringify(regs.map((r) => ({ register_id: r.id, opening_float: 100 })))]);
const stock = await q(`select id, name from stock_items where club_id = $1 and name in ('Canette soda 33 cl', 'Chips', 'Fût bière pression', 'Eau 50 cl')`, [club.id]);
const qtyFor = { 'Canette soda 33 cl': 24, Chips: 20, 'Fût bière pression': 30, 'Eau 50 cl': 3 };
await q(`select app.do_transfer($1::jsonb, $2, $3)`, [JSON.stringify({
  from_location_id: reserve.id, to_location_id: loc1.id, event_id: ev.id, note: 'Test e2e',
  lines: stock.map((s) => ({ stock_item_id: s.id, quantity: qtyFor[s.name] })),
}), club.id, resp.id]);
const sessions = await q(`select rs.id, rs.join_token, r.name from register_sessions rs join registers r on r.id = rs.register_id where rs.event_id = $1`, [ev.id]);
const rs1 = sessions.find((s) => s.name === 'Caisse 1');
const rs2 = sessions.find((s) => s.name === 'Caisse 2');
const sodaLevel = async () => Number((await q(`select coalesce(sum(sl.quantity),0) q from stock_levels sl join stock_items si on si.id = sl.stock_item_id where sl.location_id = $1 and si.name = 'Canette soda 33 cl'`, [loc1.id]))[0].q);

async function join(ctx, token, name) {
  const p = await ctx.newPage();
  await p.goto(`${BASE}/rejoindre/${token}`);
  await p.getByLabel('Prénom').fill(name);
  await p.getByRole('button', { name: 'Continuer' }).click();
  for (const d of '1234') await p.getByRole('button', { name: d, exact: true }).click();
  await p.waitForURL('**/caisse', { timeout: 15000 });
  await p.getByRole('button', { name: /^Canette soda 33 cl,/ }).waitFor({ timeout: 15000 });
  return p;
}
const FULL = { Soda: 'Canette soda 33 cl', Chips: 'Chips', 'Pression 25': 'Bière pression 25 cl', Eau: 'Eau 50 cl' };
const product = (p, name) => p.getByRole('button', { name: new RegExp(`^${FULL[name] ?? name},`) });

const browser = await chromium.launch();
try {
  // --- Téléphone A (Caisse 1)
  const phoneCtx = await browser.newContext({ ...devices['iPhone 13'] });
  const a = await join(phoneCtx, rs1.join_token, 'Chloé');
  await a.screenshot({ path: `${SHOTS}/10-caisse-phone.png` });

  // Tablette B (Caisse 2, même comptoir)
  const tabCtx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  const b = await join(tabCtx, rs2.join_token, 'Hugo');
  const sodaB = async () => Number((await product(b, 'Soda').innerText()).match(/reste (\d+)/)?.[1]);
  check((await sodaB()) === 24, 'tablette : stock comptoir affiché sur le bouton (reste 24)', `reste affiché ${await sodaB()}`);

  // 1) tap + appui long
  await product(a, 'Soda').click();
  const chips = product(a, 'Chips');
  const box = await chips.boundingBox();
  await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.mouse.down();
  await sleep(700);
  await a.mouse.up();
  await a.getByText('Combien ?').waitFor();
  await a.screenshot({ path: `${SHOTS}/11-appui-long.png` });
  await a.getByRole('button', { name: '3', exact: true }).click();
  await a.getByRole('button', { name: 'Voir le ticket' }).getByText('6,50').waitFor();
  log('tap = +1, appui long = quantité (total 6,50)');

  // 2) espèces avec rendu
  await a.getByRole('button', { name: 'Espèces', exact: true }).click();
  await a.getByRole('button', { name: '10 €' }).click();
  await a.getByText('3,50').last().waitFor();
  await a.screenshot({ path: `${SHOTS}/12-especes-rendu.png` });
  await a.getByRole('button', { name: 'Valider', exact: true }).click();
  await a.getByText('PAYÉ').waitFor();
  await a.screenshot({ path: `${SHOTS}/13-paye.png` });
  const t1 = await until(async () => (await q(`select * from tickets where register_session_id = $1 and payment_method = 'especes'`, [rs1.id]))[0]);
  check(t1 && Number(t1.total) === 6.5 && Number(t1.cash_given) === 10, 'ticket espèces enregistré (6,50, donné 10)', `ticket espèces : ${JSON.stringify(t1)}`);

  // 3) stock vu par l'autre caisse du même comptoir
  const seen = await until(async () => (await sodaB()) === 23, 25000);
  check(seen, 'la tablette du même comptoir voit le soda passer à 23', `tablette voit ${await sodaB()}`);

  // 4) CB (pression)
  await a.getByText('PAYÉ').waitFor({ state: 'detached' });
  await product(a, 'Pression 25').click();
  await a.getByRole('button', { name: 'CB', exact: true }).click();
  await a.getByRole('button', { name: 'Paiement CB accepté' }).click();
  const t2 = await until(async () => (await q(`select * from tickets where register_session_id = $1 and payment_method = 'cb'`, [rs1.id]))[0]);
  check(t2 && Number(t2.total) === 3, 'ticket CB enregistré');
  const pp = await q(`select type, quantity from stock_movements where ticket_id = $1 order by type`, [t2.id]);
  check(pp.some((m) => m.type === 'perte_pression'), 'pression : perte de 5 % déduite en plus des 0,25 L', JSON.stringify(pp));

  // 5) annulation du dernier ticket
  await a.getByText('CB OK').waitFor({ state: 'detached' });
  await a.getByRole('button', { name: /Annuler le dernier ticket/ }).click();
  await a.screenshot({ path: `${SHOTS}/14-annulation.png` });
  await a.getByRole('button', { name: 'Erreur de saisie' }).click();
  const t2c = await until(async () => (await q(`select status, cancel_reason from tickets where id = $1 and status = 'annule'`, [t2.id]))[0]);
  check(t2c?.cancel_reason === 'Erreur de saisie', 'dernier ticket annulé avec motif', JSON.stringify(t2c));

  // 6) offert joueur
  await product(a, 'Eau').click();
  await a.getByRole('button', { name: 'Menu de la caisse' }).click();
  await a.getByRole('button', { name: 'Offrir le ticket en cours' }).click();
  await a.getByRole('button', { name: 'Un joueur' }).click();
  const t3 = await until(async () => (await q(`select * from tickets where register_session_id = $1 and kind = 'offert'`, [rs1.id]))[0]);
  check(t3?.offert_category === 'joueur' && Number(t3.total) === 0, 'offert joueur enregistré sans encaissement');

  // 7) casse + il manque
  await a.getByText('OFFERT', { exact: true }).waitFor({ state: 'detached' });
  await a.getByRole('button', { name: 'Menu de la caisse' }).click();
  await a.getByRole('button', { name: 'Casse / perte' }).click();
  await a.getByRole('dialog').getByRole('button', { name: /Soda/ }).first().click();
  await a.getByRole('button', { name: 'Déclarer' }).click();
  const loss = await until(async () => (await q(`select * from stock_movements where register_id is not null and type = 'perte_casse' and event_id = $1`, [ev.id]))[0]);
  check(loss, 'casse déclarée depuis la caisse');
  await a.getByRole('button', { name: 'Menu de la caisse' }).click();
  await a.getByRole('button', { name: 'Il manque…' }).click();
  await a.getByRole('dialog').getByRole('button', { name: /Eau 50 cl/ }).click();
  await a.getByRole('button', { name: '24', exact: true }).click();
  await a.getByRole('button', { name: 'Envoyer' }).click();
  const rr = await until(async () => (await q(`select * from restock_requests where event_id = $1 and status = 'en_attente'`, [ev.id]))[0]);
  check(rr && Number(rr.quantity) === 24, 'demande « il manque » transmise (24 eaux)');

  // 8) épuisé : il reste 2 eaux sur le comptoir (3 − 1 offerte) → la 3e = vente forcée
  await a.getByText('Demande envoyée').waitFor({ state: 'detached', timeout: 6000 }).catch(() => {});
  for (let i = 0; i < 3; i++) await product(a, 'Eau').click();
  await a.getByText("Épuisé selon l'appli").waitFor();
  await a.screenshot({ path: `${SHOTS}/15-force.png` });
  await a.getByRole('button', { name: 'Vendre quand même' }).click();
  const eauBtn = await product(a, 'Eau').innerText();
  check(/épuisé/.test(eauBtn), 'bouton grisé avec badge « épuisé »', eauBtn);
  await a.getByRole('button', { name: 'Espèces', exact: true }).click();
  await a.getByRole('button', { name: 'Valider (compte juste)' }).click();
  const t4 = await until(async () => (await q(`select tl.forced from ticket_lines tl join tickets t on t.id = tl.ticket_id where t.register_session_id = $1 and tl.forced`, [rs1.id]))[0]);
  check(t4, 'vente forcée enregistrée (ligne marquée « forcée »)');
  await a.getByText('PAYÉ').waitFor({ state: 'detached' });

  // 9) hors ligne : 3 tickets en file, puis resynchro sans doublon
  const before = Number((await q(`select count(*) c from tickets where register_session_id = $1`, [rs1.id]))[0].c);
  await phoneCtx.setOffline(true);
  for (let i = 0; i < 3; i++) {
    await product(a, 'Soda').click();
    await a.getByRole('button', { name: 'CB', exact: true }).click();
    await a.getByRole('button', { name: 'Paiement CB accepté' }).click();
    await a.getByText('CB OK').waitFor({ state: 'detached' });
  }
  await a.getByText(/3 (tickets )?en attente/).waitFor({ timeout: 8000 });
  await a.screenshot({ path: `${SHOTS}/16-hors-ligne.png` });
  const during = Number((await q(`select count(*) c from tickets where register_session_id = $1`, [rs1.id]))[0].c);
  check(during === before, 'hors ligne : rien n’atteint le serveur, indicateur « 3 en attente »');
  const sodaShown = Number((await product(a, 'Soda').innerText()).match(/reste (\d+)/)?.[1]);
  check(sodaShown === 19, `hors ligne : le stock affiché tient compte des ventes locales (reste ${sodaShown})`, `reste ${sodaShown} au lieu de 19`);
  await phoneCtx.setOffline(false);
  await a.getByText('en ligne').waitFor({ timeout: 20000 });
  const after = Number((await q(`select count(*) c from tickets where register_session_id = $1`, [rs1.id]))[0].c);
  check(after === before + 3, `retour réseau : 3 tickets synchronisés (${after - before})`);
  const [lastT] = await q(`select id from tickets where register_session_id = $1 order by client_created_at desc limit 1`, [rs1.id]);
  const dup = await q(`select count(*) c from stock_movements where ticket_id = $1`, [lastT.id]);
  check(Number(dup[0].c) === 1, 'un seul mouvement de stock par ticket synchronisé');
  const late = await q(`select count(*) c from tickets where register_session_id = $1 and late_sync`, [rs1.id]);
  log(`tickets marqués « synchro tardive » : ${late[0].c}`);
  check(await sodaLevel() === 19, 'stock serveur du comptoir cohérent (soda 24 − 1 − 1 casse − 3 = 19)', `soda serveur ${await sodaLevel()}`);
  await a.screenshot({ path: `${SHOTS}/17-resynchro.png` });

  // 10) clôture de la caisse par le responsable → la caisse du bénévole se ferme d'elle-même
  await q(`select public.close_register_session($1, 120, 3, null)`, [rs1.id]);
  await a.getByText('Caisse clôturée').waitFor({ timeout: 45000 });
  await a.screenshot({ path: `${SHOTS}/19-cloturee.png` });
  log('clôture par le responsable : la caisse du bénévole affiche « Caisse clôturée »');
  await a.getByRole('button', { name: 'Terminer' }).click();
  await a.waitForURL((u) => new URL(u).pathname === '/', { timeout: 10000 });
  log('le bénévole est déconnecté et revient à l’accueil');
  await b.screenshot({ path: `${SHOTS}/18-caisse-tablette.png` });
} catch (e) {
  fail(e.stack ?? e.message);
} finally {
  await browser.close();
  await db.end();
}
