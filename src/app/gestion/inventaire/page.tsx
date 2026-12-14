'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge } from '@/components/gestion/kit';
import { ErrorNote, Select, Spinner, cx } from '@/components/ui';
import { dateTime, eur, qty } from '@/lib/format';
import { draftKey, type InventoryDraft } from '@/lib/inventoryDraft';
import { useSession } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { must, useClubRefs } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';

interface CountRow {
  id: string; kind: 'inventaire' | 'cloture_comptoir'; reason: string; value_diff: number; validated_at: string; location_id: string;
  profiles: { display_name: string } | null; events: { name: string } | null;
  inventory_count_lines: { id: string; stock_item_id: string; expected_qty: number; counted_qty: number; diff: number; unit_cost: number }[];
}

export default function InventairePage() {
  const { clubId, can } = useSession();
  const refs = useClubRefs(clubId);
  const [loc, setLoc] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [kind, setKind] = useState<'' | 'inventaire' | 'cloture_comptoir'>('');
  const [drafts, setDrafts] = useState<(InventoryDraft & { location_id: string })[]>([]);
  const list = useLoad<CountRow[]>(clubId ? () => {
    let q = supabase().from('inventory_counts')
      .select('id, kind, reason, value_diff, validated_at, location_id, profiles:created_by(display_name), events(name), inventory_count_lines(id, stock_item_id, expected_qty, counted_qty, diff, unit_cost)')
      .eq('club_id', clubId);
    if (kind) q = q.eq('kind', kind);
    return must(q.order('validated_at', { ascending: false }).limit(60));
  } : null, [clubId, kind]);

  // Inventaires commencés sur cet appareil
  useEffect(() => {
    if (!clubId || !refs.data) return;
    const found = refs.data.locations.flatMap((l) => {
      const raw = localStorage.getItem(draftKey(clubId, l.id));
      if (!raw) return [];
      try { return [{ ...(JSON.parse(raw) as InventoryDraft), location_id: l.id }]; } catch { return []; }
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- lecture unique du stockage local
    setDrafts(found.filter((d) => Object.keys(d.counts).length));
  }, [clubId, refs.data]);

  const locName = (id: string) => refs.data?.locations.find((l) => l.id === id)?.name ?? 'Lieu archivé';
  const item = (id: string) => refs.data?.stockItems.find((s) => s.id === id);
  const firstLoc = loc || refs.data?.locations[0]?.id || '';

  return (
    <>
      <PageHeader title="Inventaire" sub="On compte ce qu'il y a vraiment ; l'écart avec le stock théorique devient un ajustement tracé, valorisé au coût moyen." />
      {refs.error || list.error ? <ErrorNote>{refs.error ?? list.error}</ErrorNote> : null}

      {can('inventaires') && refs.data ? (
        <div className="mb-10 rounded-2xl bg-night p-5 text-chalk">
          <h2 className="font-display text-2xl font-bold">Nouvel inventaire</h2>
          <p className="mt-1 text-chalk/70">Sur téléphone, c&apos;est le plus simple : on se déplace avec. Le comptage est gardé sur l&apos;appareil jusqu&apos;à la validation.</p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Select value={firstLoc} onChange={(e) => setLoc(e.target.value)} className="w-64 text-night" aria-label="Lieu à inventorier">
              {refs.data.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
            <Link href={`/gestion/inventaire/compter?lieu=${firstLoc}`} className="inline-flex h-11 items-center rounded-xl bg-board px-5 font-semibold text-night hover:brightness-105">Commencer le comptage</Link>
          </div>
          {drafts.length ? (
            <ul className="mt-4 grid gap-2">
              {drafts.map((d) => (
                <li key={d.location_id} className="flex flex-wrap items-center gap-3 rounded-xl bg-white/8 px-4 py-3">
                  <span>Comptage en cours : <strong>{locName(d.location_id)}</strong>, {Object.keys(d.counts).length} article{Object.keys(d.counts).length > 1 ? 's' : ''} compté{Object.keys(d.counts).length > 1 ? 's' : ''}, commencé {dateTime(d.started_at)}</span>
                  <Link href={`/gestion/inventaire/compter?lieu=${d.location_id}`} className="ml-auto font-semibold text-board underline">Reprendre</Link>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3 border-b-2 border-night pb-2">
        <h2 className="font-display text-2xl font-bold leading-none">Historique</h2>
        <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="h-9 w-56" aria-label="Type de comptage">
          <option value="">Inventaires et clôtures</option>
          <option value="inventaire">Inventaires</option>
          <option value="cloture_comptoir">Clôtures de comptoir</option>
        </Select>
      </div>
      {!list.data || !refs.data ? <Spinner /> : !list.data.length ? <p className="text-steel">Aucun comptage pour l&apos;instant.</p> : (
        <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
          {list.data.map((c) => {
            const diffs = c.inventory_count_lines.filter((l) => Number(l.diff) !== 0);
            return (
              <li key={c.id}>
                <button onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}
                  className="flex w-full flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-left hover:bg-chalk">
                  <span className="w-32 tabular-nums text-steel">{dateTime(c.validated_at)}</span>
                  <span className="min-w-52 flex-1"><span className="font-semibold">{locName(c.location_id)}</span> <span className="text-steel">{c.reason}</span></span>
                  {c.kind === 'cloture_comptoir' ? <Badge>{c.events?.name ?? 'Clôture'}</Badge> : <Badge tone="ok">Inventaire</Badge>}
                  <span className="text-sm text-steel">{c.inventory_count_lines.length} compté{c.inventory_count_lines.length > 1 ? 's' : ''}, {diffs.length} écart{diffs.length > 1 ? 's' : ''}{c.profiles ? `, par ${c.profiles.display_name}` : ''}</span>
                  <span className={cx('w-28 text-right font-semibold tabular-nums', Number(c.value_diff) < 0 ? 'text-ko' : Number(c.value_diff) > 0 ? 'text-[#13824a]' : '')}>
                    {Number(c.value_diff) > 0 ? '+' : ''}{eur(c.value_diff)}</span>
                </button>
                {open === c.id ? (
                  <div className="relative overflow-x-auto border-t border-mist bg-chalk/60 px-4 py-3">
                    <table className="w-full min-w-[560px] text-sm">
                      <thead className="text-steel"><tr><th className="py-1 text-left font-medium">Article</th><th className="py-1 text-right font-medium">Théorique</th>
                        <th className="py-1 text-right font-medium">Compté</th><th className="py-1 text-right font-medium">Écart</th><th className="py-1 text-right font-medium">Valeur</th></tr></thead>
                      <tbody className="divide-y divide-mist">
                        {[...c.inventory_count_lines].sort((a, b) => Math.abs(b.diff * b.unit_cost) - Math.abs(a.diff * a.unit_cost)).map((l) => {
                          const it = item(l.stock_item_id);
                          const d = Number(l.diff);
                          return (
                            <tr key={l.id} className={cx(!d && 'text-steel')}>
                              <td className="py-1.5">{it?.emoji} {it?.name ?? 'Article archivé'}</td>
                              <td className="py-1.5 text-right tabular-nums">{qty(l.expected_qty, it?.unit)}</td>
                              <td className="py-1.5 text-right tabular-nums">{qty(l.counted_qty, it?.unit)}</td>
                              <td className={cx('py-1.5 text-right font-semibold tabular-nums', d < 0 ? 'text-ko' : d > 0 ? 'text-[#13824a]' : '')}>{d > 0 ? '+' : ''}{qty(d, '')}</td>
                              <td className="py-1.5 text-right tabular-nums">{d ? eur(d * Number(l.unit_cost)) : '—'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <p className="mt-2 text-sm text-steel">Un inventaire validé ne se modifie pas : en cas d&apos;erreur, refaites un comptage, il corrigera l&apos;écart.</p>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {!can('inventaires') ? <p className="mt-4 text-sm text-steel">Votre rôle permet de consulter les inventaires, pas d&apos;en faire.</p> : null}
    </>
  );
}
