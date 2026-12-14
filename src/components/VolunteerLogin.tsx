'use client';
import { useEffect, useState } from 'react';
import { PinPad } from './PinPad';
import { ClubMark, cx } from './ui';
import type { ClubBrand } from '@/lib/types';
import { vibrate } from '@/lib/format';

export interface JoinResult { status: 'ok' | 'error'; message?: string; remaining?: number; created?: boolean }

/** Écran prénom + PIN, commun au QR code et à la tablette. */
export function VolunteerLogin({ brand, title, subtitle, names, onJoin, onBack }: {
  brand: Pick<ClubBrand, 'name' | 'short_name' | 'logo_url' | 'color_primary' | 'color_secondary' | 'color_accent'> | null;
  title: string;
  subtitle?: string;
  names?: string[];
  onJoin: (name: string, pin: string) => Promise<JoinResult>;
  onBack?: () => void;
}) {
  const [name, setName] = useState('');
  const [step, setStep] = useState<'name' | 'pin'>('name');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!names) setName(localStorage.getItem('comptoir-last-name') ?? '');
  }, [names]);

  const submit = async (p: string) => {
    setBusy(true); setError(null);
    try {
      const r = await onJoin(name.trim(), p);
      if (r.status === 'error') {
        vibrate([40, 60, 40]);
        setError(r.message + (r.remaining !== undefined && r.message === 'PIN incorrect' ? ` — encore ${r.remaining} essai${r.remaining > 1 ? 's' : ''}` : ''));
        setPin('');
      } else {
        localStorage.setItem('comptoir-last-name', name.trim());
      }
    } catch (e) {
      vibrate([40, 60, 40]);
      setError(e instanceof Error ? e.message : String(e));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-dvh bg-night text-chalk flex flex-col">
      <div className="joute-stripes h-2" aria-hidden />
      <header className="flex items-center gap-3 px-5 pt-5">
        {onBack ? <button onClick={step === 'pin' ? () => { setStep('name'); setPin(''); setError(null); } : onBack} className="h-11 rounded-xl px-3 ring-1 ring-white/20">Retour</button> : null}
        <ClubMark brand={brand} size={40} />
        <div className="min-w-0">
          <p className="font-display text-2xl font-bold leading-none truncate">{title}</p>
          {subtitle ? <p className="text-sm text-steel truncate">{subtitle}</p> : null}
        </div>
      </header>

      <div className="flex-1 flex flex-col items-center justify-center gap-6 px-5 py-8">
        {step === 'name' ? (
          <form className="w-full max-w-sm flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); if (name.trim().length >= 2) setStep('pin'); }}>
            <h1 className="font-display text-4xl font-bold text-center">Votre prénom</h1>
            {names?.length ? (
              <div className="grid grid-cols-2 gap-2 max-h-[45dvh] overflow-auto">
                {names.map((n) => (
                  <button type="button" key={n} onClick={() => { setName(n); setStep('pin'); }}
                    className={cx('h-14 rounded-xl bg-white/8 font-display text-2xl font-semibold ring-1 ring-white/10 active:bg-board active:text-night', name === n && 'ring-board')}>
                    {n}
                  </button>
                ))}
              </div>
            ) : null}
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="given-name"
              autoCapitalize="words"
              placeholder={names?.length ? 'Pas dans la liste ? Tapez-le' : 'Ex. Léa'}
              className="h-16 rounded-2xl bg-white/8 px-5 text-center font-display text-3xl font-semibold outline-none ring-1 ring-white/15 focus:ring-board placeholder:text-chalk/30"
              aria-label="Prénom"
            />
            <button disabled={name.trim().length < 2} className="h-16 rounded-2xl bg-board text-night font-display text-3xl font-extrabold disabled:opacity-30">
              Continuer
            </button>
          </form>
        ) : (
          <div className="flex flex-col items-center gap-6">
            <h1 className="font-display text-3xl font-bold text-center">{name}, votre PIN</h1>
            <p className="text-steel text-sm -mt-4 text-center max-w-xs">Première fois ? Choisissez 4 chiffres, ils deviennent votre PIN.</p>
            <PinPad value={pin} onChange={(v) => { setPin(v); setError(null); }} onComplete={submit} disabled={busy} error={Boolean(error)} />
            <p role="alert" className={cx('min-h-6 text-center font-semibold', error ? 'text-ko' : 'text-board')}>
              {busy ? 'Connexion…' : error}
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
