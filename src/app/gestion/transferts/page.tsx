'use client';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge, Modal, Notice, Section } from '@/components/gestion/kit';
import { RestockQueue, type RestockRequest } from '@/components/soiree/RestockQueue';
import { Button, ErrorNote, Field, Input, Select, Spinner, cx } from '@/components/ui';
import { dateTime, qty, uuid } from '@/lib/format';
import { useSession } from '@/lib/session';
import { rpc, supabase } from '@/lib/supabase';
import { fetchLevels, must, useClubRefs } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { Location, StockItem, StockItemLocation } from '@/lib/types';

interface TransferRow {
  id: string; occurred_at: string; note: string | null; from_location_id: string; to_location_id: string; restock_request_id: string | null;
  events: { name: string } | null; profiles: { display_name: string } | null;
  transfer_lines: { id: string; stock_item_id: string; quantity: number }[];
}
interface RequestRow {
  id: string; status: RestockRequest['status']; quantity: number | null; note: string | null; created_at: string;
  location_id: string; stock_item_id: string; stock_items: { name: string; unit: string; emoji: string | null } | null;
  locations: { name: string } | null; profiles: { display_name: string } | null;
}
interface Draft { from: string; to: string; lines: { stock_item_id: string; quantity: number }[]; note?: string; suggest?: boolean }

export default function TransfertsPageWrapper() {
  return <Suspense fallback={<Spinner />}><TransfertsPage /></Suspense>;
}

function TransfertsPage() {
  const { clubId, can } = useSession();
  const refs = useClubRefs(clubId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const levels = useLoad(clubId ? () => fetchLevels(clubId) : null, [clubId]);
  const requests = useLoad<RequestRow[]>(clubId ? () => must(supabase().from('restock_requests')
    .select('id, status, quantity, note, created_at, location_id, stock_item_id, stock_items(name, unit, emoji), locations(name), profiles:requested_by(display_name)')
    .eq('club_id', clubId).in('status', ['en_attente', 'en_cours']).order('created_at')) : null, [clubId]);
  const history = useLoad<TransferRow[]>(clubId ? () => {
    let q = supabase().from('transfers')
      .select('id, occurred_at, note, from_location_id, to_location_id, restock_request_id, events(name), profiles:created_by(display_name), transfer_lines(id, stock_item_id, quantity)')
      .eq('club_id', clubId);
    if (filter) q = q.or(`from_location_id.eq.${filter},to_location_id.eq.${filter}`);
    return must(q.order('occurred_at', { ascending: false }).limit(80));
  } : null, [clubId, filter]);

  // Les demandes arrivent des caisses en direct
  const { reload: reloadRequests } = requests;
  const { reload: reloadLevels } = levels;
  const { reload: reloadHistory } = history;
  const refresh = useCallback(() => { reloadRequests(true); reloadLevels(true); reloadHistory(true); }, [reloadRequests, reloadLevels, reloadHistory]);
  useEffect(() => {
    if (!clubId) return;
    const sb = supabase();
    const ch = sb.channel(`transferts-${clubId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'restock_requests', filter: `club_id=eq.${clubId}` }, refresh)
      .subscribe();
    const t = setInterval(refresh, 15_000);
    return () => { clearInterval(t); sb.removeChannel(ch); };
  }, [clubId, refresh]);

  const locById = useMemo(() => Object.fromEntries((refs.data?.locations ?? []).map((l) => [l.id, l])), [refs.data]);
  const itemById = useMemo(() => Object.fromEntries((refs.data?.stockItems ?? []).map((s) => [s.id, s])), [refs.data]);
  const reserve = refs.data?.locations.find((l) => l.kind === 'reserve') ?? null;
  const levelAt = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of levels.data ?? []) m.set(`${l.location_id}:${l.stock_item_id}`, Number(l.quantity));
    return (loc: string, item: string) => m.get(`${loc}:${item}`) ?? 0;
  }, [levels.data]);

  const firstCounter = refs.data?.locations.find((l) => l.kind === 'comptoir');

  // Lien « Réapprovisionner » depuis la page Stock : transfert prérempli
  const params = useSearchParams();
  const preset = useRef(false);
  useEffect(() => {
    const vers = params.get('vers');
    if (preset.current || !vers || !reserve || !refs.data?.locations.some((l) => l.id === vers)) return;
    preset.current = true;
    const article = params.get('article');
    setDraft({ from: reserve.id, to: vers, lines: article ? [{ stock_item_id: article, quantity: 0 }] : [], suggest: true });
  }, [params, reserve, refs.data]);

  return (
    <>
      <PageHeader title="Transferts et réappro" sub="Ce qui monte de la réserve aux comptoirs, ce qui redescend, et les demandes des caisses."
        actions={can('transferts') && reserve && firstCounter ? <Button onClick={() => setDraft({ from: reserve.id, to: firstCounter.id, lines: [] })}>Nouveau transfert</Button> : null} />
      {refs.error || requests.error || history.error ? <ErrorNote>{refs.error ?? requests.error ?? history.error}</ErrorNote> : null}

      <Section title="Il manque…" aside={requests.data?.length ? `${requests.data.length} demande${requests.data.length > 1 ? 's' : ''} en cours` : undefined}>
        {!requests.data ? <Spinner /> : (
          <RestockQueue reserveId={reserve?.id ?? null} onChange={refresh} empty="Aucune demande des comptoirs. Elles arrivent ici en direct depuis les caisses."
            requests={requests.data.map((r) => ({
              id: r.id, status: r.status, quantity: r.quantity, note: r.note, created_at: r.created_at,
              item_name: r.stock_items?.name ?? '?', unit: r.stock_items?.unit ?? '', emoji: r.stock_items?.emoji ?? null,
              location_name: r.locations?.name ?? '?', location_id: r.location_id, stock_item_id: r.stock_item_id,
              requested_by: r.profiles?.display_name ?? null, reserve_qty: reserve ? levelAt(reserve.id, r.stock_item_id) : 0,
            }))} />
        )}
      </Section>

      <Section title="Historique" aside={
        <label className="flex items-center gap-2">Lieu
          <Select value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 w-48" aria-label="Filtrer par lieu">
            <option value="">Tous</option>
            {refs.data?.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </label>}>
        {!history.data || !refs.data ? <Spinner /> : !history.data.length ? (
          <p className="text-steel">Aucun transfert pour l&apos;instant.</p>
        ) : (
          <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
            {history.data.map((t) => {
              const from = locById[t.from_location_id]?.name ?? 'Lieu archivé';
              const to = locById[t.to_location_id]?.name ?? 'Lieu archivé';
              const units = t.transfer_lines.length;
              return (
                <li key={t.id}>
                  <button onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}
                    className="flex w-full flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-left hover:bg-chalk">
                    <span className="w-32 tabular-nums text-steel">{dateTime(t.occurred_at)}</span>
                    <span className="min-w-52 flex-1 font-semibold">{from} → {to}</span>
                    <span className="text-sm text-steel">{units} article{units > 1 ? 's' : ''}{t.profiles ? `, par ${t.profiles.display_name}` : ''}</span>
                    {t.restock_request_id ? <Badge tone="warn">Demande de réappro</Badge> : null}
                    {t.events ? <Badge>{t.events.name}</Badge> : null}
                  </button>
                  {open === t.id ? (
                    <div className="border-t border-mist bg-chalk/60 px-4 py-3">
                      <ul className="grid gap-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
                        {t.transfer_lines.map((l) => {
                          const it = itemById[l.stock_item_id];
                          return <li key={l.id} className="flex justify-between gap-3 rounded-lg bg-white px-3 py-1.5 ring-1 ring-mist">
                            <span>{it?.emoji} {it?.name ?? 'Article archivé'}</span><span className="font-semibold tabular-nums">{qty(l.quantity, it?.unit)}</span>
                          </li>;
                        })}
                      </ul>
                      {t.note ? <p className="mt-2 text-sm text-steel">Note : {t.note}</p> : null}
                      {can('transferts') && locById[t.from_location_id] && locById[t.to_location_id] ? (
                        <div className="mt-3 flex items-center gap-3">
                          <Button size="sm" variant="ghost" onClick={() => setDraft({
                            from: t.to_location_id, to: t.from_location_id, note: `Correction du transfert du ${dateTime(t.occurred_at)}`,
                            lines: t.transfer_lines.map((l) => ({ stock_item_id: l.stock_item_id, quantity: Number(l.quantity) })),
                          })}>Faire le transfert inverse</Button>
                          <span className="text-sm text-steel">Un transfert ne s&apos;efface pas : on le corrige par un mouvement inverse.</span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {draft && refs.data && clubId ? (
        <TransferDialog key={JSON.stringify(draft)} clubId={clubId} draft={draft} locations={refs.data.locations} items={refs.data.stockItems}
          levelAt={levelAt} onClose={() => setDraft(null)} onDone={() => { setDraft(null); refresh(); }} />
      ) : null}
    </>
  );
}

function TransferDialog({ clubId, draft, locations, items, levelAt, onClose, onDone }: {
  clubId: string; draft: Draft; locations: Location[]; items: StockItem[];
  levelAt: (loc: string, item: string) => number; onClose: () => void; onDone: () => void;
}) {
  const [from, setFrom] = useState(draft.from);
  const [to, setTo] = useState(draft.to);
  const [note, setNote] = useState(draft.note ?? '');
  const [lines, setLines] = useState<{ key: string; stock_item_id: string; quantity: string }[]>(
    draft.lines.length ? draft.lines.map((l) => ({ key: uuid(), stock_item_id: l.stock_item_id, quantity: String(l.quantity).replace('.', ',') }))
      : [{ key: uuid(), stock_item_id: '', quantity: '' }]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const id = useRef(uuid()); // même identifiant si l'on réessaie : jamais de doublon
  const toNum = (s: string) => Number(s.replace(',', '.'));
  const pars = useLoad<StockItemLocation[]>(() => must(supabase().from('stock_item_locations').select('stock_item_id, location_id, alert_threshold, par_level').eq('club_id', clubId)), [clubId]);

  // Quantité proposée : jusqu'au niveau cible (ou deux fois le seuil), sans dépasser le stock au départ
  const suggested = useRef(!draft.suggest);
  useEffect(() => {
    if (suggested.current || !pars.data) return;
    suggested.current = true;
    setLines((ls) => ls.map((l) => {
      if (!l.stock_item_id || toNum(l.quantity) > 0) return l;
      const p = pars.data!.find((x) => x.location_id === to && x.stock_item_id === l.stock_item_id);
      const target = p?.par_level != null ? Number(p.par_level) : Number(p?.alert_threshold ?? 0) * 2;
      const n = Math.min(Math.max(0, target - levelAt(to, l.stock_item_id)), Math.max(0, levelAt(from, l.stock_item_id)));
      return n > 0 ? { ...l, quantity: String(Math.round(n * 1000) / 1000).replace('.', ',') } : { ...l, quantity: '' };
    }));
  }, [pars.data, to, from, levelAt]);

  const valid = lines.filter((l) => l.stock_item_id && toNum(l.quantity) > 0);
  const fromLoc = locations.find((l) => l.id === from);
  const toLoc = locations.find((l) => l.id === to);
  const setLine = (key: string, patch: Partial<{ stock_item_id: string; quantity: string }>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const fill = (rows: { stock_item_id: string; quantity: number }[]) => {
    const kept = lines.filter((l) => l.stock_item_id && !rows.some((r) => r.stock_item_id === l.stock_item_id));
    const next = [...kept, ...rows.map((r) => ({ key: uuid(), stock_item_id: r.stock_item_id, quantity: String(Math.round(r.quantity * 1000) / 1000).replace('.', ',') }))];
    setLines(next.length ? next : [{ key: uuid(), stock_item_id: '', quantity: '' }]);
  };
  // Compléter le lieu d'arrivée jusqu'à ses niveaux cibles (limité à ce qu'il y a au départ)
  const toPar = () => fill((pars.data ?? []).filter((p) => p.location_id === to && p.par_level != null)
    .map((p) => ({ stock_item_id: p.stock_item_id, quantity: Math.min(Number(p.par_level) - levelAt(to, p.stock_item_id), Math.max(0, levelAt(from, p.stock_item_id))) }))
    .filter((r) => r.quantity > 0 && items.some((i) => i.id === r.stock_item_id)));
  // Tout redescendre : tout le restant du lieu de départ
  const all = () => fill(items.map((i) => ({ stock_item_id: i.id, quantity: levelAt(from, i.id) })).filter((r) => r.quantity > 0));
  const hasPars = (pars.data ?? []).some((p) => p.location_id === to && p.par_level != null);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await rpc('create_transfer', { p: {
        id: id.current, from_location_id: from, to_location_id: to, note: note.trim() || null,
        lines: valid.map((l) => ({ stock_item_id: l.stock_item_id, quantity: toNum(l.quantity) })),
      } });
      onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <Modal open wide title="Nouveau transfert" onClose={onClose} footer={<>
      <span className="mr-auto self-center text-steel">{valid.length} article{valid.length > 1 ? 's' : ''}</span>
      <Button variant="ghost" onClick={onClose}>Annuler</Button>
      <Button onClick={save} disabled={busy || !valid.length || from === to}>{busy ? 'Transfert…' : 'Valider le transfert'}</Button>
    </>}>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
        <Field label="Depuis">
          <Select value={from} onChange={(e) => setFrom(e.target.value)}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
        <button type="button" onClick={() => { setFrom(to); setTo(from); }} className="h-11 rounded-xl px-3 text-steel ring-1 ring-mist hover:text-night" aria-label="Échanger départ et arrivée">⇄</button>
        <Field label="Vers">
          <Select value={to} onChange={(e) => setTo(e.target.value)}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
      </div>
      {from === to ? <p className="mt-2 text-sm text-ko">Choisissez deux lieux différents.</p> : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {hasPars && toLoc?.kind === 'comptoir' ? <Button size="sm" variant="ghost" onClick={toPar}>Compléter au niveau cible de {toLoc.name}</Button> : null}
        {fromLoc?.kind === 'comptoir' && toLoc?.kind === 'reserve' ? <Button size="sm" variant="ghost" onClick={all}>Tout redescendre en réserve</Button> : null}
      </div>

      <div className="mt-3 grid gap-2">
        {lines.map((l, i) => {
          const it = items.find((x) => x.id === l.stock_item_id);
          const avail = l.stock_item_id ? levelAt(from, l.stock_item_id) : null;
          const over = avail != null && toNum(l.quantity) > avail;
          return (
            <div key={l.key} className="rounded-xl bg-chalk p-3">
              <div className="grid grid-cols-[1fr_7rem_auto] gap-2">
                <Select value={l.stock_item_id} onChange={(e) => setLine(l.key, { stock_item_id: e.target.value })} aria-label={`Article ${i + 1}`}>
                  <option value="">Article…</option>
                  {items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
                <Input inputMode="decimal" placeholder="Qté" value={l.quantity} className="text-right" aria-label={`Quantité ${i + 1}`}
                  onChange={(e) => setLine(l.key, { quantity: e.target.value })} />
                <button onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [{ key: uuid(), stock_item_id: '', quantity: '' }]))}
                  className="h-11 rounded-xl px-3 text-steel ring-1 ring-mist hover:text-ko" aria-label={`Retirer l'article ${i + 1}`}>✕</button>
              </div>
              {it && avail != null ? (
                <p className={cx('mt-1.5 text-sm', over ? 'text-[#a85a00]' : 'text-steel')}>
                  {fromLoc?.name} : {qty(avail, it.unit)}{toLoc ? `, ${toLoc.name} : ${qty(levelAt(to, it.id), it.unit)}` : ''}
                  {over ? ' (plus que le stock affiché : vérifiez avant de valider)' : ''}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
      <Button size="sm" variant="ghost" className="mt-3" onClick={() => setLines((ls) => [...ls, { key: uuid(), stock_item_id: '', quantity: '' }])}>Ajouter un article</Button>
      <Field label="Note" className="mt-4"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Facultatif" /></Field>
      {err ? <Notice tone="ko">{err}</Notice> : null}
    </Modal>
  );
}
