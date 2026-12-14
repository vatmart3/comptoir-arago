'use client';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge, Modal, Notice, Section, Stat } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Select, Spinner, cx } from '@/components/ui';
import { eur, num, qty, uuid } from '@/lib/format';
import { useSession } from '@/lib/session';
import { computeStock, loadStockData, type Lot, type StockData, type StockRow } from '@/lib/stockCalc';
import { rpc, supabase } from '@/lib/supabase';
import { useLoad } from '@/lib/useLoad';

const dlcDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const inDays = (n: number) => (n < 0 ? `périmé depuis ${-n} j` : n === 0 ? "aujourd'hui" : n === 1 ? 'demain' : `dans ${n} j`);
const matches = (n: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(n)} match${n >= 2 ? 's' : ''}`;

export default function StockPage() {
  const { clubId, can } = useSession();
  const data = useLoad<StockData>(clubId ? () => loadStockData(clubId) : null, [clubId]);
  const [view, setView] = useState('club');
  const [search, setSearch] = useState('');
  const [expire, setExpire] = useState<{ row: StockRow; lot: Lot } | null>(null);

  // Le stock bouge à chaque vente : rechargement discret
  const { reload } = data;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!clubId) return;
    const sb = supabase();
    const bump = () => { if (timer.current) return; timer.current = setTimeout(() => { timer.current = null; reload(true); }, 1500); };
    const ch = sb.channel(`stock-${clubId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'stock_movements', filter: `club_id=eq.${clubId}` }, bump)
      .subscribe();
    const t = setInterval(() => reload(true), 30_000);
    return () => { clearInterval(t); sb.removeChannel(ch); };
  }, [clubId, reload]);

  const rows = useMemo(() => (data.data ? computeStock(data.data) : []), [data.data]);
  if (data.error) return <><PageHeader title="Stock" /><ErrorNote>{data.error}</ErrorNote></>;
  if (!data.data) return <><PageHeader title="Stock" /><Spinner /></>;
  const d = data.data;
  const coverage = Number(d.settings?.order_coverage_matches ?? 2);
  const counters = d.locations;
  const loc = d.locations.find((l) => l.id === view) ?? null;

  const value = rows.reduce((s, r) => s + r.value, 0);
  const ruptures = rows.filter((r) => r.status === 'rupture');
  const belowRows = rows.flatMap((r) => r.below.filter((b) => r.status !== 'rupture' || b.qty > 0).map((b) => ({ row: r, ...b })));
  const shortAutonomy = rows.filter((r) => r.status !== 'rupture' && r.autonomy != null && r.autonomy < coverage);
  const dlcRows = rows.filter((r) => r.dlcStatus);
  const todo = ruptures.length + belowRows.length + shortAutonomy.length + dlcRows.length;

  const q = search.trim().toLowerCase();
  const shown = rows.filter((r) => !q || r.item.name.toLowerCase().includes(q));

  return (
    <>
      <PageHeader title="Stock" sub="En temps réel, calculé à partir du journal des mouvements. Valeur au coût moyen pondéré (CMP)." />

      <div className="mb-10 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Valeur du stock" value={eur(value)} hint="au CMP, tous lieux" />
        <Stat label="Ruptures" value={String(ruptures.length)} hint={ruptures.length ? ruptures.slice(0, 3).map((r) => r.item.name).join(', ') : 'aucune'} />
        <Stat label="Sous le seuil d'alerte" value={String(belowRows.length)} hint={d.eventOpen ? 'réserve et comptoirs' : 'en réserve (comptoirs : pendant les soirées)'} />
        <Stat label="DLC à surveiller" value={String(dlcRows.length)} hint={`sous ${d.settings?.dlc_alert_days ?? 3} jours`} />
      </div>

      <Section title="À traiter" aside={todo ? `${todo} point${todo > 1 ? 's' : ''}` : undefined}>
        {!todo ? <p className="text-steel">Rien à signaler : tout est au-dessus des seuils et aucune DLC n&apos;approche.</p> : (
          <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
            {dlcRows.map((r) => (
              <Alert key={`dlc-${r.item.id}`} tone={r.dlcStatus === 'perime' ? 'ko' : 'warn'} emoji={r.item.emoji}
                text={<><strong>{r.item.name}</strong> : {qty(r.nextLot!.qty, r.item.unit)} à consommer avant le {dlcDate(r.nextLot!.dlc)} ({inDays(r.nextLot!.daysLeft)})</>}
                action={r.dlcStatus === 'perime' && can('inventaires')
                  ? <Button size="sm" variant="ghost" onClick={() => setExpire({ row: r, lot: r.nextLot! })}>Déclarer périmé</Button>
                  : <span className="text-sm text-steel">À mettre en avant en caisse</span>} />
            ))}
            {ruptures.map((r) => (
              <Alert key={`rup-${r.item.id}`} tone="ko" emoji={r.item.emoji}
                text={<><strong>{r.item.name}</strong> : rupture dans tout le club</>}
                action={can('commandes') ? <Link className="text-sm font-semibold text-club underline" href="/gestion/commande">Commander</Link> : null} />
            ))}
            {belowRows.map((b) => (
              <Alert key={`low-${b.row.item.id}-${b.location.id}`} tone="warn" emoji={b.row.item.emoji}
                text={<><strong>{b.row.item.name}</strong> {b.location.kind === 'reserve' ? 'en réserve' : `à ${b.location.name}`} : {qty(b.qty, b.row.item.unit)} pour un seuil de {qty(b.threshold, b.row.item.unit)}</>}
                action={b.location.kind === 'comptoir' && can('transferts')
                  ? <Link className="text-sm font-semibold text-club underline" href={`/gestion/transferts?vers=${b.location.id}&article=${b.row.item.id}`}>Réapprovisionner</Link>
                  : b.location.kind === 'reserve' && can('commandes') ? <Link className="text-sm font-semibold text-club underline" href="/gestion/commande">Commander</Link> : null} />
            ))}
            {shortAutonomy.map((r) => (
              <Alert key={`auto-${r.item.id}`} tone="warn" emoji={r.item.emoji}
                text={<><strong>{r.item.name}</strong> : environ {matches(r.autonomy!)} d&apos;autonomie ({num(r.avgPerEvent!, 1)}{r.item.unit === 'unité' ? '' : ` ${r.item.unit}`} par match en moyenne)</>}
                action={can('commandes') ? <Link className="text-sm font-semibold text-club underline" href="/gestion/commande">Commander</Link> : null} />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Par article" aside={
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Chercher un article" aria-label="Chercher un article" className="h-9 min-w-0 flex-1 sm:w-48 sm:flex-none" />
          <Select value={view} onChange={(e) => setView(e.target.value)} className="h-9 min-w-0 flex-1 sm:w-48 sm:flex-none" aria-label="Vue">
            <option value="club">Tout le club</option>
            {d.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </div>}>
        <div className="relative overflow-x-auto rounded-2xl bg-white ring-1 ring-mist">
          {!loc ? (
            <table className="w-full min-w-[900px] text-left [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap [&_td]:px-2.5 [&_th]:px-2.5 [&_td:first-child]:pl-4 [&_th:first-child]:pl-4">
              <thead className="text-sm text-steel"><tr>
                <th className="px-4 py-2 font-medium">Article</th>
                {counters.map((l) => <th key={l.id} className="px-3 py-2 text-right font-medium">{l.name}</th>)}
                <th className="px-3 py-2 text-right font-medium">Total</th>
                <th className="px-3 py-2 text-right font-medium">Valeur</th>
                <th className="px-3 py-2 text-right font-medium">Par match</th>
                <th className="px-3 py-2 text-right font-medium">Autonomie<span className="sr-only"> en matchs</span></th>
                <th className="px-4 py-2 font-medium">DLC</th>
              </tr></thead>
              <tbody className="divide-y divide-mist">
                {shown.map((r) => (
                  <tr key={r.item.id}>
                    <td className="px-4 py-2.5"><span className="mr-2" aria-hidden>{r.item.emoji}</span><span className="font-semibold">{r.item.name}</span></td>
                    {counters.map((l) => {
                      const v = r.byLoc[l.id] ?? 0;
                      const low = (r.thresholds[l.id] ?? 0) > 0 && v < r.thresholds[l.id];
                      return <td key={l.id} className={cx('px-3 py-2.5 text-right tabular-nums', !v && 'text-steel/60', low && 'font-semibold text-[#a85a00]', v < 0 && 'text-ko')}>{v ? qty(v, '') : '·'}</td>;
                    })}
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{qty(r.total, r.item.unit)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-steel">{eur(r.value)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-steel">{r.avgPerEvent != null ? num(r.avgPerEvent, 1) : '—'}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {r.status === 'rupture' ? <Badge tone="ko">Rupture</Badge>
                        : r.autonomy == null ? <span className="text-steel">—</span>
                        : <span className={cx(r.autonomy < 1 ? 'font-semibold text-ko' : r.autonomy < coverage ? 'font-semibold text-[#a85a00]' : '')} title={matches(r.autonomy)}>{num(r.autonomy, 1)}</span>}
                    </td>
                    <td className="px-4 py-2.5 text-sm">
                      {r.nextLot ? <span className={cx(r.dlcStatus === 'perime' ? 'font-semibold text-ko' : r.dlcStatus === 'bientot' ? 'font-semibold text-[#a85a00]' : 'text-steel')}
                        title={r.lots.map((l) => `${qty(l.qty, r.item.unit)} au ${dlcDate(l.dlc)}`).join(', ')}>
                        {dlcDate(r.nextLot.dlc)}</span> : r.item.perishable ? <span className="text-steel">—</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="border-t-2 border-night font-semibold">
                <td className="px-4 py-2.5">Total</td>
                {counters.map((l) => <td key={l.id} className="px-3 py-2.5 text-right tabular-nums">{eur(rows.reduce((s, r) => s + Math.max(0, r.byLoc[l.id] ?? 0) * Number(r.item.avg_cost), 0))}</td>)}
                <td /><td className="px-3 py-2.5 text-right tabular-nums">{eur(value)}</td><td colSpan={3} />
              </tr></tfoot>
            </table>
          ) : (
            <table className="w-full min-w-[640px] text-left">
              <thead className="text-sm text-steel"><tr>
                <th className="px-4 py-2 font-medium">Article</th>
                <th className="px-3 py-2 text-right font-medium">En stock</th>
                <th className="px-3 py-2 text-right font-medium">Seuil d&apos;alerte</th>
                <th className="px-3 py-2 text-right font-medium">Niveau cible</th>
                <th className="px-3 py-2 text-right font-medium">Valeur</th>
                <th className="px-4 py-2 font-medium">État</th>
              </tr></thead>
              <tbody className="divide-y divide-mist">
                {shown.map((r) => {
                  const v = r.byLoc[loc.id] ?? 0;
                  const th = r.thresholds[loc.id] ?? 0;
                  const par = r.pars[loc.id];
                  return (
                    <tr key={r.item.id}>
                      <td className="px-4 py-2.5"><span className="mr-2" aria-hidden>{r.item.emoji}</span><span className="font-semibold">{r.item.name}</span></td>
                      <td className={cx('px-3 py-2.5 text-right font-semibold tabular-nums', v < 0 && 'text-ko')}>{qty(v, r.item.unit)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-steel">{th ? qty(th, '') : '—'}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-steel">{par != null ? qty(par, '') : '—'}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-steel">{eur(Math.max(0, v) * Number(r.item.avg_cost))}</td>
                      <td className="px-4 py-2.5">{v <= 0 ? (th > 0 || r.total <= 0 ? <Badge tone="ko">Vide</Badge> : <span className="text-steel">—</span>) : th && v < th ? <Badge tone="warn">Sous le seuil</Badge> : <Badge tone="ok">OK</Badge>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <p className="mt-2 text-sm text-steel">
          Autonomie : nombre de matchs couverts par le stock total, d&apos;après la consommation moyenne des 3 derniers matchs. DLC estimées en « premier entré, premier sorti » à partir des réceptions.
        </p>
      </Section>

      {expire ? <ExpireDialog row={expire.row} lot={expire.lot} locations={d.locations} onClose={() => setExpire(null)} onDone={() => { setExpire(null); reload(true); }} /> : null}
    </>
  );
}

function Alert({ tone, emoji, text, action }: { tone: 'ko' | 'warn'; emoji: string | null; text: React.ReactNode; action: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
      <span className={cx('size-2.5 shrink-0 rounded-full', tone === 'ko' ? 'bg-ko' : 'bg-warn')} aria-hidden />
      <span className="text-xl" aria-hidden>{emoji}</span>
      <span className="min-w-[16rem] flex-1">{text}</span>
      {action}
    </li>
  );
}

function ExpireDialog({ row, lot, locations, onClose, onDone }: {
  row: StockRow; lot: Lot; locations: StockData['locations']; onClose: () => void; onDone: () => void;
}) {
  const withStock = locations.filter((l) => (row.byLoc[l.id] ?? 0) > 0);
  const [loc, setLoc] = useState(withStock[0]?.id ?? locations[0]?.id ?? '');
  const [n, setN] = useState(String(Math.min(lot.qty, row.byLoc[withStock[0]?.id ?? ''] ?? lot.qty)).replace('.', ','));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const id = useRef(uuid());
  const value = Number(n.replace(',', '.'));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await rpc('record_loss', { p: { id: id.current, type: 'perime', location_id: loc, stock_item_id: row.item.id, quantity: value, reason: `DLC du ${dlcDate(lot.dlc)} dépassée` } });
      onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open title="Déclarer périmé" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Annuler</Button>
      <Button variant="danger" busy={busy} disabled={!(value > 0) || !loc} onClick={save}>Sortir du stock</Button>
    </>}>
      <p className="mb-4">{row.item.emoji} <strong>{row.item.name}</strong> : DLC du {dlcDate(lot.dlc)} dépassée, environ {qty(lot.qty, row.item.unit)} concernés.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Où se trouve le produit ?">
          <Select value={loc} onChange={(e) => setLoc(e.target.value)}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({qty(row.byLoc[l.id] ?? 0, row.item.unit)})</option>)}
          </Select>
        </Field>
        <Field label={`Quantité jetée (${row.item.unit})`}><Input inputMode="decimal" value={n} onChange={(e) => setN(e.target.value)} /></Field>
      </div>
      <p className="mt-3 text-sm text-steel">La sortie est enregistrée comme « périmé » au coût moyen : elle apparaît dans les pertes du bilan.</p>
      {err ? <div className="mt-3"><Notice tone="ko">{err}</Notice></div> : null}
    </Modal>
  );
}
