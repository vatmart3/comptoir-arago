'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge, ColumnChart, DiffValue, Modal, Notice, RollingNumber, Section, useNow } from '@/components/gestion/kit';
import { Button, ErrorNote, Spinner, cx } from '@/components/ui';
import { board, eur, qty, time } from '@/lib/format';
import { rpc, supabase } from '@/lib/supabase';
import { fetchLevels, must, useClubRefs } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { EventRow } from '@/lib/types';
import { CloseCounterDialog, CloseRegisterDialog, QrDialog, type LiveRegister } from './dialogs';
import { RestockQueue, type RestockRequest } from './RestockQueue';

interface LiveData {
  event: EventRow;
  kpis: { revenue: number; cash: number; card: number; tickets: number; avg_basket: number; margin: number; offered_cost: number; losses_cost: number };
  registers: LiveRegister[];
  per_minute: { minute: string; tickets: number; revenue: number }[];
  requests: RestockRequest[];
  shortages: { location_id: string; location_name: string; stock_item_id: string; item_name: string; unit: string; emoji: string | null; quantity: number; threshold: number }[];
}
interface RegisterTotals { id: string; expected_cash: number | null; counted_cash: number | null; expected_card: number | null; card_terminal_total: number | null }

/** Vue en direct de la soirée pour le responsable. */
export function Live({ event, onClosed }: { event: EventRow; onClosed: () => void }) {
  const refs = useClubRefs(event.club_id);
  const live = useLoad<LiveData>(() => rpc<LiveData>('event_live', { p_event_id: event.id }), [event.id]);
  const extra = useLoad(async () => {
    const [levels, closures, totals] = await Promise.all([
      fetchLevels(event.club_id),
      must<{ location_id: string; value_diff: number | null }[]>(supabase().from('inventory_counts').select('location_id, value_diff').eq('event_id', event.id).eq('kind', 'cloture_comptoir')),
      must<RegisterTotals[]>(supabase().from('register_sessions').select('id, expected_cash, counted_cash, expected_card, card_terminal_total').eq('event_id', event.id)),
    ]);
    return { levels, closures, totals };
  }, [event.id]);

  const [qr, setQr] = useState<LiveRegister | null>(null);
  const [closing, setClosing] = useState<LiveRegister | null>(null);
  const [counter, setCounter] = useState<{ id: string; name: string } | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const tick = useNow(15000);

  // Temps réel (tickets, demandes, caisses) + filet de sécurité toutes les 10 s
  useEffect(() => {
    const sb = supabase();
    let t: ReturnType<typeof setTimeout> | null = null;
    const bump = () => { if (t) return; t = setTimeout(() => { t = null; live.reload(true); extra.reload(true); }, 600); };
    const ch = sb.channel(`live-${event.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets', filter: `event_id=eq.${event.id}` }, bump)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'register_sessions', filter: `event_id=eq.${event.id}` }, bump)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'restock_requests', filter: `club_id=eq.${event.club_id}` }, bump)
      .subscribe();
    const iv = setInterval(() => { live.reload(true); extra.reload(true); }, 10000);
    return () => { clearInterval(iv); if (t) clearTimeout(t); sb.removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id, event.club_id]);

  const reserve = refs.data?.locations.find((l) => l.kind === 'reserve') ?? null;
  const levelsAt = (loc: string) => Object.fromEntries((extra.data?.levels ?? []).filter((l) => l.location_id === loc).map((l) => [l.stock_item_id, Number(l.quantity)]));
  const reserveLevels = reserve ? levelsAt(reserve.id) : {};

  const d = live.data;
  const counters = useMemo(() => {
    const m = new Map<string, { id: string; name: string; regs: LiveRegister[] }>();
    for (const r of d?.registers ?? []) {
      if (!m.has(r.location_id)) m.set(r.location_id, { id: r.location_id, name: r.location_name, regs: [] });
      m.get(r.location_id)!.regs.push(r);
    }
    return [...m.values()];
  }, [d?.registers]);

  if (live.error && !d) return <ErrorNote>{live.error}</ErrorNote>;
  if (!d) return <Spinner />;

  const openRegs = d.registers.filter((r) => r.status === 'ouverte');
  const closedCounters = new Map((extra.data?.closures ?? []).map((c) => [c.location_id, c]));
  const allCountersClosed = counters.every((c) => closedCounters.has(c.id));
  const tickets5 = d.registers.reduce((s, r) => s + Number(r.tickets_5min), 0);

  // 30 dernières minutes, minute par minute (les minutes sans ticket comptent pour zéro)
  const now = Math.max(tick, ...d.per_minute.map((p) => new Date(p.minute).getTime()));
  const minutes = Array.from({ length: 30 }, (_, i) => {
    const m = new Date(Math.floor((now - (29 - i) * 60000) / 60000) * 60000);
    const hit = d.per_minute.find((p) => new Date(p.minute).getTime() === m.getTime());
    return { label: time(m), value: Number(hit?.tickets ?? 0), sub: hit ? eur(hit.revenue) : undefined };
  });

  const endEvent = async () => {
    setBusy(true); setErr(null);
    try { await rpc('close_event', { p_event_id: event.id }); onClosed(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const reload = () => { live.reload(true); extra.reload(true); };

  return (
    <>
      <PageHeader title={event.name}
        sub={<span className="flex items-center gap-2"><Badge tone="live">En direct</Badge> ouverte à {event.opened_at ? time(event.opened_at) : '—'}</span>}
        actions={<>
          <Link href={`/gestion/soirees/${event.id}/bilan`} className="inline-flex h-11 items-center rounded-xl px-4 font-semibold ring-1 ring-night/20">Bilan provisoire</Link>
          <Button variant="dark" onClick={() => setConfirmEnd(true)}>Clôturer la soirée</Button>
        </>} />

      {/* Tableau d'affichage */}
      <div className="mb-10 grid gap-px overflow-hidden rounded-3xl bg-night-3 text-chalk lg:grid-cols-[1.4fr_1fr]">
        <div className="bg-night p-6">
          <p className="text-chalk/70">Chiffre d&apos;affaires</p>
          <p className="scoreboard text-7xl text-board sm:text-8xl"><RollingNumber value={Number(d.kpis.revenue)} format={(v) => `${board(v)} €`} duration={700} /></p>
          <dl className="mt-4 grid grid-cols-3 gap-4 text-sm">
            <div><dt className="text-chalk/60">Espèces</dt><dd className="scoreboard text-3xl">{board(d.kpis.cash)}</dd></div>
            <div><dt className="text-chalk/60">CB</dt><dd className="scoreboard text-3xl">{board(d.kpis.card)}</dd></div>
            <div><dt className="text-chalk/60">Panier moyen</dt><dd className="scoreboard text-3xl">{board(d.kpis.avg_basket)}</dd></div>
          </dl>
        </div>
        <div className="bg-night p-6">
          <div className="flex items-baseline justify-between">
            <p className="text-chalk/70">Tickets par minute</p>
            <p><span className="scoreboard text-4xl">{(tickets5 / 5).toLocaleString('fr-FR', { maximumFractionDigits: 1 })}</span> <span className="text-sm text-chalk/60">sur 5 min</span></p>
          </div>
          <div className="mt-3 [&_.text-steel]:text-chalk/50 [&_.border-mist]:border-white/10 [&_.bg-club]:bg-board">
            <ColumnChart data={minutes} height={110} format={(v) => String(Math.round(v))} ariaLabel="Tickets par minute sur les 30 dernières minutes" />
          </div>
          <p className="mt-2 text-sm text-chalk/60">{d.kpis.tickets} tickets depuis l&apos;ouverture</p>
        </div>
      </div>

      <div className="grid gap-x-8 xl:grid-cols-[1.3fr_1fr]">
        <Section title="Caisses" aside={`${openRegs.length} ouverte${openRegs.length > 1 ? 's' : ''} sur ${d.registers.length}`}>
          <div className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
            {d.registers.map((r) => {
              const tot = extra.data?.totals.find((x) => x.id === r.id);
              const idle = r.last_ticket_at ? Math.round((now - new Date(r.last_ticket_at).getTime()) / 60000) : null;
              return (
                <div key={r.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-4">
                  <div className="min-w-40 flex-1">
                    <p className="font-display text-2xl font-bold leading-none">{r.register_name} <span className="text-base font-medium text-steel">{r.location_name}</span></p>
                    <p className="mt-1 text-sm text-steel">
                      {r.status === 'cloturee' ? 'Clôturée' : r.volunteers ? r.volunteers : 'Personne de connecté'}
                      {r.status === 'ouverte' && idle != null ? `, dernier ticket il y a ${idle} min` : ''}
                    </p>
                  </div>
                  <div className="text-right"><p className="text-xs text-steel">CA</p><p className="font-display text-2xl font-bold tabular-nums">{eur(r.revenue)}</p></div>
                  <div className="text-right"><p className="text-xs text-steel">Tickets</p><p className="font-display text-2xl font-bold tabular-nums">{r.tickets}</p></div>
                  {r.status === 'ouverte' ? (
                    <div className="flex gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setQr(r)}>QR code</Button>
                      <Button size="sm" variant="dark" onClick={() => setClosing(r)}>Clôturer</Button>
                    </div>
                  ) : (
                    <div className="text-right text-sm">
                      <p>Espèces <DiffValue value={tot && tot.counted_cash != null ? Number(tot.counted_cash) - Number(tot.expected_cash) : null} format={eur} /></p>
                      <p>CB <DiffValue value={tot && tot.card_terminal_total != null ? Number(tot.card_terminal_total) - Number(tot.expected_card) : null} format={eur} /></p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Section>

        <Section title="Il manque…" aside={d.requests.length ? `${d.requests.length} demande${d.requests.length > 1 ? 's' : ''}` : undefined}>
          <RestockQueue reserveId={reserve?.id ?? null} onChange={reload}
            requests={d.requests.map((r) => ({ ...r, reserve_qty: reserveLevels[r.stock_item_id] ?? 0 }))}
            empty="Aucune demande des comptoirs pour l'instant." />
        </Section>
      </div>

      <div className="grid gap-x-8 xl:grid-cols-[1.3fr_1fr]">
        <Section title="Comptoirs" aside="Clôture : comptage, écarts, retour en réserve">
          <div className="grid gap-3 sm:grid-cols-2">
            {counters.map((c) => {
              const closed = closedCounters.get(c.id);
              const stillOpen = c.regs.filter((r) => r.status === 'ouverte').length;
              return (
                <div key={c.id} className={cx('rounded-2xl p-4 ring-1', closed ? 'bg-chalk ring-mist' : 'bg-white ring-mist')}>
                  <p className="font-display text-2xl font-bold">{c.name}</p>
                  {closed ? (
                    <p className="mt-1 text-sm">Clôturé, écart <DiffValue value={closed.value_diff} format={eur} tolerance={5} /></p>
                  ) : (
                    <>
                      <p className="mt-1 text-sm text-steel">{stillOpen ? `${stillOpen} caisse${stillOpen > 1 ? 's' : ''} encore ouverte${stillOpen > 1 ? 's' : ''}` : 'Toutes ses caisses sont clôturées'}</p>
                      <Button className="mt-3" size="sm" variant={stillOpen ? 'ghost' : 'primary'} onClick={() => setCounter(c)}>Compter et clôturer</Button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </Section>

        <Section title="Ruptures et stocks bas" aside="Sur les comptoirs ouverts">
          {d.shortages.length ? (
            <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
              {d.shortages.map((s) => (
                <li key={`${s.location_id}:${s.stock_item_id}`} className="flex items-center gap-3 px-4 py-2.5">
                  <span aria-hidden>{s.emoji}</span>
                  <span className="flex-1">{s.item_name} <span className="text-steel">au {s.location_name}</span></span>
                  {Number(s.quantity) <= 0 ? <Badge tone="ko">Épuisé</Badge> : <Badge tone="warn">Reste {qty(s.quantity, s.unit)}</Badge>}
                </li>
              ))}
            </ul>
          ) : <p className="text-steel">Rien à signaler : tous les comptoirs sont au-dessus de leurs seuils.</p>}
        </Section>
      </div>

      <QrDialog reg={qr} onClose={() => setQr(null)} onRegenerated={reload} />
      <CloseRegisterDialog reg={closing} onClose={() => setClosing(null)} onClosed={reload} />
      <CloseCounterDialog open={Boolean(counter)} eventId={event.id} location={counter} reserveId={reserve?.id ?? null}
        items={refs.data?.stockItems ?? []} levels={counter ? levelsAt(counter.id) : {}} onClose={() => setCounter(null)} onClosed={reload} />

      <Modal open={confirmEnd} onClose={() => setConfirmEnd(false)} title="Clôturer la soirée"
        footer={<><Button variant="ghost" onClick={() => setConfirmEnd(false)}>Annuler</Button>
          <Button variant="danger" busy={busy} disabled={openRegs.length > 0} onClick={endEvent}>Clôturer et voir le bilan</Button></>}>
        <div className="grid gap-3">
          {openRegs.length ? <Notice tone="warn">Clôturez d&apos;abord {openRegs.map((r) => r.register_name).join(', ')} (comptage du tiroir et du TPE).</Notice> : null}
          {!allCountersClosed ? <Notice>Comptoirs non comptés : {counters.filter((c) => !closedCounters.has(c.id)).map((c) => c.name).join(', ')}. Vous pouvez clôturer quand même ; le stock restera sur place.</Notice> : null}
          {!openRegs.length ? <p>Les sessions des bénévoles seront fermées et le bilan sera figé.</p> : null}
          {err ? <ErrorNote>{err}</ErrorNote> : null}
        </div>
      </Modal>
    </>
  );
}
