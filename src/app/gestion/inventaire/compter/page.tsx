'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { Modal, Notice } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Spinner, cx } from '@/components/ui';
import { eur, qty, uuid } from '@/lib/format';
import { draftKey, type InventoryDraft } from '@/lib/inventoryDraft';
import { useSession } from '@/lib/session';
import { rpc, supabase } from '@/lib/supabase';
import { fetchLevels, must, useClubRefs } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { Packaging, StockItem } from '@/lib/types';

const toN = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')));

export default function CompterPage() {
  return <Suspense fallback={<Spinner />}><Compter /></Suspense>;
}

function Compter() {
  const { clubId, can } = useSession();
  const router = useRouter();
  const lieu = useSearchParams().get('lieu') ?? '';
  const refs = useClubRefs(clubId);
  const packs = useLoad<Packaging[]>(clubId ? () => must(supabase().from('packagings').select('*').eq('club_id', clubId).eq('archived', false)) : null, [clubId]);
  const [draft, setDraft] = useState<InventoryDraft | null>(null);
  const [showExpected, setShowExpected] = useState(false);
  const [search, setSearch] = useState('');
  const [review, setReview] = useState(false);
  const [done, setDone] = useState<{ value: number; diffs: number } | null>(null);
  const levels = useLoad(clubId ? () => fetchLevels(clubId) : null, [clubId]);

  // Reprise du comptage enregistré sur l'appareil
  useEffect(() => {
    if (!clubId || !lieu || draft) return;
    const raw = localStorage.getItem(draftKey(clubId, lieu));
    let d: InventoryDraft | null = null;
    try { d = raw ? JSON.parse(raw) : null; } catch { d = null; }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initialisation depuis le stockage local
    setDraft(d ?? { id: uuid(), reason: `Inventaire du ${new Date().toLocaleDateString('fr-FR')}`, started_at: new Date().toISOString(), counts: {} });
  }, [clubId, lieu, draft]);
  useEffect(() => {
    if (clubId && lieu && draft && !done) localStorage.setItem(draftKey(clubId, lieu), JSON.stringify(draft));
  }, [clubId, lieu, draft, done]);

  const location = refs.data?.locations.find((l) => l.id === lieu) ?? null;
  const packOf = useMemo(() => {
    const m = new Map<string, Packaging>();
    for (const p of packs.data ?? []) if (!m.has(p.stock_item_id) || p.is_default) m.set(p.stock_item_id, p);
    return m;
  }, [packs.data]);
  const level = (id: string) => Number(levels.data?.find((l) => l.location_id === lieu && l.stock_item_id === id)?.quantity ?? 0);

  if (!can('inventaires')) return <Notice tone="warn">Votre rôle ne permet pas de faire un inventaire.</Notice>;
  if (refs.error) return <ErrorNote>{refs.error}</ErrorNote>;
  if (!refs.data || !draft || !packs.data || !levels.data) return <Spinner />;
  if (!location) return <Notice tone="ko">Lieu introuvable. <Link className="underline" href="/gestion/inventaire">Retour</Link></Notice>;

  const items = refs.data.stockItems;
  const counted = (it: StockItem): number | null => {
    const c = draft.counts[it.id];
    if (!c) return null;
    const p = toN(c.packs), l = toN(c.loose);
    if (p == null && l == null) return null;
    return (p ?? 0) * Number(packOf.get(it.id)?.units ?? 0) + (l ?? 0);
  };
  const set = (id: string, patch: Partial<{ packs: string; loose: string }>) =>
    setDraft((d) => d && ({ ...d, counts: { ...d.counts, [id]: { ...(d.counts[id] ?? { packs: '', loose: '' }), ...patch } } }));
  const clear = (id: string) => setDraft((d) => { if (!d) return d; const c = { ...d.counts }; delete c[id]; return { ...d, counts: c }; });
  const nCounted = items.filter((it) => counted(it) != null).length;
  const q = search.trim().toLowerCase();
  const shown = items.filter((it) => !q || it.name.toLowerCase().includes(q));

  if (done) {
    return (
      <div className="mx-auto max-w-lg py-10 text-center">
        <p className="font-display text-5xl font-bold">Inventaire validé</p>
        <p className="mt-3 text-lg">{location.name} : {done.diffs} écart{done.diffs > 1 ? 's' : ''}, valorisé{done.diffs > 1 ? 's' : ''} à <strong className={cx(done.value < 0 ? 'text-ko' : '')}>{done.value > 0 ? '+' : ''}{eur(done.value)}</strong> au coût moyen.</p>
        <p className="mt-1 text-steel">Le stock est maintenant égal à ce que vous avez compté.</p>
        <Button className="mt-6" onClick={() => router.push('/gestion/inventaire')}>Retour aux inventaires</Button>
      </div>
    );
  }

  return (
    <div className="pb-28">
      <div className="mb-5">
        <div className="flex items-center justify-between gap-3">
          <Link href="/gestion/inventaire" className="text-sm text-steel underline">Inventaires</Link>
          <button className="text-sm text-steel underline hover:text-ko" onClick={() => {
            if (!confirm('Abandonner ce comptage ? Les quantités saisies seront perdues.')) return;
            localStorage.removeItem(draftKey(clubId!, lieu)); router.push('/gestion/inventaire');
          }}>Abandonner le comptage</button>
        </div>
        <h1 className="mt-1 font-display text-4xl font-bold leading-none sm:text-5xl">Comptage : {location.name}</h1>
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field label="Motif"><Input value={draft.reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value })} /></Field>
        <label className="flex h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={showExpected} onChange={(e) => setShowExpected(e.target.checked)} className="size-4" />
          Afficher le stock théorique
        </label>
      </div>
      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Chercher un article" aria-label="Chercher un article" className="mb-4" />
      {!showExpected ? <p className="mb-4 text-sm text-steel">Comptage à l&apos;aveugle : comptez ce que vous voyez, sans regarder le théorique. Un champ vide signifie « pas compté ».</p> : null}

      <ul className="grid gap-2">
        {shown.map((it) => {
          const p = packOf.get(it.id);
          const c = draft.counts[it.id] ?? { packs: '', loose: '' };
          const total = counted(it);
          const unit = it.unit === 'unité' ? '' : it.unit;
          return (
            <li key={it.id} className={cx('rounded-2xl bg-white p-3 ring-1', total != null ? 'ring-club/40' : 'ring-mist')}>
              <div className="flex items-center gap-2">
                <span className="text-2xl" aria-hidden>{it.emoji}</span>
                <span className="flex-1 font-semibold">{it.name}</span>
                {showExpected ? <span className="text-sm text-steel">théorique {qty(level(it.id), it.unit)}</span> : null}
                {total != null ? <button onClick={() => clear(it.id)} className="text-sm text-steel underline" aria-label={`Effacer ${it.name}`}>Effacer</button> : null}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                {p ? (
                  <Stepper label={`${p.name} (${it.name})`} suffix={p.name.toLowerCase()} value={c.packs}
                    onChange={(v) => set(it.id, { packs: v })} />
                ) : null}
                <Stepper label={p ? `Au détail (${it.name})` : `${it.name} compté`} suffix={p ? `${unit || 'à l’unité'} en plus` : unit || 'unités'}
                  value={c.loose} onChange={(v) => set(it.id, { loose: v })} decimal={it.unit !== 'unité'} />
                {total != null ? <span className="ml-auto font-display text-2xl font-bold tabular-nums">= {qty(total, it.unit)}</span> : null}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-mist bg-white/95 px-4 py-3 backdrop-blur lg:left-[248px]">
        <div className="mx-auto flex max-w-5xl items-center gap-3">
          <span className="tabular-nums"><strong>{nCounted}</strong> / {items.length} compté{nCounted > 1 ? 's' : ''}</span>
          <Button className="ml-auto" disabled={!nCounted || !draft.reason.trim()} onClick={() => { levels.reload(true); setReview(true); }}>Vérifier les écarts</Button>
        </div>
      </div>

      {review ? (
        <Review items={items} counted={counted} level={level} locationName={location.name} draft={draft} locationId={lieu}
          onClose={() => setReview(false)}
          onDone={(r) => { localStorage.removeItem(draftKey(clubId!, lieu)); setReview(false); setDone(r); }} />
      ) : null}
    </div>
  );
}

function Stepper({ label, suffix, value, onChange, decimal }: { label: string; suffix: string; value: string; onChange: (v: string) => void; decimal?: boolean }) {
  const n = toN(value) ?? 0;
  const btn = 'size-11 shrink-0 rounded-xl bg-chalk text-xl font-bold text-night ring-1 ring-mist active:scale-95';
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" className={btn} onClick={() => onChange(String(Math.max(0, n - 1)))} aria-label={`Un de moins : ${label}`}>−</button>
      <Input inputMode={decimal ? 'decimal' : 'numeric'} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}
        className="w-20 text-center text-lg font-semibold tabular-nums" placeholder="·" />
      <button type="button" className={btn} onClick={() => onChange(String(n + 1))} aria-label={`Un de plus : ${label}`}>+</button>
      <span className="ml-1 text-sm text-steel">{suffix}</span>
    </div>
  );
}

function Review({ items, counted, level, locationName, draft, locationId, onClose, onDone }: {
  items: StockItem[]; counted: (it: StockItem) => number | null; level: (id: string) => number; locationName: string;
  draft: InventoryDraft; locationId: string; onClose: () => void; onDone: (r: { value: number; diffs: number }) => void;
}) {
  const [zero, setZero] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const notCounted = items.filter((it) => counted(it) == null);
  const lines = items.flatMap((it) => {
    const c = counted(it) ?? (zero ? 0 : null);
    if (c == null) return [];
    const exp = level(it.id);
    return [{ it, counted: c, expected: exp, diff: c - exp, value: (c - exp) * Number(it.avg_cost) }];
  });
  const withDiff = lines.filter((l) => Math.abs(l.diff) > 0.0001).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const total = withDiff.reduce((s, l) => s + l.value, 0);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await rpc<{ value_diff: number; status: string }>('validate_inventory', { p: {
        id: draft.id, location_id: locationId, kind: 'inventaire', reason: draft.reason.trim(),
        lines: lines.map((l) => ({ stock_item_id: l.it.id, counted_qty: l.counted })),
      } });
      onDone({ value: Number(r.value_diff ?? total), diffs: withDiff.length });
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open wide title="Vérifier les écarts" onClose={onClose} footer={<>
      <span className="basis-full self-center sm:mr-auto sm:basis-auto">Écart total <strong className={cx('tabular-nums', total < 0 && 'text-ko')}>{total > 0 ? '+' : ''}{eur(total)}</strong></span>
      <Button variant="ghost" onClick={onClose}>Recompter</Button>
      <Button busy={busy} onClick={save}>Valider l&apos;inventaire</Button>
    </>}>
      <p className="mb-3">{locationName} : {lines.length} article{lines.length > 1 ? 's' : ''} compté{lines.length > 1 ? 's' : ''}, {withDiff.length} écart{withDiff.length > 1 ? 's' : ''}.</p>
      {withDiff.length ? (
        <table className="w-full text-sm">
          <thead className="text-steel"><tr><th className="py-1 text-left font-medium">Article</th><th className="py-1 text-right font-medium">Théorique</th>
            <th className="py-1 text-right font-medium">Compté</th><th className="py-1 text-right font-medium">Écart</th><th className="py-1 text-right font-medium">Valeur</th></tr></thead>
          <tbody className="divide-y divide-mist">
            {withDiff.map((l) => (
              <tr key={l.it.id}>
                <td className="py-1.5">{l.it.emoji} {l.it.name}</td>
                <td className="py-1.5 text-right tabular-nums">{qty(l.expected, l.it.unit)}</td>
                <td className="py-1.5 text-right tabular-nums">{qty(l.counted, l.it.unit)}</td>
                <td className={cx('py-1.5 text-right font-semibold tabular-nums', l.diff < 0 ? 'text-ko' : 'text-[#13824a]')}>{l.diff > 0 ? '+' : ''}{qty(l.diff, '')}</td>
                <td className="py-1.5 text-right tabular-nums">{eur(l.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <Notice tone="ok">Aucun écart : le stock compté correspond au théorique.</Notice>}
      {withDiff.some((l) => Math.abs(l.diff) >= Math.max(5, Math.abs(l.expected) * 0.2)) ? (
        <div className="mt-3"><Notice tone="warn">Certains écarts sont importants : un recomptage rapide de ces articles évite une correction à tort.</Notice></div>
      ) : null}
      {notCounted.length ? (
        <div className="mt-4 rounded-xl bg-chalk p-3 text-sm">
          <p><strong>{notCounted.length} non compté{notCounted.length > 1 ? 's' : ''}</strong> : {notCounted.slice(0, 8).map((i) => i.name).join(', ')}{notCounted.length > 8 ? '…' : ''}</p>
          <label className="mt-2 flex items-center gap-2">
            <input type="checkbox" checked={zero} onChange={(e) => setZero(e.target.checked)} className="size-4" />
            Ils sont absents de {locationName} : les compter à 0
          </label>
          {!zero ? <p className="mt-1 text-steel">Sinon, leur stock reste inchangé.</p> : null}
        </div>
      ) : null}
      {err ? <div className="mt-3"><Notice tone="ko">{err}</Notice></div> : null}
    </Modal>
  );
}
