import { CREDIT_RATE_VERSION, priceCredits } from "./rates";

/**
 * The admin credit calculator, EDITING ONLY (owner, 2026-10-21: *"disable the
 * credits system except for editing"*). Posting costs no credits on any plan,
 * so the only input is how many videos need an edit from a Ripple editor.
 */
export type CalculatorInput = { editedVideos: string | number };
export type CalculatorField = keyof CalculatorInput;

function integer(value: string | number): number {
  if (typeof value === "string" && !/^\d+$/.test(value.trim())) return NaN;
  const result = Number(value);
  return Number.isSafeInteger(result) && result >= 0 ? result : NaN;
}

/** Read-only projection of today's EDIT rate, never a charge or quota grant. */
export function calculateCreditUsage(input: CalculatorInput) {
  const editedVideos = integer(input.editedVideos);
  if (!Number.isFinite(editedVideos) || !Number.isSafeInteger(editedVideos * priceCredits("EDIT") * 2)) {
    return { ok: false as const, errors: { editedVideos: "Enter a whole number of videos, zero or more." } as Partial<Record<CalculatorField, string>> };
  }
  const editingCredits = editedVideos ? priceCredits("EDIT", editedVideos) : 0;
  return { ok: true as const, editedVideos, editingCredits, totalCredits: editingCredits, rateVersion: CREDIT_RATE_VERSION };
}

/**
 * What a plan's monthly credits buy, and what they cost Ripple, when every
 * credit is spent on edits (the only thing credits buy).
 */
export function planEditingEconomics(args: { monthlyListPrice: number; includedCredits: number; editCents: number }) {
  const edits = Math.floor(args.includedCredits / priceCredits("EDIT"));
  const directCostCents = edits * args.editCents;
  const priceCents = Math.round(args.monthlyListPrice * 100);
  const contributionCents = priceCents - directCostCents;
  return {
    edits,
    directCostCents,
    contributionCents,
    marginPercent: priceCents > 0 ? (contributionCents / priceCents) * 100 : null,
  };
}
