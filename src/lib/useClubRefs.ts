'use client';
import { supabase } from './supabase';
import { useLoad } from './useLoad';
import type { Location, Register, Settings, StockItem, StockLevel } from './types';

export interface ClubRefs {
  locations: Location[];
  registers: Register[];
  stockItems: StockItem[];
  settings: Settings | null;
}

async function must<T>(p: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data as T;
}

/** Référentiels du club (emplacements, caisses, articles stockés, réglages). */
export function useClubRefs(clubId: string | null) {
  return useLoad<ClubRefs>(clubId ? async () => {
    const sb = supabase();
    const [locations, registers, stockItems, settings] = await Promise.all([
      must<Location[]>(sb.from('locations').select('*').eq('club_id', clubId).eq('archived', false).order('sort_order')),
      must<Register[]>(sb.from('registers').select('*').eq('club_id', clubId).eq('archived', false).order('sort_order')),
      must<StockItem[]>(sb.from('stock_items').select('*').eq('club_id', clubId).eq('archived', false).order('name')),
      must<Settings | null>(sb.from('settings').select('*').eq('club_id', clubId).maybeSingle()),
    ]);
    return { locations, registers, stockItems, settings };
  } : null, [clubId]);
}

export async function fetchLevels(clubId: string): Promise<StockLevel[]> {
  return must<StockLevel[]>(supabase().from('stock_levels').select('location_id, stock_item_id, quantity').eq('club_id', clubId));
}

export { must };
