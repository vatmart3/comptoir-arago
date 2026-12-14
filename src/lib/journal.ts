import { fetchAll, type Sheet } from './export';
import { movementLabels } from './format';
import { supabase } from './supabase';

/** Une ligne du journal des mouvements, avec ses libellés. */
export interface MovementRow {
  id: string; stock_item_id: string; location_id: string; quantity: number; type: string; reason: string | null;
  unit_cost: number; occurred_at: string; created_at: string; reversal_of: string | null; event_id: string | null;
  ticket_id: string | null; transfer_id: string | null; reception_id: string | null; inventory_count_id: string | null;
  stock_items: { name: string; unit: string; emoji: string | null } | null;
  locations: { name: string } | null;
  profiles: { display_name: string } | null;
  events: { name: string } | null;
}
export const MOVEMENT_SELECT = 'id, stock_item_id, location_id, quantity, type, reason, unit_cost, occurred_at, created_at, reversal_of, event_id, ticket_id, transfer_id, reception_id, inventory_count_id, stock_items(name, unit, emoji), locations(name), profiles(display_name), events(name)';

/** Familles de mouvements proposées dans le filtre « Type ». */
export const MOVEMENT_GROUPS: { id: string; label: string; types?: string[] }[] = [
  { id: 'hors_ventes', label: 'Tout sauf les ventes' },
  { id: 'tout', label: 'Tous les mouvements' },
  { id: 'ventes', label: 'Ventes', types: ['vente'] },
  { id: 'receptions', label: 'Réceptions et retours', types: ['reception', 'retour_fournisseur'] },
  { id: 'transferts', label: 'Transferts', types: ['transfert_sortie', 'transfert_entree'] },
  { id: 'pertes', label: 'Casse, périmés, pression', types: ['perte_casse', 'perime', 'perte_pression'] },
  { id: 'offerts', label: 'Offerts et consommations', types: ['offert', 'conso_benevoles', 'conso_joueurs'] },
  { id: 'inventaire', label: "Écarts d'inventaire", types: ['ajustement_inventaire'] },
  { id: 'corrections', label: 'Corrections' },
];

/** Mouvements que l'on corrige ici ; une vente s'annule depuis la caisse, un transfert par le transfert inverse. */
export const CORRECTABLE = ['reception', 'retour_fournisseur', 'perte_casse', 'perime', 'perte_pression', 'offert', 'conso_benevoles', 'conso_joueurs', 'ajustement_inventaire'];

export interface MovementFilters { sinceDays?: number; from?: string | null; to?: string | null; eventId?: string | null; locationId?: string | null; itemId?: string | null; group?: string }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function movementsQuery(clubId: string, f: MovementFilters, opts?: { count?: boolean }): any {
  let q = supabase().from('stock_movements').select(MOVEMENT_SELECT, opts?.count ? { count: 'exact' } : undefined).eq('club_id', clubId);
  if (f.eventId) q = q.eq('event_id', f.eventId);
  else {
    if (f.sinceDays) q = q.gte('occurred_at', new Date(Date.now() - f.sinceDays * 86400_000).toISOString());
    if (f.from) q = q.gte('occurred_at', f.from);
    if (f.to) q = q.lt('occurred_at', f.to);
  }
  if (f.locationId) q = q.eq('location_id', f.locationId);
  if (f.itemId) q = q.eq('stock_item_id', f.itemId);
  const g = MOVEMENT_GROUPS.find((x) => x.id === (f.group ?? 'hors_ventes'));
  if (g?.types) q = q.in('type', g.types);
  else if (g?.id === 'hors_ventes') q = q.neq('type', 'vente');
  else if (g?.id === 'corrections') q = q.not('reversal_of', 'is', null);
  return q.order('occurred_at', { ascending: false }).order('created_at', { ascending: false }).order('id');
}

export const movementSheet = (rows: MovementRow[]): Sheet<MovementRow> => ({
  name: 'Mouvements',
  rows,
  columns: [
    { header: 'Date', type: 'date', value: (m) => m.occurred_at },
    { header: 'Article', width: 26, value: (m) => m.stock_items?.name },
    { header: 'Unité', value: (m) => m.stock_items?.unit },
    { header: 'Lieu', width: 16, value: (m) => m.locations?.name },
    { header: 'Type', width: 20, value: (m) => (m.reversal_of ? `Correction (${movementLabels[m.type] ?? m.type})` : movementLabels[m.type] ?? m.type) },
    { header: 'Quantité', type: 'number', value: (m) => Number(m.quantity) },
    { header: 'Coût unitaire (CMP)', type: 'number', value: (m) => Number(m.unit_cost) },
    { header: 'Valeur', type: 'money', value: (m) => Math.round(Number(m.quantity) * Number(m.unit_cost) * 100) / 100 },
    { header: 'Soirée', width: 22, value: (m) => m.events?.name },
    { header: 'Par', width: 16, value: (m) => m.profiles?.display_name },
    { header: 'Motif', width: 36, value: (m) => m.reason },
    { header: 'Identifiant', width: 38, value: (m) => m.id },
  ],
});

export async function loadMovements(clubId: string, f: MovementFilters): Promise<MovementRow[]> {
  return fetchAll<MovementRow>((a, b) => movementsQuery(clubId, f).range(a, b));
}

// ---------------------------------------------------------------- ventes
interface SaleLine {
  id: string; name: string; quantity: number; unit_price: number; line_total: number; unit_cost: number;
  tickets: {
    id: string; client_created_at: string; kind: string; payment_method: string | null; offert_category: string | null;
    status: string; register_id: string; event_id: string; profiles: { display_name: string } | null;
  };
}
const payLabels: Record<string, string> = { especes: 'Espèces', cb: 'Carte' };
const offertLabels: Record<string, string> = { benevole: 'Bénévole', joueur: 'Joueur', invite: 'Invité' };

export async function loadSalesSheet(clubId: string, from: string, to: string): Promise<Sheet<SaleLine>> {
  const sb = supabase();
  const [lines, events, registers] = await Promise.all([
    fetchAll<SaleLine>((a, b) => sb.from('ticket_lines')
      .select('id, name, quantity, unit_price, line_total, unit_cost, tickets!inner(id, client_created_at, kind, payment_method, offert_category, status, register_id, event_id, profiles!tickets_profile_id_fkey(display_name))')
      .eq('club_id', clubId).gte('tickets.client_created_at', from).lt('tickets.client_created_at', to)
      .order('client_created_at', { referencedTable: 'tickets', ascending: true }).order('id').range(a, b)),
    fetchAll<{ id: string; name: string }>((a, b) => sb.from('events').select('id, name').eq('club_id', clubId).order('id').range(a, b)),
    fetchAll<{ id: string; name: string }>((a, b) => sb.from('registers').select('id, name').eq('club_id', clubId).order('id').range(a, b)),
  ]);
  const ev = new Map(events.map((e) => [e.id, e.name]));
  const rg = new Map(registers.map((r) => [r.id, r.name]));
  // l'ordre d'une table embarquée ne trie pas la table principale : on trie ici
  lines.sort((x, y) => x.tickets.client_created_at.localeCompare(y.tickets.client_created_at) || x.tickets.id.localeCompare(y.tickets.id));
  return {
    name: 'Ventes',
    rows: lines,
    columns: [
      { header: 'Date', type: 'date', value: (l) => l.tickets.client_created_at },
      { header: 'Soirée', width: 22, value: (l) => ev.get(l.tickets.event_id) },
      { header: 'Caisse', width: 14, value: (l) => rg.get(l.tickets.register_id) },
      { header: 'Vendeur', width: 16, value: (l) => l.tickets.profiles?.display_name },
      { header: 'Ticket', value: (l) => l.tickets.id.slice(0, 8) },
      { header: 'Type', value: (l) => (l.tickets.kind === 'vente' ? 'Vente' : `Offert (${offertLabels[l.tickets.offert_category ?? ''] ?? ''})`) },
      { header: 'Paiement', value: (l) => payLabels[l.tickets.payment_method ?? ''] ?? '' },
      { header: 'Produit', width: 24, value: (l) => l.name },
      { header: 'Quantité', type: 'number', value: (l) => Number(l.quantity) },
      { header: 'Prix unitaire', type: 'money', value: (l) => Number(l.unit_price) },
      { header: 'Total', type: 'money', value: (l) => Number(l.line_total) },
      { header: 'Coût', type: 'money', value: (l) => Math.round(Number(l.unit_cost) * Number(l.quantity) * 100) / 100 },
      { header: 'Marge', type: 'money', value: (l) => Math.round((Number(l.line_total) - Number(l.unit_cost) * Number(l.quantity)) * 100) / 100 },
      { header: 'Statut', value: (l) => (l.tickets.status === 'valide' ? 'Validé' : 'Annulé') },
    ],
  };
}

// ---------------------------------------------------------------- état du stock
interface StockStateRow { item: string; unit: string; location: string; kind: string; quantity: number; avg_cost: number }

export async function loadStockSheet(clubId: string): Promise<Sheet<StockStateRow>> {
  const sb = supabase();
  const [levels, items, locations] = await Promise.all([
    fetchAll<{ location_id: string; stock_item_id: string; quantity: number }>((a, b) => sb.from('stock_levels')
      .select('location_id, stock_item_id, quantity').eq('club_id', clubId).order('stock_item_id').order('location_id').range(a, b)),
    fetchAll<{ id: string; name: string; unit: string; avg_cost: number; archived: boolean }>((a, b) => sb.from('stock_items')
      .select('id, name, unit, avg_cost, archived').eq('club_id', clubId).order('name').range(a, b)),
    fetchAll<{ id: string; name: string; kind: string; sort_order: number }>((a, b) => sb.from('locations')
      .select('id, name, kind, sort_order').eq('club_id', clubId).order('sort_order').range(a, b)),
  ]);
  const it = new Map(items.map((i) => [i.id, i]));
  const lo = new Map(locations.map((l) => [l.id, l]));
  const rows = levels.filter((l) => Number(l.quantity) !== 0 && it.has(l.stock_item_id) && lo.has(l.location_id)).map((l) => {
    const i = it.get(l.stock_item_id)!; const loc = lo.get(l.location_id)!;
    return { item: i.name, unit: i.unit, location: loc.name, kind: loc.kind === 'reserve' ? 'Réserve' : 'Comptoir', quantity: Number(l.quantity), avg_cost: Number(i.avg_cost), order: loc.sort_order };
  }).sort((a, b) => a.item.localeCompare(b.item, 'fr') || a.order - b.order);
  return {
    name: 'Stock',
    rows,
    columns: [
      { header: 'Article', width: 26, value: (r) => r.item },
      { header: 'Unité', value: (r) => r.unit },
      { header: 'Lieu', width: 16, value: (r) => r.location },
      { header: 'Type de lieu', value: (r) => r.kind },
      { header: 'Quantité', type: 'number', value: (r) => r.quantity },
      { header: 'CMP', type: 'money', value: (r) => r.avg_cost },
      { header: 'Valeur', type: 'money', value: (r) => Math.round(r.quantity * r.avg_cost * 100) / 100 },
    ],
  };
}
