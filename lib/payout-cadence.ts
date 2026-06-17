/**
 * Payout-cadence label <-> Campaign.payCycleFrequency enum mapping.
 *
 * The brand settings page lets a brand pick how often creators are paid out
 * automatically. It offers the three real cadences the pay-cycle scheduler
 * supports — Weekly, Bi-weekly, and Monthly — ordered shortest → longest.
 * The DB column also accepts NONE (no automatic cycles), which the settings
 * selector does not surface; an unset / NONE / unknown stored value falls back
 * to the safe "Monthly" default. The payments page exposes the full set
 * (including NONE) separately. Kept as pure functions so both the UI and tests
 * can use them without rendering a client component.
 */

export type PayoutCadenceLabel =
  | "Weekly"
  | "Bi-weekly"
  | "Monthly"
  | "Specific days";
export type PayCycleFrequencyEnum =
  | "WEEKLY"
  | "BIWEEKLY"
  | "MONTHLY"
  | "DAYS_OF_MONTH";

/** The cadence label that pays on a brand-chosen set of days-of-month. */
export const SPECIFIC_DAYS_LABEL: PayoutCadenceLabel = "Specific days";

/**
 * The cadence options the settings selector renders, in display order
 * (shortest cycle → longest, with the custom days-of-month option last).
 * Drives the <option> list so the UI and the label↔enum mapping can never
 * drift apart.
 */
export const PAYOUT_CADENCE_LABELS: readonly PayoutCadenceLabel[] = [
  "Weekly",
  "Bi-weekly",
  "Monthly",
  "Specific days",
] as const;

/** Map the user-facing settings label to the Campaign.payCycleFrequency enum. */
export function cadenceLabelToEnum(
  label: PayoutCadenceLabel,
): PayCycleFrequencyEnum {
  switch (label) {
    case "Weekly":
      return "WEEKLY";
    case "Bi-weekly":
      return "BIWEEKLY";
    case "Monthly":
      return "MONTHLY";
    case "Specific days":
      return "DAYS_OF_MONTH";
  }
}

/**
 * Map a stored Campaign.payCycleFrequency value back to a settings label.
 * Known cadences map to their labels; everything else (including null, NONE,
 * MONTHLY, or an unknown value) falls back to "Monthly" — the safe default the
 * settings selector shows when no other cadence is set.
 */
export function cadenceEnumToLabel(
  value: string | null | undefined,
): PayoutCadenceLabel {
  switch (value) {
    case "WEEKLY":
      return "Weekly";
    case "BIWEEKLY":
      return "Bi-weekly";
    case "DAYS_OF_MONTH":
      return "Specific days";
    default:
      return "Monthly";
  }
}
