/**
 * Shared types for the native creator referral program.
 */
import type { ReferralAttributionStatus } from "@prisma/client";

/** Admin-facing settings shape returned by GET /api/admin/referrals/settings. */
export interface ReferralProgramSettingsDto {
  id: string;
  enabled: boolean;
  /** Legacy fallback when plan tier is unknown. */
  referrerRewardCents: number;
  referrerRewardLiteCents: number;
  referrerRewardProCents: number;
  referrerRewardMaxCents: number;
  attributionWindowDays: number;
  minWithdrawalCents: number;
  /** Legacy/history only; never applied by cash-only referral checkout. */
  stripeCouponId: string | null;
  /** Legacy/history only; never applied by cash-only referral checkout. */
  stripePromotionCodeId: string | null;
  updatedAt: string;
}

/** Human-readable labels for attribution funnel statuses. */
export const REFERRAL_ATTRIBUTION_STATUS_LABELS: Record<
  ReferralAttributionStatus,
  string
> = {
  CLICKED: "Clicked",
  SIGNED_UP: "Signed up",
  CONVERTED: "Converted",
  REVERSED: "Reversed",
  INVALID: "Invalid",
};
