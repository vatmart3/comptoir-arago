'use client';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { isNetworkError, rpc, supabase } from '@/lib/supabase';
import { applyBrand, useSession } from '@/lib/session';
import { VolunteerLogin, type JoinResult } from '@/components/VolunteerLogin';
import { Button, ClubMark, ErrorNote, FullScreenMessage, Spinner } from '@/components/ui';
import type { ClubBrand } from '@/lib/types';

const TABLET_KEY = 'comptoir-tablet-token';

interface TabletInfo {
  tablet: { id: string; label: string };
  club: ClubBrand;
  registers: { register_session_id: string; register_name: string; location_name: string; event_name: string }[];
  volunteers: string[];
}

/** Tablette du club : choix de la caisse, puis prénom + PIN. */
export default function Tablette() {
  const router = useRouter();
  const { status, ctx, membership, can, refresh } = useSession();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [info, setInfo] = useState<TabletInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<TabletInfo['registers'][number] | null>(null);
  const [label, setLabel] = useState('Tablette buvette');
  const [busy, setBusy] = useState(false);

  useEffect(() => { setToken(localStorage.getItem(TABLET_KEY)); }, []);

  const load = useCallback(async (t: string) => {
    try {
      const i = await rpc<TabletInfo>('tablet_info', { p_token: t });
      setInfo(i); applyBrand(i.club); setError(null);
    } catch (e) {
      setError(isNetworkError(e) ? 'Pas de réseau : reconnectez la tablette au wifi.' : (e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    load(token);
    const t = setInterval(() => load(token), 15000);
    return () => clearInterval(t);
  }, [token, load]);

  const pair = async () => {
    if (!membership) return;
    setBusy(true);
    try {
      const t = await rpc<string>('pair_tablet', { p_club_id: membership.club_id, p_label: label });
      localStorage.setItem(TABLET_KEY, t);
      // la tablette ne garde pas la session du responsable
      await supabase().auth.signOut();
      setToken(t);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  const join = async (name: string, pin: string): Promise<JoinResult> => {
    const sb = supabase();
    // une session anonyme neuve par bénévole
    await rpc('leave_caisse').catch(() => {});
    await sb.auth.signOut();
    const { error } = await sb.auth.signInAnonymously();
    if (error) throw new Error("Impossible d'ouvrir une session : vérifiez le réseau.");
    const r = await rpc<JoinResult>('tablet_join', { p_token: token, p_register_session_id: chosen!.register_session_id, p_name: name, p_pin: pin });
    if (r.status === 'ok') {
      await refresh();
      router.replace('/caisse');
    }
    return r;
  };

  if (token === undefined || status === 'loading') return <FullScreenMessage dark title="COMPTOIR"><Spinner className="text-board" /></FullScreenMessage>;

  // Appareil reconnu, un bénévole y est déjà connecté
  if (token && ctx?.device_session && !chosen) {
    return (
      <FullScreenMessage dark title={ctx.device_session.register_name}>
        <p className="text-chalk/80">{ctx.device_session.display_name} est connecté(e) sur cette tablette.</p>
        <div className="flex gap-3">
          <Button variant="accent" size="lg" onClick={() => router.push('/caisse')}>Reprendre la caisse</Button>
          <Button variant="ghost" size="lg" onClick={async () => { await rpc('leave_caisse').catch(() => {}); await supabase().auth.signOut(); await refresh(); }}>
            Changer de bénévole
          </Button>
        </div>
      </FullScreenMessage>
    );
  }

  if (!token) {
    return (
      <main className="min-h-dvh bg-night text-chalk grid place-items-center p-6">
        <div className="max-w-md flex flex-col gap-5">
          <h1 className="font-display text-4xl font-bold">Associer cette tablette au club</h1>
          {membership && (can('reglages') || can('soirees')) ? (
            <>
              <p className="text-chalk/80">Elle pourra ensuite servir de caisse à n&apos;importe quel bénévole, avec son PIN. Votre session sera fermée sur la tablette.</p>
              <input value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Nom de la tablette"
                className="h-12 rounded-xl bg-white/8 px-4 outline-none ring-1 ring-white/15 focus:ring-board" />
              <ErrorNote>{error}</ErrorNote>
              <Button variant="accent" size="lg" busy={busy} onClick={pair}>Associer à {membership.club.name}</Button>
            </>
          ) : (
            <>
              <p className="text-chalk/80">Un responsable ou un admin doit se connecter une première fois sur cette tablette pour l&apos;associer.</p>
              <Button variant="accent" size="lg" onClick={() => router.push('/connexion')}>Connexion responsable</Button>
            </>
          )}
        </div>
      </main>
    );
  }

  if (chosen && info) {
    return (
      <VolunteerLogin
        brand={info.club}
        title={`${chosen.register_name}, ${chosen.location_name}`}
        subtitle={chosen.event_name}
        names={info.volunteers}
        onJoin={join}
        onBack={() => setChosen(null)}
      />
    );
  }

  return (
    <main className="min-h-dvh bg-night text-chalk flex flex-col">
      <div className="joute-stripes h-2" aria-hidden />
      <header className="flex items-center gap-3 px-6 pt-6">
        <ClubMark brand={info?.club ?? null} size={48} />
        <div>
          <p className="font-display text-3xl font-bold leading-none">{info?.club.name ?? 'COMPTOIR'}</p>
          <p className="text-steel text-sm">{info?.tablet.label}</p>
        </div>
      </header>
      <div className="flex-1 flex flex-col justify-center gap-6 p-6 max-w-3xl w-full mx-auto">
        <h1 className="font-display text-5xl font-extrabold">Quelle caisse ?</h1>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        {!info ? <Spinner className="text-board" /> : info.registers.length === 0 ? (
          <p className="text-chalk/80 text-lg">Aucune caisse ouverte. Le responsable doit ouvrir la soirée depuis l&apos;espace bureau.</p>
        ) : (
          <div className="grid sm:grid-cols-2 gap-4">
            {info.registers.map((r) => (
              <button key={r.register_session_id} onClick={() => setChosen(r)}
                className="rounded-3xl bg-club text-club-2 p-6 text-left ring-4 ring-transparent active:ring-board transition active:scale-[.98]">
                <span className="block font-display text-5xl font-extrabold">{r.register_name}</span>
                <span className="block text-lg opacity-85">{r.location_name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <button onClick={() => { if (confirm('Dissocier cette tablette du club ?')) { localStorage.removeItem(TABLET_KEY); setToken(null); } }}
        className="mx-auto mb-6 text-xs text-steel underline">Dissocier la tablette</button>
    </main>
  );
}
