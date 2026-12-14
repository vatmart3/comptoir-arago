/** Comptage d'inventaire en cours, gardé sur l'appareil jusqu'à la validation. */
export interface InventoryDraft {
  id: string;              // identifiant de l'inventaire (stable : pas de doublon si on revalide)
  reason: string;
  started_at: string;
  /** par article : colis entiers + reste au détail (unités de stock) */
  counts: Record<string, { packs: string; loose: string }>;
}
export const draftKey = (clubId: string, locationId: string) => `comptoir-inventaire-${clubId}-${locationId}`;
