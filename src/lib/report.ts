import type { EventRow } from './types';

export interface Kpis {
  revenue: number; cash: number; card: number; tickets: number; avg_basket: number; cost: number; margin: number;
  offered_cost: number; offered_value: number; losses_cost: number; items_sold: number;
}
export interface EventReport {
  event: EventRow;
  timezone: string;
  kpis: Kpis;
  previous_avg: { events: number; revenue: number | null; tickets: number | null; avg_basket: number | null; margin: number | null; offered_cost: number | null; losses_cost: number | null };
  top_products: { sale_item_id: string; name: string; qty: number; revenue: number; margin: number }[];
  all_products: { sale_item_id: string; name: string; qty: number; revenue: number; cost: number }[];
  slots: { slot: string; tickets: number; revenue: number }[];
  registers: {
    id: string; register_name: string; location_name: string; status: string; opening_float: number;
    expected_cash: number | null; counted_cash: number | null; cash_diff: number | null;
    expected_card: number | null; card_terminal_total: number | null; card_diff: number | null;
    tickets: number; revenue: number; cancelled: number; late: number;
  }[];
  losses: { type: string; value: number; movements: number }[];
  offered: { offert_category: 'benevole' | 'joueur' | 'invite' | null; tickets: number; cost: number; value: number }[];
  counter_closures: { id: string; location_name: string; value_diff: number; validated_at: string;
    lines: { name: string; unit: string; expected: number; counted: number; diff: number; value: number }[] }[];
  restock_requests: number;
  cancelled_tickets: number;
}

export const offertLabels: Record<string, string> = { benevole: 'Bénévoles', joueur: 'Joueurs', invite: 'Invités' };

/** Écart en % par rapport à une référence (null si pas de référence). */
export function pctDelta(v: number, ref: number | null | undefined) {
  if (ref == null || Number(ref) === 0) return null;
  return ((Number(v) - Number(ref)) / Math.abs(Number(ref))) * 100;
}

/** Créneaux de 15 min complets, du premier au dernier ticket (les créneaux vides comptent). */
export function fillSlots(slots: EventReport['slots']) {
  if (!slots.length) return [];
  const t = slots.map((s) => new Date(s.slot).getTime());
  const start = Math.min(...t), end = Math.max(...t);
  const out: { at: Date; tickets: number; revenue: number }[] = [];
  for (let x = start; x <= end; x += 15 * 60000) {
    const hit = slots.find((s) => new Date(s.slot).getTime() === x);
    out.push({ at: new Date(x), tickets: Number(hit?.tickets ?? 0), revenue: Number(hit?.revenue ?? 0) });
  }
  return out;
}
