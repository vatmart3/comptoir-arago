'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useSession } from '@/lib/session';
import type { Permission } from '@/lib/types';
import { ClubMark, FullScreenMessage, Spinner, cx } from './ui';
import { RestockAlerts } from './RestockAlerts';
import { PushOptIn } from './PushOptIn';
import { DemoBadge } from './demo/Demo';

const NAV: { href: string; label: string; perm: Permission | Permission[] }[] = [
  { href: '/gestion', label: 'Tableau de bord', perm: 'bilans' },
  { href: '/gestion/soirees', label: 'Soirées', perm: 'soirees' },
  { href: '/gestion/stock', label: 'Stock', perm: 'stock_voir' },
  { href: '/gestion/transferts', label: 'Transferts et réappro', perm: 'transferts' },
  { href: '/gestion/receptions', label: 'Réceptions', perm: 'receptions' },
  { href: '/gestion/commande', label: 'Liste de commande', perm: 'commandes' },
  { href: '/gestion/inventaire', label: 'Inventaire', perm: 'inventaires' },
  { href: '/gestion/journal', label: 'Journal des mouvements', perm: 'stock_voir' },
  { href: '/gestion/catalogue', label: 'Produits et prix', perm: 'catalogue' },
  { href: '/gestion/equipe', label: 'Équipe et rôles', perm: 'equipe' },
  { href: '/gestion/reglages', label: 'Réglages du club', perm: 'reglages' },
];

export function GestionShell({ children }: { children: React.ReactNode }) {
  const { status, ctx, membership, can, signOut, selectClub, offline } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (status === 'signed-out') router.replace('/connexion');
    else if (status === 'ready' && ctx && !ctx.memberships.length) router.replace(ctx.device_session ? '/caisse' : '/connexion');
  }, [status, ctx, router]);

  if (status !== 'ready' || !membership) return <FullScreenMessage title="COMPTOIR"><Spinner className="text-club" /></FullScreenMessage>;

  const items = NAV.filter((n) => (Array.isArray(n.perm) ? n.perm : [n.perm]).some((p) => can(p)));
  const active = (href: string) => (href === '/gestion' ? pathname === '/gestion' : pathname.startsWith(href));

  const nav = (
    <nav className="flex flex-col gap-0.5" aria-label="Navigation">
      {items.map((n) => (
        <Link key={n.href} href={n.href}
          className={cx('rounded-lg px-3 py-2 font-medium transition', active(n.href) ? 'bg-board text-night' : 'text-chalk/80 hover:bg-white/8 hover:text-chalk')}>
          {n.label}
        </Link>
      ))}
    </nav>
  );

  const side = (
    <div className="flex h-full flex-col gap-6 p-4">
      <Link href="/gestion" className="flex items-center gap-3">
        <ClubMark brand={membership.club} size={40} />
        <div className="min-w-0">
          <p className="font-display text-2xl font-extrabold leading-none">COMPTOIR</p>
          <p className="truncate text-xs text-steel">{membership.club.name}</p>
        </div>
      </Link>
      {can('caisse') ? (
        <Link href="/gestion/soirees?encaisser=1" className="rounded-xl bg-club px-3 py-2.5 text-center font-semibold text-club-2">Encaisser</Link>
      ) : null}
      <div className="flex-1 overflow-auto">{nav}</div>
      <div className="flex flex-col gap-2 border-t border-white/10 pt-4 text-sm">
        {ctx!.memberships.length > 1 ? (
          <select value={membership.club_id} onChange={(e) => selectClub(e.target.value)} aria-label="Club"
            className="h-9 rounded-lg bg-night-2 px-2 text-chalk">
            {ctx!.memberships.map((m) => <option key={m.club_id} value={m.club_id}>{m.club.name}</option>)}
          </select>
        ) : null}
        <DemoBadge />
        <p className="text-chalk">{membership.display_name} <span className="text-steel">({membership.role.name})</span></p>
        {ctx!.profile && (can('transferts') || can('commandes')) ? <PushOptIn profileId={ctx!.profile.id} /> : null}
        <button onClick={async () => { await signOut(); router.replace('/connexion'); }} className="self-start text-steel hover:text-chalk">Se déconnecter</button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[248px_1fr]">
      <aside className="no-print hidden lg:block sticky top-0 h-dvh bg-night text-chalk">{side}</aside>
      <header className="no-print lg:hidden sticky top-0 z-30 flex items-center gap-3 bg-night px-4 py-3 text-chalk">
        <button onClick={() => setOpen(true)} className="h-10 rounded-lg px-3 ring-1 ring-white/20" aria-label="Ouvrir le menu">Menu</button>
        <ClubMark brand={membership.club} size={32} />
        <p className="font-display text-xl font-bold">COMPTOIR</p>
        {can('caisse') ? (
          <Link href="/gestion/soirees?encaisser=1" className="ml-auto rounded-lg bg-club px-3 py-2 text-sm font-semibold text-club-2">Encaisser</Link>
        ) : null}
      </header>
      {open ? (
        <div className="no-print fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal>
          <button className="absolute inset-0 bg-night/60" onClick={() => setOpen(false)} aria-label="Fermer le menu" />
          <div className="relative h-full w-72 bg-night text-chalk">{side}</div>
        </div>
      ) : null}
      <div className="min-w-0">
        {offline ? <p className="no-print bg-warn px-4 py-1.5 text-center text-sm font-semibold text-night">Hors ligne : les données affichées peuvent dater.</p> : null}
        {can('transferts') ? <RestockAlerts clubId={membership.club_id} /> : null}
        <main className="mx-auto w-full max-w-7xl px-4 py-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  );
}

/** En-tête de page du bureau */
export function PageHeader({ title, sub, actions }: { title: string; sub?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="font-display text-4xl font-bold leading-none lg:text-5xl">{title}</h1>
        {sub ? <div className="mt-2 text-steel">{sub}</div> : null}
      </div>
      {actions ? <div className="no-print flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
