'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { ExportButtons } from '@/components/gestion/ExportButtons';
import { Badge, ColumnChart, Section, Stat } from '@/components/gestion/kit';
import { ErrorNote, Spinner, cx } from '@/components/ui';
import { dateLong, dateShort, eur, eur0, movementLabels, num, qty, time } from '@/lib/format';
import { useSession } from '@/lib/session';
import { rpc, supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import { fileStamp } from '@/lib/export';
import { loadMovements, loadSalesSheet, loadStockSheet, movementSheet } from '@/lib/journal';
import type { EventRow, Settings } from '@/lib/types';

interface Kpis {
  revenue: number; cash: number; card: number; tickets: number; avg_basket: number; margin: number;
  offered_cost: number; losses_cost: number; items_sold: number;
}
interface Stats {
  events: { id: string; name: string; opponent: string | null; starts_at: string; status: string; kpis: Kpis }[];
  months: { month: string; revenue: number | null; margin: number | null; tickets: number }[];
  losses: { type: string; value: number }[];
  products: { id: string; name: string; emoji: string | null; category: string; qty: number; revenue: number; margin: number; margin_pct: number | null }[];
  stock_rotation: { id: string; name: string; unit: string; emoji: string | null; avg_cost: number; on_hand: number; outflow: number; last_outflow_at: string | null }[];
}

type Period = 'saison' | '30j' | 'tout';
const LOSS = ['perte_casse', 'perime', 'perte_pression', 'ajustement_inventaire', 'retour_fournisseur'];
const GIVEN = ['offert', 'conso_benevoles', 'conso_joueurs'];

function range(period: Period, seasonMonth: number) {
  const now = new Date();
  if (period === '30j') return { from: new Date(now.getTime() - 30 * 86400_000), to: now };
  if (period === 'tout') return { from: new Date('2000-01-01T00:00:00Z'), to: new Date('2100-01-01T00:00:00Z') };
  const y = now.getMonth() + 1 >= seasonMonth ? now.getFullYear() : now.getFullYear() - 1;
  return { from: new Date(y, seasonMonth - 1, 1), to: new Date(y + 1, seasonMonth - 1, 1) };
}
const seasonLabel = (seasonMonth: number) => {
  const now = new Date();
  const y = now.getMonth() + 1 >= seasonMonth ? now.getFullYear() : now.getFullYear() - 1;
  return seasonMonth === 1 ? `Année ${y}` : `Saison ${y}-${y + 1}`;
};
const periodText = (p: Period, seasonMonth: number) =>
  p === 'saison' ? (seasonMonth === 1 ? "sur l'année en cours" : `sur la ${seasonLabel(seasonMonth).toLowerCase()}`) : p === '30j' ? 'sur les 30 derniers jours' : 'depuis le début';

function ExportRow({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        <p className="text-sm text-steel">{detail}</p>
      </div>
      {children}
    </li>
  );
}

const sum = <T,>(a: T[], f: (x: T) => number) => a.reduce((s, x) => s + Number(f(x) ?? 0), 0);

export default function TableauDeBord() {
  const { clubId, can, membership } = useSession();
  const router = useRouter();
  const allowed = can('bilans');
  useEffect(() => {
    if (allowed) return;
    router.replace(can('soirees') ? '/gestion/soirees' : can('stock_voir') ? '/gestion/stock' : '/caisse');
  }, [allowed, can, router]);

  const [period, setPeriod] = useState<Period>('saison');
  const settings = useLoad<Settings | null>(clubId && allowed ? () =>
    must(supabase().from('settings').select('*').eq('club_id', clubId).maybeSingle()) : null, [clubId, allowed]);
  const seasonMonth = Number(settings.data?.season_start_month ?? 8);
  const ready = clubId && allowed && settings.data !== null;

  const stats = useLoad<Stats>(ready ? () => {
    const r = range(period, seasonMonth);
    return rpc<Stats>('dashboard_stats', { p_club_id: clubId, p_from: r.from.toISOString(), p_to: r.to.toISOString() });
  } : null, [ready, period, seasonMonth]);

  const next = useLoad<EventRow | null>(clubId && allowed ? async () => {
    const rows = await must<EventRow[]>(supabase().from('events').select('*').eq('club_id', clubId)
      .in('status', ['ouverte', 'prevue']).order('starts_at', { ascending: true }).limit(5));
    return rows.find((e) => e.status === 'ouverte') ?? rows[0] ?? null;
  } : null, [clubId, allowed]);

  if (!allowed) return <PageHeader title="Tableau de bord" />;
  const periods: { id: Period; label: string }[] = [
    { id: 'saison', label: seasonLabel(seasonMonth) },
    { id: '30j', label: '30 jours' },
    { id: 'tout', label: 'Depuis le début' },
  ];

  return (
    <>
      <PageHeader title="Tableau de bord" sub={membership?.club.name} />

      <div role="group" aria-label="Période" className="mb-6 inline-flex flex-wrap gap-1 rounded-xl bg-mist/70 p-1">
        {periods.map((p) => (
          <button key={p.id} type="button" aria-pressed={period === p.id} onClick={() => setPeriod(p.id)}
            className={cx('h-9 rounded-lg px-2.5 text-sm sm:px-3 font-semibold transition', period === p.id ? 'bg-night text-chalk' : 'text-steel hover:text-night')}>
            {p.label}
          </button>
        ))}
      </div>

      <NextEvent event={next.data ?? null} stats={stats.data} canOpen={can('soirees')} />

      {stats.error ? <ErrorNote>{stats.error}</ErrorNote> : !stats.data ? <Spinner /> : <Body s={stats.data} />}

      {clubId ? (
        <Section title="Exports" aside="Fichiers pour Excel, LibreOffice ou le comptable">
          <ul className="divide-y divide-mist">
            <ExportRow title="Ventes" detail={`Une ligne par produit vendu ou offert, ${periodText(period, seasonMonth)}.`}>
              <ExportButtons hideLabel label="Télécharger les ventes" build={async () => {
                const r = range(period, seasonMonth);
                return { basename: `ventes-${fileStamp()}`, sheets: [await loadSalesSheet(clubId, r.from.toISOString(), r.to.toISOString())] };
              }} />
            </ExportRow>
            <ExportRow title="Mouvements de stock" detail={`Réceptions, ventes, transferts, pertes et corrections, ${periodText(period, seasonMonth)}.`}>
              <ExportButtons hideLabel label="Télécharger les mouvements" build={async () => {
                const r = range(period, seasonMonth);
                const rows = await loadMovements(clubId, { from: r.from.toISOString(), to: r.to.toISOString(), group: 'tout' });
                return { basename: `mouvements-${fileStamp()}`, sheets: [movementSheet(rows)] };
              }} />
            </ExportRow>
            <ExportRow title="État du stock" detail="Quantité et valeur de chaque article, lieu par lieu, à cet instant.">
              <ExportButtons hideLabel label="Télécharger l'état du stock" build={async () => ({ basename: `stock-${fileStamp()}`, sheets: [await loadStockSheet(clubId)] })} />
            </ExportRow>
          </ul>
        </Section>
      ) : null}
    </>
  );
}

function NextEvent({ event, stats, canOpen }: { event: EventRow | null; stats: Stats | null; canOpen: boolean }) {
  if (!event) {
    return (
      <div className="mb-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-night px-5 py-4 text-chalk">
        <p>Aucune soirée prévue pour l&apos;instant.</p>
        {canOpen ? <Link href="/gestion/soirees" className="rounded-xl bg-board px-4 py-2 font-semibold text-night">Programmer une soirée</Link> : null}
      </div>
    );
  }
  const live = event.status === 'ouverte';
  const k = stats?.events.find((e) => e.id === event.id)?.kpis;
  return (
    <div className="mb-10 grid gap-4 rounded-2xl bg-night px-5 py-5 text-chalk sm:grid-cols-[1fr_auto] sm:items-center">
      <div className="min-w-0">
        <p className="mb-1 flex items-center gap-2 text-sm text-chalk/70">
          {live ? <Badge tone="live">En cours</Badge> : <span>Prochaine soirée</span>}
          <span>{dateLong(event.starts_at)} à {time(event.starts_at)}</span>
        </p>
        <p className="font-display text-4xl font-extrabold leading-none">{event.name}</p>
        {live && k ? (
          <p className="mt-2 text-chalk/80">
            <span className="font-display text-2xl font-bold text-board">{eur(k.revenue)}</span> encaissés, {k.tickets} ticket{k.tickets > 1 ? 's' : ''}
          </p>
        ) : null}
      </div>
      <Link href={`/gestion/soirees/${event.id}`} className="justify-self-start rounded-xl bg-board px-4 py-2.5 font-semibold text-night">
        {live ? 'Suivre en direct' : 'Préparer la soirée'}
      </Link>
    </div>
  );
}

function Body({ s }: { s: Stats }) {
  const [allProducts, setAllProducts] = useState(false);
  const revenue = sum(s.months, (m) => m.revenue ?? 0);
  const margin = sum(s.months, (m) => m.margin ?? 0);
  const tickets = sum(s.months, (m) => m.tickets);
  const closed = s.events.filter((e) => e.status === 'cloturee');
  const avgEvening = closed.length ? sum(closed, (e) => e.kpis.revenue) / closed.length : 0;
  const losses = s.losses.filter((l) => LOSS.includes(l.type));
  const given = s.losses.filter((l) => GIVEN.includes(l.type));
  const lossTotal = sum(losses, (l) => l.value);
  const givenTotal = sum(given, (l) => l.value);

  const sold = s.products.filter((p) => Number(p.qty) > 0);
  const unsold = s.products.filter((p) => Number(p.qty) === 0);
  const shownProducts = allProducts ? sold : sold.slice(0, 8);

  const dormant = useMemo(() => s.stock_rotation
    .filter((r) => Number(r.on_hand) > 0 && Number(r.outflow) === 0)
    .map((r) => ({ ...r, value: Number(r.on_hand) * Number(r.avg_cost) }))
    .sort((a, b) => b.value - a.value), [s.stock_rotation]);

  const liveIndex = s.events.findIndex((e) => e.status === 'ouverte');

  return (
    <>
      <div className="mb-10 grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-4">
        <Stat label="Chiffre d'affaires" value={eur0(revenue)} hint={`${num(tickets, 0)} ticket${tickets > 1 ? "s" : ""}`} />
        <Stat label="Marge brute" value={eur0(margin)} hint={revenue > 0 ? `${num((100 * margin) / revenue, 1)} % du chiffre d'affaires` : '—'} />
        <Stat label="Panier moyen" value={tickets ? eur(revenue / tickets) : '—'} hint={closed.length ? `${eur0(avgEvening)} par soirée en moyenne` : undefined} />
        <Stat label="Pertes" value={eur(lossTotal)} hint={givenTotal ? `et ${eur(givenTotal)} offerts ou consommés` : 'casse, périmés, pression, écarts'} />
      </div>

      <Section title="Recette par soirée" aside={closed.length ? `Moyenne : ${eur0(avgEvening)}` : undefined}>
        {s.events.length ? (
          <>
            <ColumnChart ariaLabel="Recette par soirée" format={eur0} highlight={liveIndex >= 0 ? liveIndex : undefined}
              data={s.events.map((e) => ({ label: e.opponent ?? e.name, value: Number(e.kpis.revenue), sub: dateShort(e.starts_at) }))} />
            <div className="relative mt-6 overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="text-left text-steel">
                  <tr className="border-b border-mist">
                    <th className="py-2 pr-3 font-medium">Soirée</th>
                    <th className="py-2 pr-3 text-right font-medium">Recette</th>
                    <th className="py-2 pr-3 text-right font-medium">Tickets</th>
                    <th className="py-2 pr-3 text-right font-medium">Panier</th>
                    <th className="py-2 pr-3 text-right font-medium">Marge</th>
                    <th className="py-2 pr-3 text-right font-medium">Pertes</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {[...s.events].reverse().map((e) => (
                    <tr key={e.id} className="border-b border-mist/70">
                      <td className="py-2.5 pr-3">
                        <span className="font-semibold">{e.name}</span> <span className="text-steel">{dateShort(e.starts_at)}</span>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-semibold">{eur(e.kpis.revenue)}</td>
                      <td className="py-2.5 pr-3 text-right">{e.kpis.tickets}</td>
                      <td className="py-2.5 pr-3 text-right">{eur(e.kpis.avg_basket)}</td>
                      <td className="py-2.5 pr-3 text-right">{eur(e.kpis.margin)}</td>
                      <td className="py-2.5 pr-3 text-right">{eur(e.kpis.losses_cost)}</td>
                      <td className="py-2.5 text-right">
                        {e.status === 'ouverte'
                          ? <Link href={`/gestion/soirees/${e.id}`} className="font-semibold text-club hover:underline">En direct</Link>
                          : <Link href={`/gestion/soirees/${e.id}/bilan`} className="font-semibold text-club hover:underline">Bilan</Link>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : <p className="text-steel">Aucune soirée sur cette période.</p>}
      </Section>

      <div className="grid grid-cols-1 gap-x-10 xl:grid-cols-[3fr_2fr]">
        <Section className="min-w-0" title="Produits" aside={sold.length > 8 ? (
          <button type="button" onClick={() => setAllProducts((v) => !v)} className="font-semibold text-club hover:underline">
            {allProducts ? 'Voir les 8 premiers' : `Voir les ${sold.length} produits`}
          </button>
        ) : undefined}>
          {sold.length ? (
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm">
                <thead className="text-left text-steel">
                  <tr className="border-b border-mist">
                    <th className="py-2 pr-3 font-medium">Produit</th>
                    <th className="py-2 pr-3 text-right font-medium">Vendus</th>
                    <th className="py-2 pr-3 text-right font-medium">Recette</th>
                    <th className="py-2 pr-3 text-right font-medium">Marge</th>
                    <th className="py-2 text-right font-medium">Taux</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {shownProducts.map((p) => (
                    <tr key={p.id} className="border-b border-mist/70">
                      <td className="py-2.5 pr-3"><span aria-hidden>{p.emoji} </span><span className="font-semibold">{p.name}</span></td>
                      <td className="py-2.5 pr-3 text-right">{num(p.qty, 0)}</td>
                      <td className="py-2.5 pr-3 text-right font-semibold">{eur(p.revenue)}</td>
                      <td className="py-2.5 pr-3 text-right">{eur(p.margin)}</td>
                      <td className="py-2.5 text-right">
                        {p.margin_pct == null ? '—' : Number(p.margin_pct) < 50
                          ? <Badge tone="warn">{num(p.margin_pct, 0)} %</Badge>
                          : `${num(p.margin_pct, 0)} %`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-steel">Aucune vente sur cette période.</p>}
          {sold.length && unsold.length ? (
            <p className="mt-3 text-sm text-steel">Pas vendus sur la période : {unsold.map((p) => p.name).join(', ')}.</p>
          ) : null}
        </Section>

        <div className="min-w-0">
          <Section title="Pertes" aside={lossTotal ? eur(lossTotal) : undefined}>
            <Bars rows={losses} empty="Aucune perte sur cette période." />
          </Section>
          <Section title="Offerts et consommations" aside={givenTotal ? eur(givenTotal) : undefined}>
            <Bars rows={given} empty="Rien d'offert sur cette période." />
            <p className="mt-2 text-xs text-steel">Valeurs au coût d&apos;achat.</p>
          </Section>
        </div>
      </div>

      <Section title="Stock dormant" aside="Articles en stock sans aucune sortie sur la période">
        {dormant.length ? (
          <ul className="divide-y divide-mist">
            {dormant.slice(0, 10).map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                <span><span aria-hidden>{r.emoji} </span><span className="font-semibold">{r.name}</span> <span className="text-steel">{qty(r.on_hand, r.unit)}</span></span>
                <span className="text-sm text-steel">
                  {r.last_outflow_at ? `dernière sortie le ${dateShort(r.last_outflow_at)}` : 'jamais sorti'}
                  <span className="ml-3 font-semibold tabular-nums text-night">{eur(r.value)}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="text-steel">Tout le stock a tourné sur la période.</p>}
      </Section>
    </>
  );
}

function Bars({ rows, empty }: { rows: { type: string; value: number }[]; empty: string }) {
  if (!rows.length) return <p className="text-steel">{empty}</p>;
  const max = Math.max(...rows.map((r) => Math.abs(Number(r.value))));
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r) => {
        const v = Number(r.value);
        return (
          <li key={r.type}>
            <div className="mb-1 flex justify-between gap-3 text-sm">
              <span>{movementLabels[r.type] ?? r.type}</span>
              <span className="font-semibold tabular-nums">{v < 0 ? `${eur(-v)} gagnés` : eur(v)}</span>
            </div>
            <div className="h-2 rounded-full bg-mist" aria-hidden>
              <div className={cx('h-2 rounded-full', v < 0 ? 'bg-steel' : 'bg-club')} style={{ width: `${max ? (Math.abs(v) / max) * 100 : 0}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
