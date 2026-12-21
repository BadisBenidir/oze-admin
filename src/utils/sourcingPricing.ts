/** Marge par défaut d'une mission sans avance (advance_amount = 0, voir 0321/0322). */
export const ZERO_ADVANCE_MARGIN_PERCENT = 35;

/**
 * % de marge appliqué au coût d'achat d'une pièce de sourcing sur mesure :
 * (avance − enveloppe) / avance × 100, ou 35 % si la mission n'a pas d'avance.
 * Même règle que la vue reseller_sourcing_items et reseller_validate_sourcing_mission (0322/0323).
 */
export const sourcingMarginPercent = (advanceAmount: number, allocatedCostBudget: number): number =>
  advanceAmount > 0 ? ((advanceAmount - allocatedCostBudget) / advanceAmount) * 100 : ZERO_ADVANCE_MARGIN_PERCENT;
