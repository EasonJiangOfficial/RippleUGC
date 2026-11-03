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
 * ⚠️ RUN `upsertPublicHandleAccount` INSIDE A SERIALIZABLE TRANSACTION
 * (`prisma.$transaction(fn, { isolationLevel: Serializable })`) and map a
 * retryable conflict (`isRetryableTxConflict`) to a 409. Its handle-scoped
 * advisory lock serializes two adds of the same handle; Serializable keeps the
 * campaign check and the write together. `disconnectPublicHandleAccount` is one
 * conditional update and needs only a transaction.
 *
 * ⛔ No password, cookie or token is ever written. ⛔ No trial-fingerprint row:
 * a synthetic id would pollute that table.
 */
import type { Prisma, Platform } from "@prisma/client";
import { normalizeHandle } from "@/lib/connected-account/handle-format";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import { refuseAdminControlledCampaignWrite } from "@/lib/connected-account/campaign-bind-guard";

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

/** Case-insensitive username match, with or without a stored leading `@`. */
function sameHandleWhere(handle: string) {
  return {
    OR: [
      { username: { equals: handle, mode: "insensitive" as const } },
      { username: { equals: `@${handle}`, mode: "insensitive" as const } },
    ],
  };
}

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

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('public-handle'), hashtext(${`${platform}:${handle.toLowerCase()}`}))`;

  // D11: any LIVE row for this platform + handle, any provider.
  const live = await tx.connectedAccount.findMany({
    where: { platform, disconnectedAt: null, ...sameHandleWhere(handle) },
    select: { userId: true },
  });
  if (live.some((row) => row.userId === input.userId)) {
    return { kind: "already-connected" };
  }
  if (live.length > 0) return { kind: "held-by-other-user" };

  if (campaignId) {
    const campaign = await tx.campaign.findFirst({
      where: { id: campaignId, userId: input.userId },
      select: { id: true },
    });
    if (!campaign) return { kind: "invalid", error: "UGC deal not found." };
  }

  const key = {
    userId_platform_platformUserId: { userId: input.userId, platform, platformUserId },
  };
  // A disconnected PUBLIC_HANDLE row for this handle is revived, not duplicated.
  const existing = await tx.connectedAccount.findUnique({
    where: key,
    select: { id: true },
  });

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
    update: { ...fields, disconnectedAt: null },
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
