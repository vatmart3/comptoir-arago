'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge, Modal, Notice, Section } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Spinner } from '@/components/ui';
import { eur0, dateLong, time } from '@/lib/format';
import { useSession } from '@/lib/session';
import { rpc, supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { EventRow } from '@/lib/types';

interface Kpis { revenue: number; tickets: number; avg_basket: number; margin: number }
interface OpenRs { id: string; status: string; registers: { name: string }; locations: { name: string } }

export default function SoireesPage() {
  return <Suspense fallback={<Spinner />}><Soirees /></Suspense>;
}

function Soirees() {
  const { clubId, can, membership, refresh } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const encaisser = params.get('encaisser') === '1';
  const [creating, setCreating] = useState(false);

  const events = useLoad<EventRow[]>(clubId ? () =>
    must(supabase().from('events').select('*').eq('club_id', clubId).neq('status', 'annulee').order('starts_at', { ascending: false })) : null, [clubId]);
  const kpis = useLoad<Record<string, Kpis>>(clubId && can('bilans') ? async () => {
    const d = await rpc<{ events: { id: string; kpis: Kpis }[] }>('dashboard_stats', { p_club_id: clubId, p_from: '2000-01-01', p_to: '2100-01-01' });
    return Object.fromEntries(d.events.map((e) => [e.id, e.kpis]));
  } : null, [clubId]);

  const list = events.data ?? [];
  const open = list.filter((e) => e.status === 'ouverte');
  const upcoming = list.filter((e) => e.status === 'prevue').reverse();
  const past = list.filter((e) => e.status === 'cloturee');

  return (
    <>
      <PageHeader title="Soirées" sub={membership?.club.name}
        actions={can('soirees') ? <Button onClick={() => setCreating(true)}>Nouvelle soirée</Button> : null} />
      {events.error ? <ErrorNote>{events.error}</ErrorNote> : null}
      {events.loading && !events.data ? <Spinner /> : null}

      {encaisser ? <Encaisser eventIds={open.map((e) => e.id)} onDone={async () => { await refresh(); router.push('/caisse'); }} /> : null}

      {open.length ? (
        <Section title="En cours">
          <div className="grid gap-3">
            {open.map((e) => (
              <Link key={e.id} href={`/gestion/soirees/${e.id}`}
                className="group flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-night px-5 py-4 text-chalk transition hover:bg-night-2">
                <div>
                  <p className="mb-1"><Badge tone="live">En direct</Badge></p>
                  <p className="font-display text-3xl font-bold leading-none">{e.name}</p>
                  <p className="mt-1 text-sm text-chalk/70">Ouverte à {e.opened_at ? time(e.opened_at) : time(e.starts_at)}</p>
                </div>
                <span className="rounded-xl bg-board px-4 py-2.5 font-semibold text-night">Suivre la soirée</span>
              </Link>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="À venir" aside={upcoming.length ? `${upcoming.length} prévue${upcoming.length > 1 ? 's' : ''}` : undefined}>
        {upcoming.length ? (
          <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
            {upcoming.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="font-semibold">{e.name}</p>
                  <p className="text-sm text-steel">{dateLong(e.starts_at)}, {time(e.starts_at)}{e.competition ? `, ${e.competition}` : ''}</p>
                </div>
                {can('soirees') ? <Link href={`/gestion/soirees/${e.id}`} className="rounded-xl bg-club px-4 py-2 font-semibold text-club-2">Préparer l&apos;ouverture</Link> : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-steel">Aucune soirée prévue. Créez la prochaine pour préparer l&apos;ouverture des caisses.</p>}
      </Section>

      <Section title="Passées">
        {past.length ? (
          <div className="relative overflow-x-auto rounded-2xl bg-white ring-1 ring-mist">
            <table className="w-full min-w-[560px] text-left">
              <thead className="text-sm text-steel">
                <tr><th className="px-4 py-2 font-medium">Date</th><th className="px-4 py-2 font-medium">Soirée</th>
                  {kpis.data ? <><th className="px-4 py-2 text-right font-medium">CA</th><th className="px-4 py-2 text-right font-medium">Tickets</th><th className="px-4 py-2 text-right font-medium">Marge</th></> : null}
                  <th className="px-4 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-mist">
                {past.map((e) => {
                  const k = kpis.data?.[e.id];
                  return (
                    <tr key={e.id} className="hover:bg-chalk">
                      <td className="px-4 py-3 tabular-nums text-steel">{new Date(e.starts_at).toLocaleDateString('fr-FR')}</td>
                      <td className="px-4 py-3 font-semibold">{e.name}</td>
                      {kpis.data ? <>
                        <td className="px-4 py-3 text-right tabular-nums">{k ? eur0(k.revenue) : '—'}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{k?.tickets ?? '—'}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{k ? eur0(k.margin) : '—'}</td>
                      </> : null}
                      <td className="px-4 py-3 text-right"><Link href={`/gestion/soirees/${e.id}/bilan`} className="font-semibold text-club underline-offset-4 hover:underline">Bilan</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="text-steel">Les bilans des soirées clôturées apparaîtront ici.</p>}
      </Section>

      <CreateEvent open={creating} onClose={() => setCreating(false)} clubId={clubId} short={membership?.club.short_name ?? membership?.club.name ?? ''}
        onCreated={(id) => { setCreating(false); router.push(`/gestion/soirees/${id}`); }} />
    </>
  );
}

function CreateEvent({ open, onClose, clubId, short, onCreated }: { open: boolean; onClose: () => void; clubId: string | null; short: string; onCreated: (id: string) => void }) {
  const [opponent, setOpponent] = useState('');
  const [competition, setCompetition] = useState('');
  const [date, setDate] = useState('');
  const [hour, setHour] = useState('20:00');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const name = opponent.trim() ? `${short} vs ${opponent.trim()}` : '';

  const save = async () => {
    if (!clubId || !name || !date) return;
    setBusy(true); setErr(null);
    try {
      const starts = new Date(`${date}T${hour || '20:00'}:00`);
      const row = await must<EventRow>(supabase().from('events').insert({
        club_id: clubId, name, opponent: opponent.trim(), competition: competition.trim() || null, starts_at: starts.toISOString(),
      }).select('*').single());
      onCreated(row.id);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Nouvelle soirée"
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button busy={busy} disabled={!name || !date} onClick={save}>Créer la soirée</Button></>}>
      <div className="grid gap-4">
        <Field label="Adversaire"><Input value={opponent} onChange={(e) => setOpponent(e.target.value)} placeholder="Chaumont" autoFocus /></Field>
        <Field label="Compétition" hint="Facultatif"><Input value={competition} onChange={(e) => setCompetition(e.target.value)} placeholder="Ligue A" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Coup d'envoi"><Input type="time" value={hour} onChange={(e) => setHour(e.target.value)} /></Field>
        </div>
        {name ? <p className="text-sm text-steel">Elle s&apos;appellera « {name} ».</p> : null}
        {err ? <ErrorNote>{err}</ErrorNote> : null}
      </div>
    </Modal>
  );
}

/** Un membre (responsable, admin) prend une caisse depuis son propre appareil. */
function Encaisser({ eventIds, onDone }: { eventIds: string[]; onDone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const sessions = useLoad<OpenRs[]>(eventIds.length ? () =>
    must<OpenRs[]>(supabase().from('register_sessions').select('id, status, registers(name), locations(name)').in('event_id', eventIds).eq('status', 'ouverte')) : null,
  [eventIds.join()]);
  const take = async (id: string) => {
    setBusy(id); setErr(null);
    try { await rpc('member_open_caisse', { p_register_session_id: id, p_device_label: navigator.userAgent.slice(0, 60) }); onDone(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(null); }
  };
  return (
    <Section title="Encaisser depuis cet appareil">
      {!eventIds.length ? <Notice>Aucune soirée n&apos;est ouverte. Ouvrez d&apos;abord la soirée pour pouvoir encaisser.</Notice> : (
        <div className="flex flex-wrap gap-3">
          {(sessions.data ?? []).map((s) => (
            <Button key={s.id} size="lg" variant="dark" busy={busy === s.id} onClick={() => take(s.id)}>
              {s.registers.name} <span className="font-normal text-chalk/60">{s.locations.name}</span>
            </Button>
          ))}
          {sessions.data && !sessions.data.length ? <Notice>Toutes les caisses de la soirée sont clôturées.</Notice> : null}
        </div>
      )}
      {err ? <div className="mt-3"><ErrorNote>{err}</ErrorNote></div> : null}
    </Section>
  );
}
