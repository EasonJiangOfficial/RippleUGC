/**
 * Payout-cadence label <-> Campaign.payCycleFrequency enum mapping.
 *
 * The brand settings page offers only the two cadences a brand picks for
 * automatic payouts (Bi-weekly / Monthly). The DB column still accepts the
 * full PayCycleFrequency set (NONE | WEEKLY | BIWEEKLY | MONTHLY) — those
 * remain editable on the payments page — but the simplified settings selector
 * maps to just these two. Kept as pure functions so both the UI and tests can
 * use them without rendering a client component.
 */

export type PayoutCadenceLabel = "Bi-weekly" | "Monthly";
export type PayCycleFrequencyEnum = "BIWEEKLY" | "MONTHLY";

/** Map the user-facing settings label to the Campaign.payCycleFrequency enum. */
export function cadenceLabelToEnum(
  label: PayoutCadenceLabel,
): PayCycleFrequencyEnum {
  return label === "Bi-weekly" ? "BIWEEKLY" : "MONTHLY";
}

/**
 * Map a stored Campaign.payCycleFrequency value back to a settings label.
 * Anything that isn't BIWEEKLY (including null, NONE, WEEKLY, or an unknown
 * value) falls back to "Monthly" — the safe default the settings selector
 * shows when no bi-weekly cadence is set.
 */
export function cadenceEnumToLabel(
  value: string | null | undefined,
): PayoutCadenceLabel {
  return value === "BIWEEKLY" ? "Bi-weekly" : "Monthly";
}
