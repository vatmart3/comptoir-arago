'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Button, ErrorNote, Field, Input } from '@/components/ui';

export default function NouveauMotDePasse() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) return setError('8 caractères minimum.');
    setBusy(true);
    const { error } = await supabase().auth.updateUser({ password });
    setBusy(false);
    if (error) setError(error.message);
    else router.replace('/gestion');
  };
  return (
    <main className="min-h-dvh grid place-items-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm flex flex-col gap-5">
        <h1 className="font-display text-3xl font-bold">Choisir un mot de passe</h1>
        <Field label="Nouveau mot de passe" hint="8 caractères minimum">
          <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" size="lg" busy={busy}>Enregistrer</Button>
      </form>
    </main>
  );
}
