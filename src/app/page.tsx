'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useSession } from '@/lib/session';
import { ClubMark, Spinner } from '@/components/ui';

export default function Accueil() {
  const { status, ctx, brand } = useSession();
  const router = useRouter();
  const [code, setCode] = useState('');

  useEffect(() => {
    if (status !== 'ready' || !ctx) return;
    if (ctx.memberships.length && !ctx.device_session) router.replace('/gestion');
  }, [status, ctx, router]);

  const joinWithCode = (e: React.FormEvent) => {
    e.preventDefault();
    const token = code.trim().split('/').pop();
    if (token) router.push(`/rejoindre/${token}`);
  };

  return (
    <main className="min-h-dvh bg-night text-chalk flex flex-col">
      <div className="joute-stripes h-2 opacity-90" aria-hidden />
      <div className="flex-1 mx-auto w-full max-w-lg px-6 py-10 flex flex-col gap-10">
        <header className="flex items-center gap-4">
          <ClubMark brand={brand} size={52} />
          <div>
            <p className="font-display text-5xl font-extrabold tracking-tight leading-none">COMPTOIR</p>
            <p className="text-steel">{brand?.name ?? 'La buvette du club'}</p>
          </div>
        </header>

        {status === 'loading' ? (
          <div className="grid place-items-center py-20 text-board"><Spinner /></div>
        ) : ctx?.device_session ? (
          <section className="flex flex-col gap-4">
            <p className="text-lg">Bonjour {ctx.device_session.display_name}, votre caisse est toujours ouverte.</p>
            <Link href="/caisse" className="rounded-2xl bg-board text-night font-display text-3xl font-extrabold px-6 py-6 text-center active:scale-[.98] transition">
              Reprendre {ctx.device_session.register_name}
            </Link>
          </section>
        ) : (
          <>
            <section className="flex flex-col gap-4">
              <h1 className="font-display text-3xl font-bold leading-tight">Vous tenez une caisse ce soir&nbsp;?</h1>
              <p className="text-chalk/80">
                Scannez le QR code de votre caisse avec l&apos;appareil photo de votre téléphone, puis tapez votre prénom et votre PIN.
              </p>
              <form onSubmit={joinWithCode} className="flex gap-2">
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Ou collez le lien / code de la caisse"
                  className="h-12 flex-1 rounded-xl bg-white/8 px-4 text-chalk placeholder:text-chalk/40 outline-none ring-1 ring-white/15 focus:ring-board"
                  aria-label="Code de la caisse"
                />
                <button className="h-12 rounded-xl bg-board px-5 font-semibold text-night">Rejoindre</button>
              </form>
            </section>

            <nav className="grid gap-3">
              <Link href="/tablette" className="group rounded-2xl bg-night-2 px-5 py-5 ring-1 ring-white/10 hover:ring-board transition">
                <span className="font-display text-2xl font-bold">Tablette du club</span>
                <span className="block text-sm text-steel">Choisir une caisse puis taper son PIN</span>
              </Link>
              <Link href="/connexion" className="group rounded-2xl bg-night-2 px-5 py-5 ring-1 ring-white/10 hover:ring-board transition">
                <span className="font-display text-2xl font-bold">Espace bureau</span>
                <span className="block text-sm text-steel">Responsables et admins : soirées, stock, bilans</span>
              </Link>
              <Link href="/guide" className="px-1 text-sm font-semibold text-board hover:underline">Première fois à la caisse ? Le guide en 3 gestes</Link>
            </nav>
          </>
        )}
      </div>
      <footer className="px-6 pb-6 text-center text-xs text-steel">COMPTOIR — conçu par MJAGENCY</footer>
    </main>
  );
}
