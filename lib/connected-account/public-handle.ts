/**
 * Write and remove TRACKING-ONLY accounts: a student's Instagram, TikTok or
 * YouTube account that a coach adds by username (owner, 2026-11-03).
 *
 * Modelled on `adminAttachPartnerHandle` (admin-connect.ts) minus the BOOSTED
 * gate and the admin audit row. The row is a `ConnectedAccount` with:
 *   provider "PUBLIC_HANDLE", accessToken "" (no API rail, so every publish
 *   edge refuses it), refreshToken / tokenExpiresAt / providerAccountId /
 *   needsReauthAt all null (so no token job ever selects it),
 *   platformUserId "handle:<lowercased>" (never collides with a real OAuth id).
 *
 * ⚠️ RUN `upsertPublicHandleAccount` INSIDE A READ COMMITTED TRANSACTION (the
 * default). Its handle-scoped advisory lock ({@link lockPublicHandle}) is the
 * one that every login connect's retire takes too (public-handle-upgrade.ts),
 * so a coach add and a login of the same handle serialize, and so do two adds
 * of one handle by anyone. Under READ COMMITTED each statement after the lock
 * sees every row committed before it; a SERIALIZABLE snapshot is taken at the
 * lock statement, BEFORE the wait, and would miss a login that committed while
 * it waited. `disconnectPublicHandleAccount` is one conditional update and
 * needs only a transaction.
 *
 * ⛔ No password, cookie or token is ever written. ⛔ No trial-fingerprint row:
 * a synthetic id would pollute that table.
 */
import type { Prisma, Platform } from "@prisma/client";
import { normalizeHandle } from "@/lib/connected-account/handle-format";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import { refuseAdminControlledCampaignWrite } from "@/lib/connected-account/campaign-bind-guard";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

export const PUBLIC_HANDLE_PLATFORM_USER_ID_PREFIX = "handle:";

export function publicHandlePlatformUserId(handle: string): string {
  return `${PUBLIC_HANDLE_PLATFORM_USER_ID_PREFIX}${handle.toLowerCase()}`;
}

export interface PublicHandleAccount {
  id: string;
  platform: Platform;
  username: string;
  campaignId: string | null;
}

export type UpsertPublicHandleResult =
  | { kind: "ok"; account: PublicHandleAccount; revived: boolean }
  | { kind: "already-connected" }
  | { kind: "held-by-other-user" }
  | { kind: "invalid"; error: string };

export type DisconnectPublicHandleResult =
  | { kind: "ok" }
  | { kind: "not-found" }
  | { kind: "invalid"; error: string };

type GuardDb = Parameters<typeof refuseAdminControlledCampaignWrite>[2];

const ACCOUNT_SELECT = {
  id: true,
  platform: true,
  username: true,
  campaignId: true,
} as const;

/**
 * Case-insensitive username match, with or without a stored leading `@`.
 *
 * ⚠️ A CANDIDATE filter only: Prisma compiles `equals` + `insensitive` to an
 * unescaped ILIKE, where `_` (legal in every trackable handle) is a wildcard,
 * so `john_doe` also hits `john.doe`. Confirm every hit with
 * {@link isSameHandle}.
 */
export function sameHandleWhere(handle: string) {
  return {
    OR: [
      { username: { equals: handle, mode: "insensitive" as const } },
      { username: { equals: `@${handle}`, mode: "insensitive" as const } },
    ],
  };
}

/** Exact case-insensitive equality, ignoring one stored leading `@`. */
export function isSameHandle(username: string | null | undefined, handle: string): boolean {
  return (username ?? "").trim().replace(/^@/, "").toLowerCase() === handle.toLowerCase();
}

/**
 * The handle's advisory lock. Taken by a coach add and by every login
 * connect's retire, so the two never both miss each other (module doc).
 */
export async function lockPublicHandle(
  tx: Prisma.TransactionClient,
  platform: string,
  handle: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('public-handle'), hashtext(${`${platform}:${handle.toLowerCase()}`}))`;
}

export const TRACKING_ONLY_BRAND_DEAL_MESSAGE =
  "A username-only account can't be attached to a brand-sponsored UGC deal. Connect the account with login first.";

/**
 * A tracking-only account is UNVERIFIED (a coach can add any handle), so it may
 * never sit on a brand-sponsored deal: the feed engine would import its posts
 * with that deal's pay snapshot, and the brand would pay for views the student
 * never proved are theirs. Personal deals and community replicas only.
 * Fails closed like `isBrandSponsoredReplica`: a brand-linked deal whose
 * `brand.orgType` did not load counts as sponsored. Callers load `brand.orgType`.
 */
export function refusesTrackingOnlyOnBrandDeal(
  account: { provider: string | null },
  campaign: { brandId: string | null; brand?: { orgType?: string | null } | null },
): boolean {
  return (
    account.provider === PUBLIC_HANDLE_PROVIDER &&
    campaign.brandId != null &&
    campaign.brand?.orgType !== COMMUNITY_ORG_TYPE
  );
}

/** A legacy row (retired PARTNER) already holds this handle's storage key. */
export const HANDLE_KEY_TAKEN_MESSAGE =
  "This account can't be added by username. The student can log in to it from their Accounts page.";

export async function upsertPublicHandleAccount(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    platform: string;
    handle: string;
    campaignId?: string | null;
  },
): Promise<UpsertPublicHandleResult> {
  const normalized = normalizeHandle(input.platform, input.handle);
  if (!normalized.ok) return { kind: "invalid", error: normalized.error };
  const handle = normalized.handle;
  const platform = input.platform as Platform;
  const platformUserId = publicHandlePlatformUserId(handle);
  const campaignId = input.campaignId ?? null;

  await lockPublicHandle(tx, platform, handle);

  // D11: any LIVE row for this platform + handle, any provider.
  const live = (
    await tx.connectedAccount.findMany({
      where: { platform, disconnectedAt: null, ...sameHandleWhere(handle) },
      select: { userId: true, username: true },
    })
  ).filter((row) => isSameHandle(row.username, handle));
  if (live.some((row) => row.userId === input.userId)) {
    return { kind: "already-connected" };
  }
  if (live.length > 0) return { kind: "held-by-other-user" };

  if (campaignId) {
    // ponytail: no row lock, so an archive racing this add can leave the row
    // on a just-archived personal deal; the coach can move it off (assign
    // accepts archived personal deals as the origin). Lock the deal row
    // FOR SHARE if that ever matters.
    const campaign = await tx.campaign.findFirst({
      where: { id: campaignId, userId: input.userId, archivedAt: null },
      select: { id: true, brandId: true, brand: { select: { orgType: true } } },
    });
    if (!campaign) return { kind: "invalid", error: "UGC deal not found." };
    if (refusesTrackingOnlyOnBrandDeal({ provider: PUBLIC_HANDLE_PROVIDER }, campaign)) {
      return { kind: "invalid", error: TRACKING_ONLY_BRAND_DEAL_MESSAGE };
    }
  }

  const key = {
    userId_platform_platformUserId: { userId: input.userId, platform, platformUserId },
  };
  // A disconnected PUBLIC_HANDLE row for this handle is revived, not duplicated.
  const existing = await tx.connectedAccount.findUnique({
    where: key,
    select: { id: true, provider: true },
  });
  // A retired legacy PARTNER row with the same storage key stays retired: a
  // revive would rewrite it as PUBLIC_HANDLE and bring its old posts back.
  if (existing && existing.provider !== PUBLIC_HANDLE_PROVIDER) {
    return { kind: "invalid", error: HANDLE_KEY_TAKEN_MESSAGE };
  }

  if (campaignId) {
    const refusal = await refuseAdminControlledCampaignWrite(
      [campaignId],
      existing?.id ?? null,
      tx as unknown as GuardDb,
    );
    if (refusal) return { kind: "invalid", error: refusal.message };
  }

  const fields = {
    username: handle,
    provider: PUBLIC_HANDLE_PROVIDER,
    accessToken: "",
    refreshToken: null,
    tokenExpiresAt: null,
    providerAccountId: null,
    needsReauthAt: null,
    campaignId,
  };
  const account = await tx.connectedAccount.upsert({
    where: key,
    create: { userId: input.userId, platform, platformUserId, ...fields },
    // A revive starts a new run for this handle: the old run's failures (and
    // the tick's 24 h back-off on them, lib/sync/sync-health.ts) do not carry
    // over. A new handle is a new row (the handle is the key), so starts clean.
    update: {
      ...fields,
      disconnectedAt: null,
      syncFailCount: 0,
      syncErrorAt: null,
      syncErrorKind: null,
      syncFailingSince: null,
    },
    select: ACCOUNT_SELECT,
  });
  return { kind: "ok", account, revived: existing !== null };
}

/**
 * Soft disconnect: `disconnectedAt = now`, `campaignId = null`. History
 * (PlatformPost rows) stays on the row. Touches only `userId`'s own LIVE
 * PUBLIC_HANDLE rows — a login account is never matched here.
 */
export async function disconnectPublicHandleAccount(
  tx: Prisma.TransactionClient,
  input: { userId: string; accountId: string; now?: Date },
): Promise<DisconnectPublicHandleResult> {
  const where = {
    id: input.accountId,
    userId: input.userId,
    provider: PUBLIC_HANDLE_PROVIDER,
    disconnectedAt: null,
  };
  const row = await tx.connectedAccount.findFirst({
    where,
    select: { id: true, campaignId: true },
  });
  if (!row) return { kind: "not-found" };

  const refusal = await refuseAdminControlledCampaignWrite(
    [row.campaignId],
    row.id,
    tx as unknown as GuardDb,
  );
  if (refusal) return { kind: "invalid", error: refusal.message };

  const { count } = await tx.connectedAccount.updateMany({
    where,
    data: { disconnectedAt: input.now ?? new Date(), campaignId: null },
  });
  return count === 1 ? { kind: "ok" } : { kind: "not-found" };
}
