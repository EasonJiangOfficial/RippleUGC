/**
 * Creator payout-destination change audit + notification (WISE-DESIGN-SPEC §6 invariant 2,
 * security finding S1).
 *
 * A change to WHERE a creator gets paid is security- and fraud-relevant: an attacker (or a
 * mistaken admin act-as, which the routes now block outright) redirecting a payout must
 * leave a provable trail and alert both parties. This module is the single seam both the
 * upsert (POST) and the delete (DELETE) creator payout-info routes call so the audit row +
 * dual notification are written identically. It stores only the HMAC FINGERPRINT of the
 * destination (via `recipient-fingerprint`), never the raw destination, so a redirect is
 * provable without persisting a second copy of the plaintext.
 */
import { prisma } from "@/lib/prisma";
import { recipientFingerprint } from "@/lib/payout/recipient-fingerprint";
import { createNotification } from "@/lib/notification-service";

export interface PayoutDestinationDetails {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
}

/**
 * The keyed HMAC fingerprint of a payout destination, or `null` when there is no
 * destination (no prior record / a deletion). Deterministic — an unchanged destination
 * always fingerprints to the same value, so callers can compare old-vs-new to decide
 * whether anything actually changed.
 */
export function fingerprintDestination(
  method: string | null | undefined,
  details: PayoutDestinationDetails | null | undefined,
): string | null {
  if (!method) return null;
  return recipientFingerprint({ method, ...(details ?? {}) });
}

export interface RecordPayoutInfoChangeArgs {
  creatorId: string;
  brandId: string;
  /** The acting party — CREATOR for a self-service change on these routes. */
  actorType: string;
  /** The TRUE admin behind an impersonated change; null for a genuine creator change. */
  realAdminId?: string | null;
  method: string;
  oldFingerprint: string | null;
  newFingerprint: string | null;
}

/**
 * §6 invariant 2: append an auditable `CreatorPayoutInfoHistory` row for a payout-
 * destination change and notify BOTH the creator (self) and the brand. Notifications are
 * best-effort by design (they must never fail the caller's write flow). Call ONLY when the
 * destination actually changed (old/new fingerprints differ), so an identical re-save is
 * silent.
 */
export async function recordPayoutInfoChange(
  args: RecordPayoutInfoChangeArgs,
): Promise<void> {
  const {
    creatorId,
    brandId,
    actorType,
    realAdminId,
    method,
    oldFingerprint,
    newFingerprint,
  } = args;

  await prisma.creatorPayoutInfoHistory.create({
    data: {
      creatorId,
      brandId,
      actorType,
      realAdminId: realAdminId ?? null,
      method,
      oldFingerprint,
      newFingerprint,
    },
  });

  const removed = newFingerprint === null;

  // Notify the creator (self) — a payout-destination change is a security event they must
  // be able to catch even if they did not initiate it.
  await createNotification({
    userId: creatorId,
    type: "PAYOUT_INFO_CHANGED",
    title: removed
      ? "Your payout details were removed"
      : "Your payout details were updated",
    body: removed
      ? "Your saved payout destination for a brand was removed. If this wasn't you, contact support immediately."
      : "Your payout destination for a brand was changed. If this wasn't you, contact support immediately.",
    linkUrl: "/creator/settings",
  });

  // Notify the brand — a creator changing where they are paid is fraud-relevant and the
  // brand should verify before the next payout.
  await createNotification({
    userId: brandId,
    type: "PAYOUT_INFO_CHANGED",
    title: "A creator updated their payout details",
    body: "A creator in your program changed their payout destination. Verify before your next payout.",
    linkUrl: "/brand/payments",
  });
}
