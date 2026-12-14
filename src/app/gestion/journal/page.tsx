'use client';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { ExportButtons } from '@/components/gestion/ExportButtons';
import { Badge, Modal, Notice } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Select, Spinner, cx } from '@/components/ui';
import { dateShort, eur, movementLabels, qty, time } from '@/lib/format';
import { fileStamp } from '@/lib/export';
import { CORRECTABLE, MOVEMENT_GROUPS, loadMovements, movementSheet, movementsQuery, type MovementFilters, type MovementRow } from '@/lib/journal';
import { useSession } from '@/lib/session';
import { rpc, supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';

const PAGE = 100;
const PERIODS = [
  { id: '7j', label: '7 derniers jours', days: 7 },
  { id: '30j', label: '30 derniers jours', days: 30 },
  { id: '90j', label: '3 derniers mois', days: 92 },
  { id: 'tout', label: "Tout l'historique", days: 0 },
];

interface Refs { locations: { id: string; name: string; archived: boolean }[]; items: { id: string; name: string; archived: boolean }[]; events: { id: string; name: string; starts_at: string }[] }

export default function JournalPage() {
  return <Suspense fallback={<Spinner />}><Journal /></Suspense>;
}

function Journal() {
  const { clubId, can } = useSession();
  const params = useSearchParams();
  const [period, setPeriod] = useState(params.get('soiree') ? `ev:${params.get('soiree')}` : params.get('article') ? 'tout' : '30j');
  const [locationId, setLocationId] = useState(params.get('lieu') ?? '');
  const [itemId, setItemId] = useState(params.get('article') ?? '');
  const [group, setGroup] = useState(params.get('type') ?? 'hors_ventes');
  const [more, setMore] = useState({ key: '', n: PAGE });
  const [fixing, setFixing] = useState<MovementRow | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const refs = useLoad<Refs>(clubId ? async () => {
    const sb = supabase();
    const [locations, items, events] = await Promise.all([
      must<Refs['locations']>(sb.from('locations').select('id, name, archived').eq('club_id', clubId).order('sort_order')),
      must<Refs['items']>(sb.from('stock_items').select('id, name, archived').eq('club_id', clubId).order('name')),
      must<Refs['events']>(sb.from('events').select('id, name, starts_at').eq('club_id', clubId).in('status', ['ouverte', 'cloturee']).order('starts_at', { ascending: false })),
    ]);
    return { locations, items, events };
  } : null, [clubId]);

  const filters: MovementFilters = useMemo(() => {
    if (period.startsWith('ev:')) return { eventId: period.slice(3), locationId, itemId, group };
    const p = PERIODS.find((x) => x.id === period);
    return { sinceDays: p?.days || undefined, locationId, itemId, group };
  }, [period, locationId, itemId, group]);
  const key = JSON.stringify(filters);
  // « Afficher plus » repart de la première page quand les filtres changent
  const limit = more.key === key ? more.n : PAGE;

  const list = useLoad<{ rows: MovementRow[]; count: number; reversed: Set<string> }>(clubId ? async () => {
    const { data, error, count } = await movementsQuery(clubId, filters, { count: true }).range(0, limit - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as MovementRow[];
    // mouvements déjà corrigés (une correction pointe vers l'original)
    const ids = rows.filter((r) => !r.reversal_of && CORRECTABLE.includes(r.type)).map((r) => r.id);
    const rev = ids.length
      ? await must<{ reversal_of: string }[]>(supabase().from('stock_movements').select('reversal_of').in('reversal_of', ids))
      : [];
    return { rows, count: count ?? rows.length, reversed: new Set(rev.map((r) => r.reversal_of)) };
  } : null, [clubId, key, limit]);

  const d = list.data;
  const canFix = can('inventaires');
  const r = refs.data;

  return (
    <>
      <PageHeader title="Journal des mouvements"
        sub="Chaque entrée et sortie de stock, dans l'ordre. Rien ne s'efface : une erreur se corrige par un mouvement inverse, avec son motif." />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Field label="Période">
          <Select value={period} onChange={(e) => setPeriod(e.target.value)}>
            {PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            {r?.events.length ? (
              <optgroup label="Soirées">
                {r.events.map((e) => <option key={e.id} value={`ev:${e.id}`}>{e.name} ({dateShort(e.starts_at)})</option>)}
              </optgroup>
            ) : null}
          </Select>
        </Field>
        <Field label="Lieu">
          <Select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">Tous les lieux</option>
            {r?.locations.map((l) => <option key={l.id} value={l.id}>{l.name}{l.archived ? ' (archivé)' : ''}</option>)}
          </Select>
        </Field>
        <Field label="Article">
          <Select value={itemId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">Tous les articles</option>
            {r?.items.map((i) => <option key={i.id} value={i.id}>{i.name}{i.archived ? ' (archivé)' : ''}</option>)}
          </Select>
        </Field>
        <Field label="Type de mouvement">
          <Select value={group} onChange={(e) => setGroup(e.target.value)}>
            {MOVEMENT_GROUPS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </Select>
        </Field>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b-2 border-night pb-2">
        <p className="text-sm text-steel" aria-live="polite">
          {d ? `${d.count.toLocaleString('fr-FR')} mouvement${d.count > 1 ? 's' : ''}` : 'Chargement…'}
        </p>
        <ExportButtons label="Exporter ces mouvements" disabled={!d?.count}
          build={async () => ({ basename: `mouvements-${fileStamp()}`, sheets: [movementSheet(await loadMovements(clubId!, filters))] })} />
      </div>

      {list.error ? <ErrorNote>{list.error}</ErrorNote> : !d ? <Spinner /> : !d.rows.length ? (
        <p className="py-6 text-steel">Aucun mouvement avec ces filtres.</p>
      ) : (
        <>
          <ul className="divide-y divide-mist">
            {d.rows.map((m) => {
              const q = Number(m.quantity);
              const fixed = d.reversed.has(m.id);
              const expanded = open === m.id;
              return (
                <li key={m.id} className={cx(m.reversal_of && 'bg-[#fff8ea]')}>
                  <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : m.id)}
                    className="grid w-full grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-0.5 px-1 py-2.5 text-left hover:bg-mist/40">
                    <span className="min-w-0">
                      <span aria-hidden>{m.stock_items?.emoji} </span>
                      <span className="font-semibold">{m.stock_items?.name}</span>
                      <span className="ml-2 text-sm text-steel">{m.locations?.name}</span>
                    </span>
                    <span className={cx('text-right font-display text-xl font-bold tabular-nums', q > 0 ? 'text-[#0f6b3c]' : 'text-night')}>
                      {q > 0 ? '+' : '−'}{qty(Math.abs(q), m.stock_items?.unit)}
                    </span>
                    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-steel">
                      <span>{dateShort(m.occurred_at)} {time(m.occurred_at)}</span>
                      {m.reversal_of ? <Badge tone="warn">Correction</Badge> : null}
                      <span className="text-night">{movementLabels[m.type] ?? m.type}</span>
                      {m.profiles ? <span>par {m.profiles.display_name}</span> : null}
                      {fixed ? <Badge>Corrigé</Badge> : null}
                    </span>
                    <span className="text-right text-sm tabular-nums text-steel">{eur(q * Number(m.unit_cost))}</span>
                  </button>
                  {expanded ? (
                    <div className="mb-3 ml-1 flex flex-wrap items-end justify-between gap-3 rounded-xl bg-white px-4 py-3 text-sm ring-1 ring-mist">
                      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                        {m.reason ? <><dt className="text-steel">Motif</dt><dd>{m.reason}</dd></> : null}
                        {m.events ? <><dt className="text-steel">Soirée</dt><dd>{m.events.name}</dd></> : null}
                        <dt className="text-steel">Coût unitaire</dt><dd>{eur(m.unit_cost)} (CMP du moment)</dd>
                        <dt className="text-steel">Enregistré</dt><dd>{dateShort(m.created_at)} {time(m.created_at)}</dd>
                      </dl>
                      {canFix && !m.reversal_of && !fixed && CORRECTABLE.includes(m.type) ? (
                        <Button variant="ghost" onClick={() => setFixing(m)}>Corriger ce mouvement</Button>
                      ) : m.type === 'vente' && !m.reversal_of ? (
                        <p className="text-steel">Une vente se corrige en annulant le ticket depuis la caisse.</p>
                      ) : m.type.startsWith('transfert') && !m.reversal_of ? (
                        <p className="text-steel">Un transfert se corrige par le transfert inverse.</p>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {d.rows.length < d.count ? (
            <div className="mt-4 flex justify-center">
              <Button variant="ghost" onClick={() => setMore({ key, n: limit + PAGE })} disabled={list.loading}>
                Afficher {Math.min(PAGE, d.count - d.rows.length)} de plus
              </Button>
            </div>
          ) : null}
        </>
      )}

      <FixDialog key={fixing?.id ?? 'aucun'} movement={fixing} onClose={() => setFixing(null)} onDone={() => { setFixing(null); setOpen(null); void list.reload(true); }} />
    </>
  );
}

function FixDialog({ movement: m, onClose, onDone }: { movement: MovementRow | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!m) return null;
  const q = Number(m.quantity);
  const unit = m.stock_items?.unit;
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      await rpc('reverse_movement', { p_movement_id: m.id, p_reason: reason.trim() });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Corriger un mouvement"
      footer={<>
        <Button variant="ghost" onClick={onClose}>Annuler</Button>
        <Button onClick={submit} disabled={busy || reason.trim().length < 3}>{busy ? 'Enregistrement…' : 'Enregistrer la correction'}</Button>
      </>}>
      <p className="mb-3">
        {movementLabels[m.type] ?? m.type} du {dateShort(m.occurred_at)} à {time(m.occurred_at)} : <strong>{q > 0 ? '+' : '−'}{qty(Math.abs(q), unit)}</strong> de {m.stock_items?.name} ({m.locations?.name}).
      </p>
      <Notice>
        Le mouvement d&apos;origine reste dans le journal. La correction ajoute un mouvement inverse :
        le stock de {m.stock_items?.name} à {m.locations?.name} sera {q > 0 ? 'diminué' : 'augmenté'} de {qty(Math.abs(q), unit)}.
      </Notice>
      <div className="mt-4">
        <Field label="Motif de la correction" hint="Obligatoire, il apparaîtra dans le journal.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex. : saisie en double" autoFocus />
        </Field>
      </div>
      {error ? <div className="mt-3"><ErrorNote>{error}</ErrorNote></div> : null}
    </Modal>
  );
}
