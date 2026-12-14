'use client';
import { supabase } from './supabase';
import { must } from './useClubRefs';
import type { Location, Packaging, Settings, StockItem, StockItemLocation, StockLevel, Supplier } from './types';

export interface Lot { dlc: string; qty: number; daysLeft: number }
export interface StockRow {
  item: StockItem;
  total: number;
  value: number;
  byLoc: Record<string, number>;
  thresholds: Record<string, number>;
  pars: Record<string, number | null>;
  below: { location: Location; qty: number; threshold: number }[];
  avgPerEvent: number | null;
  autonomy: number | null;
  status: 'rupture' | 'alerte' | 'ok';
  lots: Lot[];
  nextLot: Lot | null;
  dlcStatus: 'perime' | 'bientot' | null;
}
export interface StockData {
  items: StockItem[]; locations: Location[]; levels: StockLevel[]; sil: StockItemLocation[];
  consumption: { stock_item_id: string; location_id: string; avg_per_event: number; events_count: number }[];
  packagings: Packaging[]; suppliers: Supplier[]; settings: Settings | null;
  receptionLines: { stock_item_id: string; quantity: number; dlc: string | null; received_at: string }[];
  /** Une soirée est ouverte : les seuils des comptoirs comptent (entre deux matchs, les comptoirs sont vides) */
  eventOpen: boolean;
}

export async function loadStockData(clubId: string): Promise<StockData> {
  const sb = supabase();
  const [items, locations, levels, sil, consumption, packagings, suppliers, settings, lines, open] = await Promise.all([
    must<StockItem[]>(sb.from('stock_items').select('*').eq('club_id', clubId).eq('archived', false).order('sort_order').order('name')),
    must<Location[]>(sb.from('locations').select('*').eq('club_id', clubId).eq('archived', false).order('sort_order')),
    must<StockLevel[]>(sb.from('stock_levels').select('location_id, stock_item_id, quantity').eq('club_id', clubId)),
    must<StockItemLocation[]>(sb.from('stock_item_locations').select('stock_item_id, location_id, alert_threshold, par_level').eq('club_id', clubId)),
    must<StockData['consumption']>(sb.rpc('consumption_stats', { p_club_id: clubId, p_last_n: 3 })),
    must<Packaging[]>(sb.from('packagings').select('*').eq('club_id', clubId).eq('archived', false)),
    must<Supplier[]>(sb.from('suppliers').select('*').eq('club_id', clubId).eq('archived', false).order('name')),
    must<Settings | null>(sb.from('settings').select('*').eq('club_id', clubId).maybeSingle()),
    must<{ stock_item_id: string; quantity: number; dlc: string | null; receptions: { received_at: string } | null }[]>(
      sb.from('reception_lines').select('stock_item_id, quantity, dlc, receptions!inner(received_at)').eq('club_id', clubId)
        .order('received_at', { ascending: false, referencedTable: 'receptions' }).limit(1000)),
    sb.from('events').select('id', { count: 'exact', head: true }).eq('club_id', clubId).eq('status', 'ouverte'),
  ]);
  return {
    items, locations, levels, sil, consumption, packagings, suppliers, settings, eventOpen: (open.count ?? 0) > 0,
    receptionLines: lines.map((l) => ({ stock_item_id: l.stock_item_id, quantity: Number(l.quantity), dlc: l.dlc, received_at: l.receptions?.received_at ?? '' })),
  };
}

const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
export const daysUntil = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - today().getTime()) / 86_400_000);

/**
 * Lots encore en stock, estimés en « premier entré, premier sorti » :
 * le stock restant correspond aux réceptions les plus récentes.
 */
export function remainingLots(total: number, lines: StockData['receptionLines']): Lot[] {
  let left = total;
  const lots: Lot[] = [];
  for (const l of [...lines].sort((a, b) => b.received_at.localeCompare(a.received_at))) {
    if (left <= 0.0001) break;
    const take = Math.min(l.quantity, left);
    left -= take;
    if (l.dlc) lots.push({ dlc: l.dlc, qty: take, daysLeft: daysUntil(l.dlc) });
  }
  // fusionne les lots de même DLC, du plus urgent au plus lointain
  const merged = new Map<string, Lot>();
  for (const lot of lots) {
    const m = merged.get(lot.dlc);
    if (m) m.qty += lot.qty; else merged.set(lot.dlc, { ...lot });
  }
  return [...merged.values()].sort((a, b) => a.dlc.localeCompare(b.dlc));
}

export function computeStock(d: StockData): StockRow[] {
  const alertDays = d.settings?.dlc_alert_days ?? 3;
  return d.items.map((item) => {
    const byLoc: Record<string, number> = {};
    for (const l of d.levels) if (l.stock_item_id === item.id) byLoc[l.location_id] = Number(l.quantity);
    const thresholds: Record<string, number> = {};
    const pars: Record<string, number | null> = {};
    for (const s of d.sil) if (s.stock_item_id === item.id) { thresholds[s.location_id] = Number(s.alert_threshold); pars[s.location_id] = s.par_level == null ? null : Number(s.par_level); }
    const total = d.locations.reduce((s, l) => s + (byLoc[l.id] ?? 0), 0);
    const cons = d.consumption.filter((c) => c.stock_item_id === item.id);
    const avgPerEvent = cons.length ? cons.reduce((s, c) => s + Number(c.avg_per_event), 0) : null;
    const autonomy = avgPerEvent && avgPerEvent > 0 ? Math.max(0, total) / avgPerEvent : null;
    const below = d.locations
      .filter((l) => (l.kind === 'reserve' || d.eventOpen) && (thresholds[l.id] ?? 0) > 0 && (byLoc[l.id] ?? 0) < thresholds[l.id])
      .map((l) => ({ location: l, qty: byLoc[l.id] ?? 0, threshold: thresholds[l.id] }));
    const lots = item.perishable ? remainingLots(Math.max(0, total), d.receptionLines.filter((l) => l.stock_item_id === item.id)) : [];
    const nextLot = lots[0] ?? null;
    return {
      item, total, value: Math.max(0, total) * Number(item.avg_cost), byLoc, thresholds, pars, below, avgPerEvent, autonomy,
      status: total <= 0.0001 ? 'rupture' : below.length || (autonomy != null && autonomy < 1) ? 'alerte' : 'ok',
      lots, nextLot,
      dlcStatus: nextLot ? (nextLot.daysLeft < 0 ? 'perime' : nextLot.daysLeft <= alertDays ? 'bientot' : null) : null,
    };
  });
}

// ---------------------------------------------------------------------
// Liste de commande
// ---------------------------------------------------------------------
export interface OrderLine {
  row: StockRow;
  supplierId: string | null;
  pack: Packaging | null;
  target: number;      // stock visé après livraison (unités de stock)
  need: number;        // manque (unités de stock)
  packs: number;       // quantité proposée (colis, ou unités si pas de colis)
  unitPrice: number;   // prix d'un colis (ou d'une unité)
  reason: string;
}

/**
 * Stock visé = conso moyenne × nombre de matchs à couvrir + seuil de la réserve,
 * et jamais moins que la somme des seuils d'alerte de tous les lieux.
 */
export function computeOrder(d: StockData, rows: StockRow[]): OrderLine[] {
  const coverage = Number(d.settings?.order_coverage_matches ?? 2);
  const reserve = d.locations.find((l) => l.kind === 'reserve');
  const out: OrderLine[] = [];
  for (const row of rows) {
    const reserveThreshold = reserve ? row.thresholds[reserve.id] ?? 0 : 0;
    const sumThresholds = Object.values(row.thresholds).reduce((s, n) => s + n, 0);
    const fromUse = (row.avgPerEvent ?? 0) * coverage + reserveThreshold;
    const target = Math.max(fromUse, sumThresholds);
    const need = target - Math.max(0, row.total);
    if (need <= 0.0001) continue;
    const packs = d.packagings.filter((p) => p.stock_item_id === row.item.id);
    const pack = packs.find((p) => p.is_default) ?? packs[0] ?? null;
    // arrondi au centième avant l'arrondi supérieur : la moyenne arrondie ne doit pas ajouter un colis
    const qty = Math.ceil(Math.round((pack ? need / Number(pack.units) : need) * 100) / 100);
    const unitPrice = pack ? Number(pack.default_price ?? Number(pack.units) * Number(row.item.avg_cost)) : Number(row.item.avg_cost);
    const reason = row.avgPerEvent
      ? `${fmt(row.avgPerEvent)} par match × ${fmt(coverage)}${reserveThreshold ? ` + seuil ${fmt(reserveThreshold)}` : ''}`
      : `seuils d'alerte : ${fmt(sumThresholds)}`;
    out.push({ row, supplierId: row.item.default_supplier_id ?? pack?.supplier_id ?? null, pack, target, need, packs: qty, unitPrice, reason });
  }
  return out;
}
const fmt = (n: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(n);

/** Numéro au format international pour un lien WhatsApp (France par défaut). */
export function whatsappNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let p = phone.replace(/[^\d+]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  else if (p.startsWith('00')) p = p.slice(2);
  else if (p.startsWith('0') && p.length === 10) p = `33${p.slice(1)}`;
  return p.length >= 8 ? p : null;
}
