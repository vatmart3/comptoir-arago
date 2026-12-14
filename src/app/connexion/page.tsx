'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useSession } from '@/lib/session';
import { Button, ErrorNote, Field, Input } from '@/components/ui';
import { DemoAccounts } from '@/components/demo/Demo';
import { DEMO } from '@/lib/demo/config';

export default function Connexion() {
  const router = useRouter();
  const { status, ctx, refresh } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'ready' && ctx?.memberships.length) router.replace('/gestion');
  }, [status, ctx, router]);

  const submit = (e: React.FormEvent) => { e.preventDefault(); void signIn(email, password); };

  const signIn = async (mail: string, pass: string) => {
    setBusy(true); setError(null);
    const sb = supabase();
    const current = (await sb.auth.getSession()).data.session;
    if (current?.user.is_anonymous) await sb.auth.signOut();
    const { error } = await sb.auth.signInWithPassword({ email: mail.trim(), password: pass });
    if (error) {
      setError(error.message.includes('Invalid') ? 'E-mail ou mot de passe incorrect.' : error.message);
      setBusy(false);
      return;
    }
    const c = await refresh();
    setBusy(false);
    if (!c?.memberships.length) setError("Ce compte n'est rattaché à aucun club. Demandez à un admin de vous ajouter.");
    else router.replace('/gestion');
  };

  const forgot = async () => {
    if (DEMO) return setInfo("En mode démo, aucun e-mail n'est envoyé : utilisez un des comptes d'essai.");
    if (!email) return setError("Tapez d'abord votre e-mail.");
    const { error } = await supabase().auth.resetPasswordForEmail(email.trim(), { redirectTo: `${location.origin}/connexion/nouveau-mot-de-passe` });
    if (error) setError(error.message);
    else setInfo('Un lien pour choisir un nouveau mot de passe vient de vous être envoyé.');
  };

  return (
    <main className="min-h-dvh grid lg:grid-cols-[1.1fr_1fr]">
      <aside className="hidden lg:flex flex-col justify-between bg-night text-chalk p-12">
        <p className="font-display text-6xl font-extrabold leading-none">COMPTOIR</p>
        <div>
          <p className="font-display text-4xl font-bold leading-tight max-w-md">Le stock juste, la caisse qui suit, même en plein rush.</p>
          <p className="mt-3 text-steel max-w-md">Réceptions, soirées, inventaires et bilans de la buvette.</p>
        </div>
        <div className="joute-stripes h-3 rounded-full" aria-hidden />
      </aside>
      <section className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm flex flex-col gap-5">
          <div>
            <p className="font-display text-4xl font-extrabold lg:hidden">COMPTOIR</p>
            <h1 className="font-display text-3xl font-bold">Espace bureau</h1>
            <p className="text-steel">Responsables et administrateurs du club.</p>
          </div>
          <Field label="E-mail">
            <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Mot de passe">
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <ErrorNote>{error}</ErrorNote>
          {info ? <p className="rounded-xl bg-ok/15 px-3 py-2 text-sm">{info}</p> : null}
          <Button type="submit" size="lg" busy={busy}>Se connecter</Button>
          <button type="button" onClick={forgot} className="text-sm text-club underline-offset-4 hover:underline self-start">Mot de passe oublié</button>
          <DemoAccounts busy={busy} onPick={(m, p) => { setEmail(m); setPassword(p); void signIn(m, p); }} />
        </form>
      </section>
    </main>
  );
}
