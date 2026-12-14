/**
 * Étape 1 — schéma, RLS, règle d'or, opérations métier.
 * Prérequis : stack local reseedé (npm run db:reset && npm run db:start).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { anon, db, q, rpc, signIn, uuid } from './helpers';

let admin: SupabaseClient;
let resp: SupabaseClient;
let clubId: string;
let ids: Record<string, string> = {};

async function level(itemName: string, locationName: string) {
  const [r] = await q<{ q: string }>(
    `select coalesce(sum(m.quantity),0)::text q from stock_movements m
     join stock_items si on si.id = m.stock_item_id join locations l on l.id = m.location_id
     where si.club_id = $1 and si.name = $2 and l.name = $3`, [clubId, itemName, locationName]);
  return Number(r.q);
}

beforeAll(async () => {
  admin = await signIn('admin@comptoir.demo');
  resp = await signIn('resp@comptoir.demo');
  [{ id: clubId }] = await q<{ id: string }>(`select id from clubs where slug = 'arago-sete'`);
  const rows = await q<{ k: string; id: string }>(`
    select 'reserve' k, id from locations where club_id = $1 and name = 'Réserve'
    union all select 'c1', id from locations where club_id = $1 and name = 'Comptoir 1'
    union all select 'c2', id from locations where club_id = $1 and name = 'Comptoir 2'
    union all select 'reg1', id from registers where club_id = $1 and name = 'Caisse 1'
    union all select 'reg2', id from registers where club_id = $1 and name = 'Caisse 2'
    union all select 'hotdog', id from sale_items where club_id = $1 and name = 'Hot-dog'
    union all select 'biere50', id from sale_items where club_id = $1 and name = 'Bière pression 50 cl'
    union all select 'soda', id from sale_items where club_id = $1 and name = 'Canette soda 33 cl'
    union all select 'pain', id from stock_items where club_id = $1 and name = 'Pain à hot-dog'
    union all select 'fut', id from stock_items where club_id = $1 and name = 'Fût bière pression'
    union all select 'canette', id from stock_items where club_id = $1 and name = 'Canette soda 33 cl'
    union all select 'event', id from events where club_id = $1 and status = 'prevue'`, [clubId]);
  ids = Object.fromEntries(rows.map((r) => [r.k, r.id]));
});

afterAll(async () => { await db.end(); });

describe('seed & catalogue', () => {
  it('le club a ses 4 emplacements, 3 caisses, 16 articles vendus aux prix types', async () => {
    const { data: locs } = await admin.from('locations').select('name,kind').order('sort_order');
    expect(locs?.map((l) => l.name)).toEqual(['Réserve', 'Comptoir 1', 'Comptoir 2', 'Comptoir 3']);
    const { data: regs } = await admin.from('registers').select('id');
    expect(regs).toHaveLength(3);
    const { data: items } = await admin.from('sale_items').select('name,price');
    expect(items).toHaveLength(16);
    const price = (n: string) => Number(items!.find((i) => i.name === n)!.price);
    expect(price('Bière pression 50 cl')).toBe(5);
    expect(price('Pizza entière')).toBe(12);
    expect(price('Crêpe Nutella')).toBe(2.5);
  });

  it('nomenclatures : hot-dog = 1 pain + 1 saucisse, part de pizza = 1/8', async () => {
    const r = await q<{ sale: string; item: string; quantity: string }>(`
      select s.name sale, si.name item, r.quantity::text from recipes r
      join sale_items s on s.id = r.sale_item_id join stock_items si on si.id = r.stock_item_id
      where s.club_id = $1 and s.name in ('Hot-dog', 'Part de pizza') order by 1, 2`, [clubId]);
    expect(r.map((x) => [x.sale, x.item, Number(x.quantity)])).toEqual([
      ['Hot-dog', 'Pain à hot-dog', 1], ['Hot-dog', 'Saucisse', 1], ['Part de pizza', 'Pizza', 0.125]]);
  });

  it('démo : 3 soirées clôturées avec un écart d\'espèces et une casse', async () => {
    const ev = await q(`select * from events where club_id = $1 and status = 'cloturee'`, [clubId]);
    expect(ev).toHaveLength(3);
    const [diff] = await q<{ n: string }>(`select count(*)::text n from register_sessions where club_id = $1 and counted_cash <> expected_cash`, [clubId]);
    expect(Number(diff.n)).toBeGreaterThan(0);
    const [casse] = await q<{ n: string }>(`select count(*)::text n from stock_movements where club_id = $1 and type = 'perte_casse'`, [clubId]);
    expect(Number(casse.n)).toBeGreaterThan(0);
  });
});

describe('règle d\'or : journal en ajout seul', () => {
  it('UPDATE / DELETE d\'un mouvement refusés, même pour le superutilisateur', async () => {
    await expect(q(`update stock_movements set quantity = 999 where id = (select id from stock_movements limit 1)`)).rejects.toThrow(/ajout seul/);
    await expect(q(`delete from stock_movements where id = (select id from stock_movements limit 1)`)).rejects.toThrow(/ajout seul/);
  });

  it('un admin ne peut pas insérer un mouvement directement (RPC obligatoire)', async () => {
    const { error } = await admin.from('stock_movements').insert({
      club_id: clubId, stock_item_id: ids.canette, location_id: ids.reserve, quantity: 100, type: 'reception' });
    expect(error).not.toBeNull();
  });

  it('correction = mouvement inverse avec motif obligatoire, une seule fois', async () => {
    const [m] = await q<{ id: string }>(`select id from stock_movements where club_id = $1 and type = 'perime' limit 1`, [clubId]);
    await expect(rpc(resp, 'reverse_movement', { p_movement_id: m.id, p_reason: '' })).rejects.toThrow(/Motif/);
    const res = await rpc<{ status: string }>(resp, 'reverse_movement', { p_movement_id: m.id, p_reason: 'Pains finalement utilisables' });
    expect(res.status).toBe('ok');
    await expect(rpc(resp, 'reverse_movement', { p_movement_id: m.id, p_reason: 'encore' })).rejects.toThrow(/déjà/);
  });
});

describe('multi-club : isolation RLS', () => {
  let otherClub: string;
  beforeAll(async () => {
    [{ id: otherClub }] = await q<{ id: string }>(`select app.bootstrap_club('FC Test', 'FCT', 'fc-test-${Date.now()}') id`);
  });

  it('un admin de l\'Arago ne voit rien d\'un autre club', async () => {
    const { data } = await admin.from('sale_items').select('id').eq('club_id', otherClub);
    expect(data).toEqual([]);
    const { data: clubs } = await admin.from('clubs').select('id');
    expect(clubs?.map((c) => c.id)).toEqual([clubId]);
  });

  it('… et ne peut pas y écrire', async () => {
    const [cat] = await q<{ id: string }>(`select id from categories where club_id = $1 limit 1`, [otherClub]);
    const { error } = await admin.from('sale_items').insert({ club_id: otherClub, category_id: cat.id, name: 'Intrus', price: 1 });
    expect(error).not.toBeNull();
  });

  it('un utilisateur anonyme sans session de caisse ne voit rien', async () => {
    const a = await anon();
    const { data } = await a.from('sale_items').select('id');
    expect(data).toEqual([]);
    const { data: mv } = await a.from('stock_movements').select('id').limit(1);
    expect(mv).toEqual([]);
  });
});

describe('soirée, connexion bénévole QR + PIN, caisse', () => {
  let rs1: { id: string; join_token: string };
  let vol: SupabaseClient;

  it('le responsable ouvre la soirée avec 2 caisses et un fond de caisse', async () => {
    await rpc(resp, 'open_event', { p_event_id: ids.event, p_registers: [
      { register_id: ids.reg1, opening_float: 150 }, { register_id: ids.reg2, opening_float: 100 }] });
    const { data } = await resp.from('register_sessions').select('id,join_token,register_id,opening_float').eq('event_id', ids.event);
    expect(data).toHaveLength(2);
    rs1 = data!.find((r) => r.register_id === ids.reg1)!;
    expect(Number(data!.find((r) => r.register_id === ids.reg1)!.opening_float)).toBe(150);
  });

  it('un bénévole lambda n\'a pas le droit d\'ouvrir une soirée', async () => {
    const a = await anon();
    await expect(rpc(a, 'open_event', { p_event_id: ids.event, p_registers: [] })).rejects.toThrow(/Permission/);
  });

  it('QR : infos publiques, puis PIN faux refusé, PIN juste accepté', async () => {
    vol = await anon();
    const info = await rpc<{ register_name: string }>(vol, 'join_info', { p_token: rs1.join_token });
    expect(info.register_name).toBe('Caisse 1');
    const bad = await rpc<{ status: string; message: string }>(vol, 'join_register', { p_token: rs1.join_token, p_name: 'Léa', p_pin: '9999' });
    expect(bad).toMatchObject({ status: 'error', message: 'PIN incorrect' });
    const ok = await rpc<{ status: string }>(vol, 'join_register', { p_token: rs1.join_token, p_name: 'léa', p_pin: '1234' });
    expect(ok.status).toBe('ok');
    const ctx = await rpc<{ device_session: { register_name: string; location_name: string; display_name: string } }>(vol, 'my_context');
    expect(ctx.device_session.register_name).toBe('Caisse 1');
    expect(ctx.device_session.location_name).toBe('Comptoir 1');
    expect(ctx.device_session.display_name).toBe('Léa');
  });

  it('anti force brute : blocage après 6 PIN faux', async () => {
    const a = await anon();
    for (let i = 0; i < 6; i++) {
      const r = await rpc<{ status: string }>(a, 'join_register', { p_token: rs1.join_token, p_name: 'Hugo', p_pin: '000' + (i % 10) });
      expect(r.status).toBe('error');
    }
    await expect(rpc(a, 'join_register', { p_token: rs1.join_token, p_name: 'Hugo', p_pin: '1234' })).rejects.toThrow(/Trop de tentatives/);
  });

  it('nouveau prénom : le bénévole se crée avec son PIN (zéro friction)', async () => {
    const a = await anon();
    const r = await rpc<{ created: boolean }>(a, 'join_register', { p_token: rs1.join_token, p_name: 'Zoé', p_pin: '4321' });
    expect(r.created).toBe(true);
  });

  it('le bénévole lit le catalogue mais ne peut ni modifier un prix ni faire un transfert', async () => {
    const { data } = await vol.from('sale_items').select('id');
    expect(data!.length).toBe(16);
    const { data: upd } = await vol.from('sale_items').update({ price: 0.1 }).eq('id', ids.soda).select();
    expect(upd).toEqual([]);
    await expect(rpc(vol, 'create_transfer', { p: { from_location_id: ids.reserve, to_location_id: ids.c1, lines: [] } })).rejects.toThrow(/Permission/);
  });

  const ticketId = uuid();
  it('vente : décompte selon la nomenclature + perte pression, idempotente', async () => {
    const painBefore = await level('Pain à hot-dog', 'Comptoir 1');
    const futBefore = await level('Fût bière pression', 'Comptoir 1');
    const payload = { id: ticketId, register_session_id: rs1.id, kind: 'vente', payment_method: 'especes', cash_given: 20,
      client_created_at: new Date().toISOString(), device_id: 'test',
      lines: [{ sale_item_id: ids.hotdog, quantity: 2, unit_price: 3 }, { sale_item_id: ids.biere50, quantity: 1, unit_price: 5 }] };
    const r1 = await rpc<{ status: string; total: number }>(vol, 'sync_ticket', { p: payload });
    expect(r1.status).toBe('ok');
    expect(Number(r1.total)).toBe(11);
    // Renvoi du même ticket (retour réseau, double envoi) : aucun doublon
    const r2 = await rpc<{ status: string }>(vol, 'sync_ticket', { p: payload });
    expect(r2.status).toBe('duplicate');
    const [t] = await q<{ n: string; change: string }>(`select count(*)::text n, max(change_given)::text change from tickets where id = $1`, [ticketId]);
    expect(t.n).toBe('1');
    expect(Number(t.change)).toBe(9);
    expect(await level('Pain à hot-dog', 'Comptoir 1')).toBeCloseTo(painBefore - 2);
    // 0,5 L + 5 % de mousse : 0,5 × 0,05 / 0,95 = 0,0263 L
    expect(await level('Fût bière pression', 'Comptoir 1')).toBeCloseTo(futBefore - 0.5 - 0.0263, 3);
  });

  it('annulation : refusée hors délai pour un bénévole, mouvement inverse sinon', async () => {
    const late = uuid();
    await rpc(vol, 'sync_ticket', { p: { id: late, register_session_id: rs1.id, payment_method: 'cb',
      client_created_at: new Date(Date.now() - 5 * 60000).toISOString(), lines: [{ sale_item_id: ids.soda, quantity: 1 }] } });
    await expect(rpc(vol, 'cancel_ticket', { p_ticket_id: late, p_reason: 'erreur' })).rejects.toThrow(/délai/);

    const before = await level('Pain à hot-dog', 'Comptoir 1');
    await expect(rpc(vol, 'cancel_ticket', { p_ticket_id: ticketId, p_reason: '' })).rejects.toThrow(/Motif/);
    const r = await rpc<{ status: string }>(vol, 'cancel_ticket', { p_ticket_id: ticketId, p_reason: 'Client parti' });
    expect(r.status).toBe('ok');
    expect(await level('Pain à hot-dog', 'Comptoir 1')).toBeCloseTo(before + 2);
    // un responsable peut annuler à tout moment
    const r2 = await rpc<{ status: string }>(resp, 'cancel_ticket', { p_ticket_id: late, p_reason: 'Vérifié au terminal' });
    expect(r2.status).toBe('ok');
  });

  it('bénévole : casse et « Il manque… »', async () => {
    const lossId = uuid();
    const before = await level('Canette soda 33 cl', 'Comptoir 1');
    await rpc(vol, 'record_loss', { p: { id: lossId, register_session_id: rs1.id, sale_item_id: ids.soda, quantity: 1, reason: 'Canette percée' } });
    await rpc(vol, 'record_loss', { p: { id: lossId, register_session_id: rs1.id, sale_item_id: ids.soda, quantity: 1 } });
    expect(await level('Canette soda 33 cl', 'Comptoir 1')).toBe(before - 1);
    await expect(rpc(vol, 'record_loss', { p: { id: uuid(), register_session_id: rs1.id, stock_item_id: ids.canette, quantity: 1, type: 'perime' } }))
      .rejects.toThrow(/casse/);

    const reqId = uuid();
    await rpc(vol, 'create_restock_request', { p: { id: reqId, register_session_id: rs1.id, stock_item_id: ids.pain, quantity: 20 } });
    const { data: reqs } = await resp.from('restock_requests').select('status,location_id').eq('id', reqId);
    expect(reqs![0]).toMatchObject({ status: 'en_attente', location_id: ids.c1 });
    const painBefore = await level('Pain à hot-dog', 'Comptoir 1');
    const res = await rpc<{ transfer_id: string }>(resp, 'fulfil_restock_request', { p_id: reqId, p_from_location: ids.reserve, p_quantity: 20 });
    expect(res.transfer_id).toBeTruthy();
    expect(await level('Pain à hot-dog', 'Comptoir 1')).toBe(painBefore + 20);
    const { data: done } = await resp.from('restock_requests').select('status').eq('id', reqId);
    expect(done![0].status).toBe('livre');
  });

  it('offert joueur : valorisé au coût, CA nul, mouvement conso_joueurs', async () => {
    const id = uuid();
    await rpc(vol, 'sync_ticket', { p: { id, register_session_id: rs1.id, kind: 'offert', offert_category: 'joueur',
      client_created_at: new Date().toISOString(), lines: [{ sale_item_id: ids.soda, quantity: 2 }] } });
    const [t] = await q<{ total: string; cost_total: string }>(`select total::text, cost_total::text from tickets where id = $1`, [id]);
    expect(Number(t.total)).toBe(0);
    expect(Number(t.cost_total)).toBeGreaterThan(0.8);
    const [m] = await q<{ type: string }>(`select type from stock_movements where ticket_id = $1`, [id]);
    expect(m.type).toBe('conso_joueurs');
  });

  it('clôture de caisse : écarts automatiques et fin de session du bénévole', async () => {
    const { data: tickets } = await resp.from('tickets').select('total,payment_method,status').eq('register_session_id', rs1.id);
    const cash = tickets!.filter((t) => t.status === 'valide' && t.payment_method === 'especes').reduce((s, t) => s + Number(t.total), 0);
    const res = await rpc<{ expected_cash: number; cash_diff: number; card_diff: number }>(resp, 'close_register_session',
      { p_register_session_id: rs1.id, p_counted_cash: 150 + cash - 2, p_card_terminal_total: 0 });
    expect(Number(res.expected_cash)).toBe(150 + cash);
    expect(Number(res.cash_diff)).toBe(-2);
    const ctx = await rpc<{ device_session: unknown }>(vol, 'my_context');
    expect(ctx.device_session).toBeNull();
    const { data } = await vol.from('sale_items').select('id');
    expect(data).toEqual([]);
  });

  it('hors ligne : un ticket fait AVANT la clôture se synchronise après (marqué tardif), pas après', async () => {
    const id = uuid();
    const r = await rpc<{ late: boolean }>(vol, 'sync_ticket', { p: { id, register_session_id: rs1.id, payment_method: 'cb',
      client_created_at: new Date(Date.now() - 60000).toISOString(), lines: [{ sale_item_id: ids.soda, quantity: 1 }] } });
    expect(r.late).toBe(true);
    await expect(rpc(vol, 'sync_ticket', { p: { id: uuid(), register_session_id: rs1.id, payment_method: 'cb',
      client_created_at: new Date(Date.now() + 60 * 60000).toISOString(), lines: [{ sale_item_id: ids.soda, quantity: 1 }] } }))
      .rejects.toThrow(/terminée/);
  });

  it('tablette : appairage, liste des caisses ouvertes, connexion par PIN', async () => {
    const token = await rpc<string>(resp, 'pair_tablet', { p_club_id: clubId, p_label: 'Tablette bar' });
    const t = await anon();
    const info = await rpc<{ registers: { register_session_id: string; register_name: string }[]; volunteers: string[] }>(t, 'tablet_info', { p_token: token });
    expect(info.registers.map((r) => r.register_name)).toEqual(['Caisse 2']);
    expect(info.volunteers).toContain('Manon');
    const r = await rpc<{ status: string }>(t, 'tablet_join', { p_token: token, p_register_session_id: info.registers[0].register_session_id, p_name: 'Manon', p_pin: '1234' });
    expect(r.status).toBe('ok');
    await expect(rpc(t, 'tablet_info', { p_token: 'mauvais' })).rejects.toThrow(/Tablette/);
  });

  it('clôture de comptoir : comptage, ajustements valorisés, retour en réserve', async () => {
    await rpc(resp, 'create_transfer', { p: { id: uuid(), from_location_id: ids.reserve, to_location_id: ids.c1,
      event_id: ids.event, lines: [{ stock_item_id: ids.canette, quantity: 24 }] } });
    const before = await level('Canette soda 33 cl', 'Comptoir 1');
    expect(before).toBeGreaterThan(10);
    const res = await rpc<{ inventory: { value_diff: number }; transfer: { status: string } }>(resp, 'close_counter', { p: {
      id: uuid(), location_id: ids.c1, event_id: ids.event, return_to_reserve: true, reserve_location_id: ids.reserve,
      lines: [{ stock_item_id: ids.canette, counted_qty: before - 3 }] } });
    expect(Number(res.inventory.value_diff)).toBeLessThan(0);
    expect(res.transfer.status).toBe('ok');
    expect(await level('Canette soda 33 cl', 'Comptoir 1')).toBe(0);
  });

  it('clôture de soirée impossible tant qu\'une caisse est ouverte', async () => {
    await expect(rpc(resp, 'close_event', { p_event_id: ids.event })).rejects.toThrow(/caisse/);
  });
});

describe('réception & CMP', () => {
  it('2 cartons de 24 à 12,00 € : conversion en unités et CMP pondéré', async () => {
    const [{ avg_cost }] = await q<{ avg_cost: string }>(`select avg_cost::text from stock_items where id = $1`, [ids.canette]);
    const [{ total }] = await q<{ total: string }>(`select coalesce(sum(quantity),0)::text total from stock_movements where stock_item_id = $1`, [ids.canette]);
    const [pack] = await q<{ id: string }>(`select id from packagings where stock_item_id = $1`, [ids.canette]);
    const before = await level('Canette soda 33 cl', 'Réserve');
    const res = await rpc<{ total: number }>(resp, 'create_reception', { p: { club_id: clubId, lines: [
      { stock_item_id: ids.canette, packaging_id: pack.id, package_qty: 2, package_price: 12, dlc: null }] } });
    expect(Number(res.total)).toBe(24);
    expect(await level('Canette soda 33 cl', 'Réserve')).toBe(before + 48);
    const expected = (Math.max(Number(total), 0) * Number(avg_cost) + 48 * 0.5) / (Math.max(Number(total), 0) + 48);
    const [{ avg_cost: after }] = await q<{ avg_cost: string }>(`select avg_cost::text from stock_items where id = $1`, [ids.canette]);
    expect(Number(after)).toBeCloseTo(expected, 3);
  });

  it('un bénévole ne peut pas saisir de réception', async () => {
    const a = await anon();
    await expect(rpc(a, 'create_reception', { p: { club_id: clubId, lines: [] } })).rejects.toThrow(/Permission/);
  });
});

describe('inventaire', () => {
  it('écarts calculés, ajustements créés avec motif', async () => {
    const before = await level('Fût bière pression', 'Réserve');
    const res = await rpc<{ value_diff: number }>(resp, 'validate_inventory', { p: { id: uuid(), location_id: ids.reserve,
      reason: 'Inventaire mensuel', lines: [{ stock_item_id: ids.fut, counted_qty: Math.floor(before) - 2 }] } });
    expect(Number(res.value_diff)).toBeLessThan(0);
    expect(await level('Fût bière pression', 'Réserve')).toBe(Math.floor(before) - 2);
  });
});

describe('bilans', () => {
  it('bilan de soirée complet', async () => {
    const [ev] = await q<{ id: string }>(`select id from events where club_id = $1 and status = 'cloturee' order by starts_at desc limit 1`, [clubId]);
    const r = await rpc<Record<string, unknown> & { kpis: Record<string, number>; top_products: unknown[]; slots: unknown[]; previous_avg: { events: number } }>(resp, 'event_report', { p_event_id: ev.id });
    expect(Number(r.kpis.revenue)).toBeGreaterThan(1000);
    expect(r.top_products).toHaveLength(5);
    expect(r.slots.length).toBeGreaterThan(8);
    expect(r.previous_avg.events).toBe(2);
  });

  it('tableau de bord réservé aux permissions bilans', async () => {
    const a = await anon();
    await expect(rpc(a, 'dashboard_stats', { p_club_id: clubId, p_from: '2026-08-01', p_to: '2027-07-31' })).rejects.toThrow(/Permission/);
    const d = await rpc<{ events: unknown[] }>(resp, 'dashboard_stats', { p_club_id: clubId, p_from: '2026-08-01', p_to: '2027-07-31' });
    expect(d.events.length).toBeGreaterThanOrEqual(3);
  });
});
