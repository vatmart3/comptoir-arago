'use client';
import { useEffect, useState } from 'react';
import { DEMO, DEMO_ACCOUNTS } from '@/lib/demo/config';
import { demoDb, onDemoProgress, onDemoTab, resetDemo, takeDemoHere, type TabState } from '@/lib/demo/db';

/** Écran d'attente pendant la préparation de la base de démonstration (premier passage surtout). */
export function DemoGate() {
  const [step, setStep] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabState | null>(null);
  useEffect(() => {
    const off = onDemoProgress(setStep);
    const offTab = onDemoTab(setTab);
    demoDb().catch((e) => setError(e instanceof Error ? e.message : String(e)));
    return () => { off(); offTab(); };
  }, []);
  if (tab) {
    return (
      <div role="alertdialog" aria-labelledby="demo-tab" className="fixed inset-0 z-[100] grid place-items-center bg-night/95 px-6 text-center text-chalk">
        <div className="flex max-w-sm flex-col items-center gap-4">
          <p className="font-display text-5xl font-extrabold leading-none">COMPTOIR</p>
          <p id="demo-tab" className="text-lg">
            {tab === 'busy' ? 'La démo est déjà ouverte dans un autre onglet.' : 'La démo a été reprise dans un autre onglet.'}
          </p>
          <p className="text-sm text-steel">Elle ne peut tourner que dans un onglet à la fois.</p>
          {tab === 'busy' ? (
            <button onClick={() => { setTab(null); takeDemoHere(); }} className="rounded-xl bg-board px-5 py-3 font-semibold text-night">Utiliser la démo ici</button>
          ) : (
            <button onClick={() => location.reload()} className="rounded-xl bg-board px-5 py-3 font-semibold text-night">Revenir sur cet onglet</button>
          )}
        </div>
      </div>
    );
  }
  if (!step && !error) return null;
  return (
    <div role="status" aria-live="polite" className="fixed inset-0 z-[100] grid place-items-center bg-night/95 px-6 text-center text-chalk">
      <div className="flex max-w-sm flex-col items-center gap-4">
        <p className="font-display text-5xl font-extrabold leading-none">COMPTOIR</p>
        {error ? (
          <>
            <p>La démo n&apos;a pas pu démarrer dans ce navigateur ({error}).</p>
            <button onClick={() => location.reload()} className="rounded-xl bg-board px-5 py-3 font-semibold text-night">Réessayer</button>
          </>
        ) : (
          <>
            <span className="h-10 w-10 animate-spin rounded-full border-4 border-white/15 border-t-board" aria-hidden />
            <p className="text-lg font-semibold">{step}</p>
            <p className="text-sm text-steel">Mode démo : la base tourne dans votre navigateur. Le premier chargement prend quelques secondes.</p>
          </>
        )}
      </div>
    </div>
  );
}

/** Rappel « mode démo » et remise à zéro, dans le menu de gestion. */
export function DemoBadge() {
  const [busy, setBusy] = useState(false);
  if (!DEMO) return null;
  return (
    <div className="rounded-lg bg-board/15 px-3 py-2 text-xs text-chalk">
      <p className="font-semibold text-board">Mode démo</p>
      <p className="text-chalk/70">Données d&apos;essai, enregistrées dans ce navigateur seulement.</p>
      <button disabled={busy} onClick={async () => {
        if (!confirm('Effacer tout ce que vous avez fait dans la démo et repartir des données d\'origine ?')) return;
        setBusy(true); await resetDemo();
      }} className="mt-1 font-semibold text-board underline-offset-2 hover:underline">
        {busy ? 'Réinitialisation…' : 'Réinitialiser la démo'}
      </button>
    </div>
  );
}

/** Comptes d'essai, sur l'écran de connexion. */
export function DemoAccounts({ onPick, busy }: { onPick: (email: string, password: string) => void; busy: boolean }) {
  if (!DEMO) return null;
  return (
    <section aria-labelledby="demo-title" className="rounded-2xl border border-board/60 bg-board/10 p-4">
      <h2 id="demo-title" className="font-display text-xl font-bold">Essayer la démo</h2>
      <p className="mb-3 text-sm text-night/70">Club de l&apos;Arago avec 3 soirées passées et une à venir. Tout reste dans ce navigateur.</p>
      <div className="flex flex-col gap-2">
        {DEMO_ACCOUNTS.map((a) => (
          <button key={a.email} type="button" disabled={busy} onClick={() => onPick(a.email, a.password)}
            className="rounded-xl bg-night px-4 py-3 text-left font-semibold text-chalk transition hover:brightness-125 disabled:opacity-50">
            Entrer comme {a.label}
            <span className="block text-xs font-normal text-chalk/60">{a.email} · {a.password}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs text-night/60">
        Pour la caisse : ouvrez la soirée à venir dans Soirées, puis « Encaisser ». Bénévoles : Léa, Hugo, Chloé… avec le PIN 1234.
      </p>
    </section>
  );
}
