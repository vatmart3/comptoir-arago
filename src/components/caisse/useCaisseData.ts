'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { kvGet, kvSet, type Op } from '@/lib/offline/queue';
import type { Category, DeviceSession, Recipe, SaleItem, Settings, StockItem } from '@/lib/types';

export interface Catalog {
  categories: Category[];
  saleItems: SaleItem[];
  recipes: Recipe[];
  stockItems: StockItem[];
  thresholds: Record<string, number>;
  settings: Settings | null;
}

export interface Availability { units: number; status: 'ok' | 'low' | 'out' | 'untracked' }

const EMPTY: Catalog = { categories: [], saleItems: [], recipes: [], stockItems: [], thresholds: {}, settings: null };

/**
 * Données de la caisse : catalogue + stock du comptoir.
 * Cache IndexedDB (démarrage hors ligne), temps réel sur les mouvements du comptoir
 * (les autres caisses du même comptoir), et repli par sondage si le temps réel décroche.
 */
export function useCaisseData(ds: DeviceSession | null, ops: Op[]) {
  const [catalog, setCatalog] = useState<Catalog>(EMPTY);
  const [levels, setLevels] = useState<Record<string, number>>({});
  const [levelsAt, setLevelsAt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [realtime, setRealtime] = useState(false);
  const cacheKey = ds ? `caisse:${ds.register_session_id}` : null;
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadLevels = useCallback(async () => {
    if (!ds) return;
    const startedAt = Date.now();
    const { data, error } = await supabase().from('stock_levels').select('stock_item_id,quantity').eq('location_id', ds.location_id);
    if (error || !data) return;
    const map = Object.fromEntries(data.map((r) => [r.stock_item_id, Number(r.quantity)]));
    setLevels(map);
    setLevelsAt(startedAt);
    if (cacheKey) {
      const cached = (await kvGet<{ catalog: Catalog }>(cacheKey)) ?? { catalog: EMPTY };
      await kvSet(cacheKey, { ...cached, levels: map, levelsAt: startedAt });
    }
  }, [ds, cacheKey]);

  const loadCatalog = useCallback(async () => {
    if (!ds) return;
    const sb = supabase();
    const [cats, items, recipes, stock, sil, settings] = await Promise.all([
      sb.from('categories').select('*').eq('club_id', ds.club_id).eq('archived', false).order('sort_order'),
      sb.from('sale_items').select('*').eq('club_id', ds.club_id).eq('active', true).eq('archived', false).order('sort_order'),
      sb.from('recipes').select('id,sale_item_id,stock_item_id,quantity').eq('club_id', ds.club_id),
      sb.from('stock_items').select('*').eq('club_id', ds.club_id).order('sort_order'),
      sb.from('stock_item_locations').select('stock_item_id,alert_threshold').eq('location_id', ds.location_id),
      sb.from('settings').select('*').eq('club_id', ds.club_id).maybeSingle(),
    ]);
    if (cats.error || items.error || recipes.error || stock.error) return;
    const next: Catalog = {
      categories: cats.data as Category[],
      saleItems: (items.data as SaleItem[]).map((i) => ({ ...i, price: Number(i.price) })),
      recipes: (recipes.data as Recipe[]).map((r) => ({ ...r, quantity: Number(r.quantity) })),
      stockItems: stock.data as StockItem[],
      thresholds: Object.fromEntries((sil.data ?? []).map((r) => [r.stock_item_id, Number(r.alert_threshold)])),
      settings: (settings.data as Settings) ?? null,
    };
    setCatalog(next);
    setLoaded(true);
    if (cacheKey) {
      const cached = (await kvGet<Record<string, unknown>>(cacheKey)) ?? {};
      await kvSet(cacheKey, { ...cached, catalog: next });
    }
  }, [ds, cacheKey]);

  // 1) cache local d'abord (démarrage instantané, même sans réseau) 2) réseau
  useEffect(() => {
    if (!cacheKey) return;
    let cancelled = false;
    kvGet<{ catalog?: Catalog; levels?: Record<string, number>; levelsAt?: number }>(cacheKey).then((c) => {
      if (cancelled || !c) return;
      if (c.catalog?.saleItems.length) { setCatalog(c.catalog); setLoaded(true); }
      if (c.levels) { setLevels(c.levels); setLevelsAt(c.levelsAt ?? 0); }
    });
    loadCatalog();
    loadLevels();
    return () => { cancelled = true; };
  }, [cacheKey, loadCatalog, loadLevels]);

  // Temps réel : chaque vente d'une autre caisse du comptoir met à jour les compteurs
  useEffect(() => {
    if (!ds) return;
    const sb = supabase();
    const ch = sb.channel(`stock-${ds.location_id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'stock_movements', filter: `location_id=eq.${ds.location_id}` }, () => {
        if (debounce.current) clearTimeout(debounce.current);
        debounce.current = setTimeout(loadLevels, 600);
      })
      .subscribe((status) => setRealtime(status === 'SUBSCRIBED'));
    const tLevels = setInterval(loadLevels, realtime ? 60000 : 15000);
    const tCatalog = setInterval(loadCatalog, 120000);
    return () => { sb.removeChannel(ch); clearInterval(tLevels); clearInterval(tCatalog); };
  }, [ds, loadLevels, loadCatalog, realtime]);

  const recipesBySale = useMemo(() => {
    const m: Record<string, Recipe[]> = {};
    for (const r of catalog.recipes) (m[r.sale_item_id] ??= []).push(r);
    return m;
  }, [catalog.recipes]);

  const stockById = useMemo(() => Object.fromEntries(catalog.stockItems.map((s) => [s.id, s])), [catalog.stockItems]);
  const rate = Number(catalog.settings?.draft_loss_pct ?? 0) / 100;

  /** Consommation réelle d'un article vendu (perte pression incluse) */
  const consumption = useCallback((saleItemId: string, q: number) => {
    const out: Record<string, number> = {};
    for (const r of recipesBySale[saleItemId] ?? []) {
      const factor = stockById[r.stock_item_id]?.is_draft && rate > 0 ? 1 / (1 - rate) : 1;
      out[r.stock_item_id] = (out[r.stock_item_id] ?? 0) + r.quantity * q * factor;
    }
    return out;
  }, [recipesBySale, stockById, rate]);

  // Stock affiché = stock serveur − opérations locales pas encore prises en compte par le serveur
  const effectiveLevels = useMemo(() => {
    if (!ds) return levels;
    const res = { ...levels };
    const ticketOps = new Map(ops.filter((o) => o.kind === 'ticket').map((o) => [o.id, o]));
    const counted = (o: Op) => o.status === 'pending' || (o.status === 'synced' && (o.synced_at ?? 0) > levelsAt);
    const apply = (lines: { sale_item_id: string; quantity: number }[], sign: number) => {
      for (const l of lines) for (const [sid, q] of Object.entries(consumption(l.sale_item_id, l.quantity))) res[sid] = (res[sid] ?? 0) - sign * q;
    };
    for (const o of ops) {
      if (o.payload.register_session_id !== ds.register_session_id && o.kind !== 'cancel') continue;
      if (!counted(o)) continue;
      if (o.kind === 'ticket') apply(o.payload.lines as { sale_item_id: string; quantity: number }[], 1);
      if (o.kind === 'loss') {
        const p = o.payload as { sale_item_id?: string; stock_item_id?: string; quantity: number };
        if (p.sale_item_id) apply([{ sale_item_id: p.sale_item_id, quantity: p.quantity }], 1);
        else if (p.stock_item_id) res[p.stock_item_id] = (res[p.stock_item_id] ?? 0) - p.quantity;
      }
      if (o.kind === 'cancel') {
        const t = ticketOps.get(o.payload.p_ticket_id as string);
        if (t) apply(t.payload.lines as { sale_item_id: string; quantity: number }[], -1);
      }
    }
    return res;
  }, [levels, levelsAt, ops, ds, consumption]);

  const availability = useCallback((saleItemId: string, inTicket = 0): Availability => {
    const recs = recipesBySale[saleItemId];
    if (!recs?.length) return { units: Infinity, status: 'untracked' };
    let units = Infinity;
    let low = false;
    for (const r of recs) {
      const factor = stockById[r.stock_item_id]?.is_draft && rate > 0 ? 1 / (1 - rate) : 1;
      const lvl = (effectiveLevels[r.stock_item_id] ?? 0) - r.quantity * factor * inTicket;
      units = Math.min(units, Math.floor((lvl + 1e-6) / (r.quantity * factor)));
      if (lvl < (catalog.thresholds[r.stock_item_id] ?? 0)) low = true;
    }
    units = Math.max(units, 0);
    return { units, status: units <= 0 ? 'out' : low ? 'low' : 'ok' };
  }, [recipesBySale, stockById, rate, effectiveLevels, catalog.thresholds]);

  return { catalog, loaded, levels: effectiveLevels, availability, consumption, realtime, reload: () => { loadCatalog(); loadLevels(); } };
}
