import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type ConnectedPayoutStatus =
  | "NOT_STARTED"
  | "PENDING"
  | "RESTRICTED"
  | "READY"
  | "DISABLED";

export interface StripeAccountForPayout {
  id: string;
  country?: string | null;
  payouts_enabled?: boolean | null;
  details_submitted?: boolean | null;
  capabilities?: { transfers?: string | null } | null;
  requirements?: {
    disabled_reason?: string | null;
    currently_due?: string[] | null;
    past_due?: string[] | null;
  } | null;
  external_accounts?: {
    data?: Array<{ last4?: string | null }>;
  } | null;
  settings?: {
    payouts?: {
      schedule?: unknown;
    } | null;
  } | null;
}

function isDisabledReason(disabledReason: string | null): boolean {
  return (
    disabledReason === "listed" ||
    disabledReason === "other" ||
    disabledReason?.startsWith("rejected.") === true
  );
}

export function deriveConnectedPayoutStatus(
  account: StripeAccountForPayout,
): ConnectedPayoutStatus {
  const payoutsEnabled = account.payouts_enabled === true;
  const transfersActive = account.capabilities?.transfers === "active";
  const detailsSubmitted = account.details_submitted === true;
  const disabledReason = account.requirements?.disabled_reason ?? null;
  const pastDue = account.requirements?.past_due ?? [];

  if (payoutsEnabled && transfersActive) return "READY";
  if (isDisabledReason(disabledReason)) return "DISABLED";
  if (disabledReason || pastDue.length > 0) return "RESTRICTED";
  if (detailsSubmitted) return "PENDING";
  return "NOT_STARTED";
}

function externalAccountLast4(account: StripeAccountForPayout): string | null {
  return account.external_accounts?.data?.find((a) => a.last4)?.last4 ?? null;
}

export function connectedPayoutAccountDataFromStripe(
  account: StripeAccountForPayout,
  opts: { lastSyncedEventAt?: Date; omitCountry?: boolean } = {},
) {
  const schedule = account.settings?.payouts?.schedule;

  return {
    // Country is the creator's IMMUTABLE payout country — set ONCE at creation
    // and never rewritten afterwards. Sync paths (webhook / status GET) pass
    // `omitCountry` so a later Stripe payload can't silently change it; only the
    // account-creation write includes it. (Defense-in-depth for immutability.)
    ...(opts.omitCountry ? {} : { country: account.country ?? "US" }),
    payoutsEnabled: account.payouts_enabled === true,
    transfersActive: account.capabilities?.transfers === "active",
    detailsSubmitted: account.details_submitted === true,
    disabledReason: account.requirements?.disabled_reason ?? null,
    requirementsCurrentlyDue: account.requirements?.currently_due ?? [],
    requirementsPastDue: account.requirements?.past_due ?? [],
    externalAccountLast4: externalAccountLast4(account),
    payoutScheduleJson:
      schedule == null
        ? Prisma.DbNull
        : (schedule as Prisma.InputJsonValue),
    status: deriveConnectedPayoutStatus(account),
    ...(opts.lastSyncedEventAt ? { lastSyncedEventAt: opts.lastSyncedEventAt } : {}),
  };
}

export async function syncConnectedPayoutAccountFromStripe(
  account: StripeAccountForPayout,
  lastSyncedEventAt?: Date,
): Promise<{ count: number }> {
  // Codex D4: enforce MONOTONIC application. Stripe does not guarantee account.updated
  // ordering, so a late (older) event must NEVER clobber a newer snapshot. When a
  // timestamp is provided, guard the write so it applies ONLY when the incoming event
  // is newer than what we last stored (or we've never stored one). A live
  // accounts.retrieve persists with its retrieval time (see the rearm path), so it
  // supersedes any already-delivered event and later genuinely-newer events supersede it.
  const where: Prisma.ConnectedPayoutAccountWhereInput = lastSyncedEventAt
    ? {
        stripeAccountId: account.id,
        OR: [
          { lastSyncedEventAt: null },
          { lastSyncedEventAt: { lt: lastSyncedEventAt } },
        ],
      }
    : { stripeAccountId: account.id };
  return prisma.connectedPayoutAccount.updateMany({
    where,
    data: connectedPayoutAccountDataFromStripe(account, {
      lastSyncedEventAt,
      omitCountry: true,
    }),
  });
}
