'use client';
import { useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Notice, Section } from '@/components/gestion/kit';
import { Button, ErrorNote, Spinner, cx, inputCls } from '@/components/ui';
import { dateLong, eur, qty, time, uuid } from '@/lib/format';
import { rpc, supabase } from '@/lib/supabase';
import { fetchLevels, must, useClubRefs } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { EventRow, StockLevel } from '@/lib/types';

interface Suggestion { location_id: string; stock_item_id: string; avg_per_event: number; current_qty: number; suggested: number }

/** Ouverture d'une soirée : caisses, fonds de caisse, transferts réserve → comptoirs suggérés. */
export function Opening({ event, onOpened }: { event: EventRow; onOpened: () => void }) {
  const refs = useClubRefs(event.club_id);
  const data = useLoad(async () => {
    const [levels, suggestions, floats] = await Promise.all([
      fetchLevels(event.club_id),
      rpc<Suggestion[]>('opening_suggestions', { p_club_id: event.club_id }),
      must<{ register_id: string; opening_float: number }[]>(supabase().from('register_sessions')
        .select('register_id, opening_float').eq('club_id', event.club_id).order('opened_at', { ascending: false }).limit(30)),
    ]);
    return { levels, suggestions, floats };
  }, [event.club_id]);

  if (refs.error || data.error) return <ErrorNote>{refs.error ?? data.error}</ErrorNote>;
  if (!refs.data || !data.data) return <Spinner />;
  return <OpeningForm event={event} refs={refs.data} levels={data.data.levels} suggestions={data.data.suggestions} floats={data.data.floats} onOpened={onOpened} />;
}

function OpeningForm({ event, refs, levels, suggestions, floats, onOpened }: {
  event: EventRow; refs: NonNullable<ReturnType<typeof useClubRefs>['data']>; levels: StockLevel[]; suggestions: Suggestion[];
  floats: { register_id: string; opening_float: number }[]; onOpened: () => void;
}) {
  const reserve = refs.locations.find((l) => l.kind === 'reserve');
  const lastFloat = (id: string) => floats.find((f) => f.register_id === id)?.opening_float ?? 100;
  const [regs, setRegs] = useState<Record<string, { on: boolean; float: string }>>(() =>
    Object.fromEntries(refs.registers.map((r) => [r.id, { on: true, float: String(lastFloat(r.id)) }])));
  const [qtys, setQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries(suggestions.filter((s) => s.suggested > 0).map((s) => [`${s.location_id}:${s.stock_item_id}`, String(s.suggested)])));
  const [added, setAdded] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const transferIds = useRef<Record<string, string>>({});

  const level = (loc: string, item: string) => Number(levels.find((l) => l.location_id === loc && l.stock_item_id === item)?.quantity ?? 0);
  const itemById = useMemo(() => Object.fromEntries(refs.stockItems.map((s) => [s.id, s])), [refs.stockItems]);
  const counters = useMemo(() => {
    const ids = new Set(refs.registers.filter((r) => regs[r.id]?.on).map((r) => r.location_id));
    return refs.locations.filter((l) => ids.has(l.id) && l.kind === 'comptoir');
  }, [refs, regs]);

  const rowsFor = (loc: string) => {
    const ids = new Set([...suggestions.filter((s) => s.location_id === loc).map((s) => s.stock_item_id), ...(added[loc] ?? [])]);
    return [...ids].map((id) => itemById[id]).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  };
  const val = (loc: string, item: string) => Number((qtys[`${loc}:${item}`] ?? '').replace(',', '.')) || 0;

  // Contrôle : on ne transfère pas plus que ce que contient la réserve
  const shortages = useMemo(() => {
    if (!reserve) return [];
    const need: Record<string, number> = {};
    for (const c of counters) for (const it of refs.stockItems) need[it.id] = (need[it.id] ?? 0) + val(c.id, it.id);
    return Object.entries(need).filter(([id, n]) => n > 0 && n > level(reserve.id, id) + 1e-9)
      .map(([id, n]) => ({ item: itemById[id], need: n, have: level(reserve.id, id) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qtys, counters, reserve]);

  const selected = refs.registers.filter((r) => regs[r.id]?.on);

  const open = async () => {
    if (!reserve) { setErr('Aucune réserve n\'est définie pour le club.'); return; }
    setBusy(true); setErr(null);
    try {
      await rpc('open_event', {
        p_event_id: event.id,
        p_registers: selected.map((r) => ({ register_id: r.id, opening_float: Number(regs[r.id].float.replace(',', '.')) || 0 })),
      });
      for (const c of counters) {
        const lines = rowsFor(c.id).map((it) => ({ stock_item_id: it.id, quantity: val(c.id, it.id) })).filter((l) => l.quantity > 0);
        if (!lines.length) continue;
        transferIds.current[c.id] ??= uuid();
        await rpc('create_transfer', { p: {
          id: transferIds.current[c.id], from_location_id: reserve.id, to_location_id: c.id, event_id: event.id,
          note: `Ouverture ${event.name}`, lines,
        } });
      }
      onOpened();
    } catch (e) {
      setErr(`${e instanceof Error ? e.message : String(e)}. Vous pouvez relancer : rien ne sera compté deux fois.`);
    } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title={event.name} sub={`${dateLong(event.starts_at)}, coup d'envoi ${time(event.starts_at)}`} />

      <Section title="Caisses ouvertes ce soir" aside="Le fonds de caisse est repris de la dernière soirée">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {refs.registers.map((r) => {
            const st = regs[r.id];
            const loc = refs.locations.find((l) => l.id === r.location_id);
            return (
              <div key={r.id} className={cx('rounded-2xl p-4 ring-1 transition', st.on ? 'bg-white ring-club' : 'bg-chalk ring-mist opacity-70')}>
                <label className="flex cursor-pointer items-center gap-3">
                  <input type="checkbox" checked={st.on} onChange={(e) => setRegs((s) => ({ ...s, [r.id]: { ...st, on: e.target.checked } }))}
                    className="size-5 accent-[var(--club-primary)]" />
                  <span className="font-display text-2xl font-bold leading-none">{r.name}</span>
                  <span className="text-sm text-steel">{loc?.name}</span>
                </label>
                <label className="mt-3 flex items-center gap-2 text-sm">
                  <span className="text-steel">Fonds de caisse</span>
                  <input inputMode="decimal" value={st.float} disabled={!st.on} aria-label={`Fonds de caisse ${r.name}`}
                    onChange={(e) => setRegs((s) => ({ ...s, [r.id]: { ...st, float: e.target.value } }))}
                    className={cx(inputCls, 'h-9 w-24 text-right tabular-nums')} />
                  <span>€</span>
                </label>
              </div>
            );
          })}
        </div>
      </Section>

      <Section title="Mise en place des comptoirs" aside="Suggestion : moyenne des 3 derniers matchs + 15 %, moins ce qui y est déjà">
        {!reserve ? <Notice tone="warn">Créez d&apos;abord une réserve dans les réglages.</Notice> : null}
        <div className="grid gap-6 xl:grid-cols-2">
          {counters.map((c) => {
            const rows = rowsFor(c.id);
            const others = refs.stockItems.filter((s) => !rows.some((r) => r.id === s.id));
            return (
              <div key={c.id} className="rounded-2xl bg-white ring-1 ring-mist">
                <h3 className="border-b border-mist px-4 py-3 font-display text-2xl font-bold">{c.name}</h3>
                <table className="w-full text-sm">
                  <thead className="text-steel">
                    <tr><th className="px-4 py-2 text-left font-medium">Article</th>
                      <th className="px-2 py-2 text-right font-medium">Moy. / match</th>
                      <th className="px-2 py-2 text-right font-medium">Déjà là</th>
                      <th className="px-4 py-2 text-right font-medium">À monter</th></tr>
                  </thead>
                  <tbody className="divide-y divide-mist">
                    {rows.map((it) => {
                      const s = suggestions.find((x) => x.location_id === c.id && x.stock_item_id === it.id);
                      const k = `${c.id}:${it.id}`;
                      return (
                        <tr key={it.id}>
                          <td className="px-4 py-2"><span className="mr-1">{it.emoji}</span>{it.name}</td>
                          <td className="px-2 py-2 text-right tabular-nums text-steel">{s ? qty(s.avg_per_event, it.unit) : '—'}</td>
                          <td className="px-2 py-2 text-right tabular-nums text-steel">{qty(level(c.id, it.id), it.unit)}</td>
                          <td className="px-4 py-1.5 text-right">
                            <input inputMode="decimal" value={qtys[k] ?? ''} placeholder="0" aria-label={`${it.name} vers ${c.name}`}
                              onChange={(e) => setQtys((q) => ({ ...q, [k]: e.target.value }))}
                              className={cx(inputCls, 'h-9 w-20 text-right tabular-nums')} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {others.length ? (
                  <div className="border-t border-mist px-4 py-3">
                    <select value="" onChange={(e) => e.target.value && setAdded((a) => ({ ...a, [c.id]: [...(a[c.id] ?? []), e.target.value] }))}
                      className={cx(inputCls, 'h-9 w-auto text-sm')} aria-label={`Ajouter un article à ${c.name}`}>
                      <option value="">Ajouter un article…</option>
                      {others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        {shortages.length ? (
          <div className="mt-4"><Notice tone="warn">
            La réserve ne suffit pas pour : {shortages.map((s) => `${s.item?.name} (demandé ${qty(s.need, s.item?.unit)}, en réserve ${qty(s.have, s.item?.unit)})`).join(' ; ')}.
            Le transfert passera quand même : l&apos;écart apparaîtra en stock négatif dans la réserve.
          </Notice></div>
        ) : null}
      </Section>

      <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-mist bg-chalk/95 px-4 py-3 backdrop-blur lg:-mx-8 lg:px-8">
        <p className="text-sm text-steel">
          {selected.length} caisse{selected.length > 1 ? 's' : ''}, fonds total {eur(selected.reduce((s, r) => s + (Number(regs[r.id].float.replace(',', '.')) || 0), 0))}
        </p>
        <div className="flex items-center gap-3">
          {err ? <ErrorNote>{err}</ErrorNote> : null}
          <Button size="lg" busy={busy} disabled={!selected.length} onClick={open}>Ouvrir la soirée</Button>
        </div>
      </div>
    </>
  );
}
