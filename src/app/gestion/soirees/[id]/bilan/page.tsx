'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge, ColumnChart, DiffValue, Notice, RollingNumber, Section, Stat } from '@/components/gestion/kit';
import { Button, ErrorNote, Spinner } from '@/components/ui';
import { board, dateLong, eur, eur0, movementLabels, qty, time } from '@/lib/format';
import { fillSlots, offertLabels, pctDelta, type EventReport } from '@/lib/report';
import { useSession } from '@/lib/session';
import { rpc } from '@/lib/supabase';
import { useLoad } from '@/lib/useLoad';

export default function BilanPage() {
  const { id } = useParams<{ id: string }>();
  const { membership } = useSession();
  const rep = useLoad<EventReport>(() => rpc<EventReport>('event_report', { p_event_id: id }), [id]);
  const [pdfBusy, setPdfBusy] = useState(false);

  if (rep.error) return <ErrorNote>{rep.error}</ErrorNote>;
  if (!rep.data) return <Spinner />;
  const r = rep.data;
  const k = r.kpis;
  const prev = r.previous_avg;
  const live = r.event.status === 'ouverte';
  const slots = fillSlots(r.slots);
  const peak = slots.reduce((b, s, i) => (s.revenue > (slots[b]?.revenue ?? -1) ? i : b), 0);
  const marginPct = Number(k.revenue) ? (Number(k.margin) / Number(k.revenue)) * 100 : 0;
  const cashShare = Number(k.revenue) ? (Number(k.cash) / (Number(k.cash) + Number(k.card))) * 100 : 0;
  const topMax = Math.max(1, ...r.top_products.map((p) => Number(p.qty)));
  // les offerts sortent aussi du stock (types offert / conso_*) : on les montre par catégorie, pas en double
  const OFFERT_TYPES = ['offert', 'conso_benevoles', 'conso_joueurs'];
  const realLosses = r.losses.filter((l) => !OFFERT_TYPES.includes(l.type));
  const lossTotal = realLosses.reduce((s, l) => s + Number(l.value), 0) + r.offered.reduce((s, o) => s + Number(o.cost), 0);

  const exportPdf = async () => {
    if (!membership) return;
    setPdfBusy(true);
    try {
      const { eventReportPdf } = await import('@/lib/pdf/eventReport');
      const doc = eventReportPdf(r, membership.club);
      doc.save(`bilan-${r.event.name.toLowerCase().replace(/[^a-z0-9]+/gi, '-')}-${r.event.starts_at.slice(0, 10)}.pdf`);
    } finally { setPdfBusy(false); }
  };

  return (
    <>
      <PageHeader title={r.event.name} sub={`${dateLong(r.event.starts_at)}${r.event.closed_at ? `, clôturée à ${time(r.event.closed_at)}` : ''}`}
        actions={<>
          {live ? <Link href={`/gestion/soirees/${id}`} className="inline-flex h-11 items-center rounded-xl px-4 font-semibold ring-1 ring-night/20">Retour au direct</Link> : null}
          <Button variant="ghost" onClick={() => window.print()}>Imprimer</Button>
          <Button busy={pdfBusy} onClick={exportPdf}>Exporter en PDF</Button>
        </>} />
      {live ? <div className="mb-6"><Notice tone="warn">Soirée encore ouverte : ce bilan est provisoire.</Notice></div> : null}

      {/* Le chiffre de la soirée, qui roule */}
      <div className="relative mb-10 overflow-hidden rounded-3xl bg-night px-6 py-8 text-chalk sm:px-10">
        <div className="joute-stripes absolute inset-y-0 right-0 w-3 opacity-80" aria-hidden />
        <p className="text-chalk/70">Chiffre d&apos;affaires de la soirée</p>
        <p className="scoreboard mt-1 text-7xl text-board sm:text-9xl"><RollingNumber value={Number(k.revenue)} format={(v) => `${board(v)} €`} duration={1800} /></p>
        {prev?.events ? (
          <p className="mt-3 text-lg">
            {(() => { const d = pctDelta(k.revenue, prev.revenue); return d == null ? null : <><span className={d >= 0 ? 'text-ok' : 'text-ko'}>{d >= 0 ? '▲' : '▼'} {Math.abs(Math.round(d))} %</span>{' '}</>; })()}
            <span className="text-chalk/70">par rapport à la moyenne des {prev.events} soirée{prev.events > 1 ? 's' : ''} précédente{prev.events > 1 ? 's' : ''} ({eur0(prev.revenue)})</span>
          </p>
        ) : <p className="mt-3 text-chalk/70">Première soirée enregistrée : la comparaison viendra au prochain match.</p>}
      </div>

      <div className="mb-10 grid grid-cols-2 gap-6 lg:grid-cols-4">
        <Stat label="Tickets" value={k.tickets} delta={pctDelta(k.tickets, prev?.tickets)} />
        <Stat label="Panier moyen" value={eur(k.avg_basket)} delta={pctDelta(k.avg_basket, prev?.avg_basket)} />
        <Stat label="Marge brute réelle" value={eur0(k.margin)} delta={pctDelta(k.margin, prev?.margin)} hint={`${Math.round(marginPct)} % du CA`} />
        <div>
          <p className="text-sm text-steel">Espèces / CB</p>
          <p className="font-display text-4xl font-bold leading-tight">{Math.round(cashShare)} / {100 - Math.round(cashShare)} %</p>
          <div className="mt-2 flex h-2 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={`Espèces ${eur(k.cash)}, CB ${eur(k.card)}`}>
            <span className="rounded-full bg-night" style={{ width: `${cashShare}%` }} />
            <span className="rounded-full bg-club" style={{ width: `${100 - cashShare}%` }} />
          </div>
          <p className="mt-1 flex justify-between text-sm text-steel"><span><span className="mr-1 inline-block size-2 rounded-full bg-night" />{eur0(k.cash)}</span><span><span className="mr-1 inline-block size-2 rounded-full bg-club" />{eur0(k.card)}</span></p>
        </div>
      </div>

      <Section title="Affluence par quart d'heure" aside={slots.length ? `Pic de ${time(slots[peak].at)} à ${time(new Date(slots[peak].at.getTime() + 15 * 60000))}` : undefined}>
        {slots.length ? (
          <ColumnChart ariaLabel="Chiffre d'affaires par quart d'heure" height={200} format={eur0} highlight={peak}
            data={slots.map((s) => ({ label: time(s.at), value: s.revenue, sub: `${s.tickets} tickets` }))} />
        ) : <p className="text-steel">Aucun ticket sur cette soirée.</p>}
      </Section>

      <div className="grid gap-x-10 lg:grid-cols-2">
        <Section title="Top 5 des produits">
          <ol className="grid gap-3">
            {r.top_products.map((p, i) => (
              <li key={p.sale_item_id} className="grid grid-cols-[2rem_1fr_auto] items-center gap-x-3">
                <span className="scoreboard text-3xl text-steel">{i + 1}</span>
                <div>
                  <p className="font-semibold">{p.name}</p>
                  <div className="mt-1 h-2 rounded-full bg-mist"><div className="anim-gauge h-2 rounded-full bg-club" style={{ width: `${(Number(p.qty) / topMax) * 100}%` }} /></div>
                </div>
                <p className="text-right tabular-nums"><span className="font-semibold">{p.qty}</span> <span className="text-sm text-steel">vendus, {eur0(p.revenue)}</span></p>
              </li>
            ))}
          </ol>
        </Section>

        <Section title="Pertes et offerts" aside="Au coût d'achat">
          <dl className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
            {realLosses.map((l) => (
              <div key={l.type} className="flex justify-between px-4 py-2.5"><dt>{movementLabels[l.type] ?? l.type}</dt><dd className="tabular-nums">{eur(l.value)}</dd></div>
            ))}
            {r.offered.map((o) => (
              <div key={o.offert_category ?? 'x'} className="flex justify-between gap-3 px-4 py-2.5">
                <dt>Offerts {offertLabels[o.offert_category ?? '']?.toLowerCase()} <span className="text-sm text-steel">({o.tickets} ticket{o.tickets > 1 ? 's' : ''}, {eur0(o.value)} au prix de vente)</span></dt>
                <dd className="tabular-nums">{eur(o.cost)}</dd>
              </div>
            ))}
            {!realLosses.length && !r.offered.length ? <p className="px-4 py-3 text-steel">Aucune perte ni offert.</p> : null}
            <div className="flex justify-between bg-chalk px-4 py-2.5 font-semibold"><dt>Total</dt><dd className="tabular-nums">{eur(lossTotal)}</dd></div>
          </dl>
          <p className="mt-2 text-sm text-steel">{r.cancelled_tickets} ticket{r.cancelled_tickets > 1 ? 's' : ''} annulé{r.cancelled_tickets > 1 ? 's' : ''}, {r.restock_requests} demande{r.restock_requests > 1 ? 's' : ''} de réappro.</p>
        </Section>
      </div>

      <Section title="Caisses">
        <div className="relative overflow-x-auto rounded-2xl bg-white ring-1 ring-mist">
          <table className="w-full min-w-[720px] text-left">
            <thead className="text-sm text-steel"><tr>
              <th className="px-4 py-2 font-medium">Caisse</th><th className="px-4 py-2 text-right font-medium">CA</th>
              <th className="px-4 py-2 text-right font-medium">Tickets</th><th className="px-4 py-2 text-right font-medium">Annulés</th>
              <th className="px-4 py-2 text-right font-medium">Espèces attendues</th><th className="px-4 py-2 text-right font-medium">Comptées</th>
              <th className="px-4 py-2 text-right font-medium">Écart espèces</th><th className="px-4 py-2 text-right font-medium">Écart CB</th></tr></thead>
            <tbody className="divide-y divide-mist">
              {r.registers.map((g) => (
                <tr key={g.id}>
                  <td className="px-4 py-3"><span className="font-semibold">{g.register_name}</span> <span className="text-steel">{g.location_name}</span>
                    {g.status === 'ouverte' ? <> <Badge tone="live">ouverte</Badge></> : null}
                    {g.late ? <> <Badge tone="warn">{g.late} synchro tardive{g.late > 1 ? 's' : ''}</Badge></> : null}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{eur(g.revenue)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{g.tickets}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{g.cancelled}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{g.expected_cash != null ? eur(g.expected_cash) : '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{g.counted_cash != null ? eur(g.counted_cash) : '—'}</td>
                  <td className="px-4 py-3 text-right"><DiffValue value={g.cash_diff} format={eur} /></td>
                  <td className="px-4 py-3 text-right"><DiffValue value={g.card_diff} format={eur} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {r.counter_closures.length ? (
        <Section title="Clôture des comptoirs" aside="Écarts entre stock théorique et comptage, au coût moyen">
          <div className="grid gap-4 lg:grid-cols-2">
            {r.counter_closures.map((c) => (
              <div key={c.id} className="rounded-2xl bg-white ring-1 ring-mist">
                <div className="flex items-baseline justify-between border-b border-mist px-4 py-3">
                  <p className="font-display text-2xl font-bold">{c.location_name}</p>
                  <p className="font-display text-2xl"><DiffValue value={c.value_diff} format={eur} tolerance={5} /></p>
                </div>
                {c.lines.length ? (
                  <ul className="divide-y divide-mist text-sm">
                    {c.lines.map((l) => (
                      <li key={l.name} className="flex justify-between gap-3 px-4 py-2">
                        <span>{l.name} <span className="text-steel">compté {qty(l.counted, l.unit)} au lieu de {qty(l.expected, l.unit)}</span></span>
                        <DiffValue value={l.value} format={eur} tolerance={2} />
                      </li>
                    ))}
                  </ul>
                ) : <p className="px-4 py-3 text-sm text-steel">Aucun écart.</p>}
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="Toutes les ventes">
        <div className="relative overflow-x-auto rounded-2xl bg-white ring-1 ring-mist">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead className="text-steel"><tr><th className="px-4 py-2 font-medium">Produit</th><th className="px-4 py-2 text-right font-medium">Quantité</th>
              <th className="px-4 py-2 text-right font-medium">CA</th><th className="px-4 py-2 text-right font-medium">Coût</th><th className="px-4 py-2 text-right font-medium">Marge</th></tr></thead>
            <tbody className="divide-y divide-mist">
              {r.all_products.map((p) => (
                <tr key={p.sale_item_id}><td className="px-4 py-2">{p.name}</td><td className="px-4 py-2 text-right tabular-nums">{p.qty}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{eur(p.revenue)}</td><td className="px-4 py-2 text-right tabular-nums">{eur(p.cost)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{eur(Number(p.revenue) - Number(p.cost))}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}
