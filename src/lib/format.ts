const eurFmt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const eur0Fmt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const numFmt = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 3 });
const costFmt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 3, maximumFractionDigits: 3 });

export const eur = (n: number | string | null | undefined) => eurFmt.format(Number(n ?? 0));
export const eur0 = (n: number | string | null | undefined) => eur0Fmt.format(Number(n ?? 0));
export const num = (n: number | string | null | undefined, digits = 2) =>
  new Intl.NumberFormat('fr-FR', { maximumFractionDigits: digits }).format(Number(n ?? 0));
export const qty = (n: number | string | null | undefined, unit?: string) => {
  const v = Number(n ?? 0);
  const u = unit && unit !== 'unité' ? ` ${unit}` : '';
  return `${numFmt.format(Math.round(v * 1000) / 1000)}${u}`;
};
/** Coût unitaire (CMP) : trois décimales sous 10 €, sinon un montant normal */
export const cost = (n: number | string | null | undefined) => (Math.abs(Number(n ?? 0)) < 10 ? costFmt : eurFmt).format(Number(n ?? 0));
/** « 0,25 L Fût bière pression », « 0,125 Pizza » (l'unité n'est pas répétée si le nom la contient) */
export const ingredient = (n: number | string | null | undefined, unit: string | undefined, name: string) => {
  const repeat = unit && name.toLowerCase().startsWith(unit.toLowerCase());
  return `${qty(n, repeat ? undefined : unit)} ${name}`;
};
/** Montant « tableau d'affichage » : 12,50 */
export const board = (n: number) => Number(n).toFixed(2).replace('.', ',');

export const dateLong = (d: string | Date) =>
  new Date(d).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const dateShort = (d: string | Date) =>
  new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
export const time = (d: string | Date) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
export const dateTime = (d: string | Date) => `${dateShort(d)} ${time(d)}`;

export const movementLabels: Record<string, string> = {
  reception: 'Réception',
  vente: 'Vente',
  transfert_sortie: 'Transfert (sortie)',
  transfert_entree: 'Transfert (entrée)',
  perte_casse: 'Casse / perte',
  offert: 'Offert (invité)',
  conso_benevoles: 'Conso bénévoles',
  conso_joueurs: 'Conso joueurs',
  perime: 'Périmé',
  perte_pression: 'Perte pression',
  ajustement_inventaire: 'Ajustement inventaire',
  retour_fournisseur: 'Retour fournisseur',
};

export const permissionLabels: Record<string, string> = {
  caisse: 'Encaisser (mode caisse)',
  reappro_demander: 'Demander du réappro',
  casse_signaler: 'Signaler une casse',
  offerts: 'Faire des offerts',
  soirees: 'Ouvrir et clôturer les soirées',
  receptions: 'Saisir les livraisons',
  transferts: 'Transferts et réappro',
  inventaires: 'Inventaires et corrections',
  stock_voir: 'Voir le stock et le journal',
  commandes: 'Liste de commande, fournisseurs',
  bilans: 'Bilans, tableau de bord, exports',
  catalogue: 'Produits, prix, recettes',
  equipe: 'Utilisateurs et rôles',
  reglages: 'Emplacements, caisses, réglages',
};

export function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  // repli pour vieux navigateurs
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Identifiant stable de l'appareil (pour la traçabilité des mouvements) */
export function deviceId(): string {
  if (typeof window === 'undefined') return 'serveur';
  let id = localStorage.getItem('comptoir-device-id');
  if (!id) { id = uuid(); localStorage.setItem('comptoir-device-id', id); }
  return id;
}

export function vibrate(pattern: number | number[] = 12) {
  try { navigator.vibrate?.(pattern); } catch { /* iOS */ }
}
