'use client';
import { ClubMark } from '@/components/ui';
import { useSession } from '@/lib/session';

const STEPS = [
  {
    title: 'Je touche les produits',
    text: 'Chaque toucher ajoute un article. Erreur ? Touchez le ticket, puis − pour retirer.',
  },
  {
    title: 'Je choisis le paiement',
    text: 'Espèces : touchez le billet donné, « À rendre » s’affiche en grand. CB : encaissez sur le terminal, puis « Paiement CB accepté ».',
  },
  {
    title: 'Je valide',
    text: 'L’écran devient vert : c’est enregistré. Touchez l’écran pour le client suivant.',
  },
];

const OTHERS: [string, string][] = [
  ['Annuler le dernier ticket', 'erreur sur le ticket qui vient d’être validé (2 minutes)'],
  ['Offert', 'pour un bénévole, un joueur ou un invité : rien n’est encaissé'],
  ['Menu → Il manque…', 'le responsable est prévenu sur son téléphone'],
  ['Menu → Casse / perte', 'bouteille cassée, produit tombé'],
];

/** Guide bénévole, lisible sur téléphone et imprimable en A4 pour le comptoir. */
export default function GuidePage() {
  const { brand } = useSession();
  return (
    <main className="min-h-dvh bg-night px-5 py-8 text-chalk print:bg-white print:text-night">
      <div className="mx-auto flex max-w-2xl flex-col gap-8">
        <header className="flex items-center gap-4">
          {brand ? <ClubMark brand={brand} size={48} /> : null}
          <div>
            <p className="font-display text-sm font-bold text-board print:text-night">COMPTOIR, guide bénévole</p>
            <h1 className="font-display text-5xl font-extrabold leading-none">Encaisser en 3 gestes</h1>
          </div>
        </header>

        <section className="rounded-2xl bg-night-2 p-5 print:border print:border-night print:bg-white">
          <h2 className="mb-2 font-display text-2xl font-bold">Avant de commencer</h2>
          <p className="text-chalk/85 print:text-night">
            Scannez le QR code de votre caisse (ou touchez la caisse sur la tablette du club), tapez votre prénom puis votre PIN à 4 chiffres.
            Première fois : choisissez votre PIN, il sera le vôtre pour la saison.
          </p>
        </section>

        <ol className="flex flex-col gap-4">
          {STEPS.map((s, i) => (
            <li key={s.title} className="grid grid-cols-[4.5rem_1fr] items-start gap-4">
              <span className="scoreboard grid h-[4.5rem] place-items-center rounded-2xl bg-board font-display text-6xl font-extrabold text-night print:border-2 print:border-night print:bg-white" aria-hidden>
                {i + 1}
              </span>
              <div>
                <h2 className="font-display text-3xl font-bold leading-tight">{s.title}</h2>
                <p className="text-lg text-chalk/85 print:text-night">{s.text}</p>
              </div>
            </li>
          ))}
        </ol>

        <section>
          <h2 className="mb-2 font-display text-2xl font-bold">Les autres boutons</h2>
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_1fr]">
            {OTHERS.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="font-semibold">{k}</dt>
                <dd className="mb-2 text-chalk/80 sm:mb-0 print:text-night">{v}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-2xl bg-warn/15 p-5 ring-1 ring-warn/40 print:bg-white print:ring-night">
          <h2 className="mb-1 font-display text-2xl font-bold">Sans réseau ? On continue.</h2>
          <p className="text-chalk/85 print:text-night">
            Le voyant passe à l&apos;orange (« hors ligne », « 3 tickets en attente ») : les ventes restent dans le téléphone et partent
            toutes seules au retour du réseau, sans doublon. Ne fermez pas l&apos;appli tant qu&apos;il reste des tickets en attente.
          </p>
        </section>

        <button type="button" onClick={() => window.print()} className="no-print self-start rounded-xl bg-board px-4 py-2.5 font-semibold text-night">
          Imprimer pour le comptoir
        </button>
      </div>
    </main>
  );
}
