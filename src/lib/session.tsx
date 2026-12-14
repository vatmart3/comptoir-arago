'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { isNetworkError, rpc, supabase } from './supabase';
import type { ClubBrand, Membership, MyContext, Permission } from './types';

type Status = 'loading' | 'signed-out' | 'ready';

interface SessionValue {
  status: Status;
  session: Session | null;
  ctx: MyContext | null;
  /** Club actif du back-office (compte e-mail) */
  membership: Membership | null;
  clubId: string | null;
  brand: ClubBrand | null;
  offline: boolean;
  can: (perm: Permission) => boolean;
  selectClub: (clubId: string) => void;
  refresh: () => Promise<MyContext | null>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);
const CTX_CACHE = 'comptoir-ctx';
const CLUB_KEY = 'comptoir-club';

export function applyBrand(brand: Pick<ClubBrand, 'color_primary' | 'color_secondary' | 'color_accent'> | null) {
  if (typeof document === 'undefined' || !brand) return;
  const s = document.documentElement.style;
  s.setProperty('--club-primary', brand.color_primary);
  s.setProperty('--club-secondary', brand.color_secondary);
  s.setProperty('--club-accent', brand.color_accent);
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [ctx, setCtx] = useState<MyContext | null>(null);
  const [clubId, setClubId] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);

  const load = useCallback(async (s: Session | null): Promise<MyContext | null> => {
    setSession(s);
    if (!s) {
      setCtx(null);
      setStatus('signed-out');
      return null;
    }
    try {
      if (!s.user.is_anonymous) await rpc('ensure_profile');
      const c = await rpc<MyContext>('my_context');
      localStorage.setItem(CTX_CACHE, JSON.stringify(c));
      setCtx(c);
      setOffline(false);
      setStatus('ready');
      return c;
    } catch (e) {
      // Hors ligne : on repart du dernier contexte connu (la caisse doit continuer)
      if (isNetworkError(e)) {
        const cached = localStorage.getItem(CTX_CACHE);
        const c = cached ? (JSON.parse(cached) as MyContext) : null;
        setCtx(c);
        setOffline(true);
        setStatus('ready');
        return c;
      }
      setCtx(null);
      setStatus('ready');
      return null;
    }
  }, []);

  useEffect(() => {
    const sb = supabase();
    sb.auth.getSession().then(({ data }) => load(data.session));
    const { data: sub } = sb.auth.onAuthStateChange((event, s) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') load(s);
      else if (event === 'TOKEN_REFRESHED') setSession(s);
    });
    setClubId(localStorage.getItem(CLUB_KEY));
    return () => sub.subscription.unsubscribe();
  }, [load]);

  // Démarré sans réseau : on retente dès que le réseau revient (et toutes les 15 s)
  useEffect(() => {
    if (!offline) return;
    const retry = () => { void supabase().auth.getSession().then(({ data }) => load(data.session)); };
    window.addEventListener('online', retry);
    const t = setInterval(retry, 15_000);
    return () => { window.removeEventListener('online', retry); clearInterval(t); };
  }, [offline, load]);

  const membership = useMemo(() => {
    if (!ctx?.memberships.length) return null;
    return ctx.memberships.find((m) => m.club_id === clubId) ?? ctx.memberships[0];
  }, [ctx, clubId]);

  const brand: ClubBrand | null = membership?.club ?? ctx?.device_session?.club ?? null;
  useEffect(() => { applyBrand(brand); }, [brand]);

  const value: SessionValue = {
    status,
    session,
    ctx,
    membership,
    clubId: membership?.club_id ?? ctx?.device_session?.club_id ?? null,
    brand,
    offline,
    can: (perm) => Boolean(membership?.role.permissions.includes(perm)),
    selectClub: (id) => { localStorage.setItem(CLUB_KEY, id); setClubId(id); },
    refresh: async () => load((await supabase().auth.getSession()).data.session),
    signOut: async () => {
      localStorage.removeItem(CTX_CACHE);
      await supabase().auth.signOut();
    },
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession doit être utilisé dans <SessionProvider>');
  return v;
}
