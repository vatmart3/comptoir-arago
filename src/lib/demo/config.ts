// Mode démo : sans projet Supabase configuré, l'appli embarque sa propre base Postgres (PGlite)
// dans le navigateur, avec le club de démonstration. Rien ne quitte l'appareil.
export const DEMO = !process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.NEXT_PUBLIC_DEMO === '1';

/** Adresse fictive : toutes les requêtes Supabase vers elle sont servies dans le navigateur. */
export const DEMO_URL = 'https://demo.comptoir.invalid';

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** Fausse clé « anon » au format JWT (jamais vérifiée ailleurs que par l'émulateur). */
export const DEMO_ANON_KEY = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'anon', iss: 'comptoir-demo' })}.demo`;

export const DEMO_ACCOUNTS = [
  { label: 'Admin (MJAGENCY)', email: 'admin@comptoir.demo', password: 'comptoir-demo' },
  { label: 'Responsable buvette (Sandrine)', email: 'resp@comptoir.demo', password: 'comptoir-demo' },
] as const;
