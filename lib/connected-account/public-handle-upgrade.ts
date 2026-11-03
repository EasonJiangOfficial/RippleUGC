/**
 * Retire a TRACKING-ONLY account when the student logs in to the same account
 * (D10, owner 2026-11-03).
 *
 * A coach can add a student's account by username (`provider: "PUBLIC_HANDLE"`,
 * no token — lib/connected-account/public-handle.ts). When the student later
 * connects that account by login (Instagram / TikTok / YouTube direct, or any
 * Post for Me path), the login row takes over:
 *   1. If the login row has no UGC deal, it takes the handle row's deal.
 *   2. The handle row is soft-disconnected: `disconnectedAt = now`,
 *      `campaignId = null`. Its PlatformPost history stays on it.
 *
 * "Same account" = same userId + platform + case-insensitive username. Only
 * LIVE `PUBLIC_HANDLE` rows match, so another user's rows, other usernames and
 * legacy PARTNER rows are never touched. A second call finds nothing: no-op.
 *
 * ⚠️ A YouTube "username" is usually the channel TITLE, which is not an
 * identity (lib/inspiration/creator-identity.ts measured one title on five
 * distinct channels). For YouTube only the handle form, "@name", is matched.
 * Under-matching leaves a duplicate card; over-matching would retire tracking
 * of a different channel.
 *
 * Best effort by contract: neither export throws, so a failure here can never
 * fail the login connect. The student keeps a duplicate card, nothing worse.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizeHandle } from "@/lib/connected-account/handle-format";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import { refuseAdminControlledCampaignWrite } from "@/lib/connected-account/campaign-bind-guard";
import {
  isSameHandle,
  lockPublicHandle,
  sameHandleWhere,
} from "@/lib/connected-account/public-handle";

export interface RetirePublicHandleInput {
  userId: string;
  platform: string;
  /** The username the login connect stored (or proved). */
  username: string | null | undefined;
  /** The live API-rail row the connect just created or revived. */
  loginAccountId: string;
  now?: Date;
}

export interface RetirePublicHandleResult {
  retiredAccountIds: string[];
  /** The UGC deal moved onto the login row, when it had none. */
  movedCampaignId: string | null;
  failed: boolean;
}

const NONE: RetirePublicHandleResult = {
  retiredAccountIds: [],
  movedCampaignId: null,
  failed: false,
};
const FAILED: RetirePublicHandleResult = { ...NONE, failed: true };

type Db = Prisma.TransactionClient | typeof prisma;
type GuardDb = Parameters<typeof refuseAdminControlledCampaignWrite>[2];

/** The handle a login connect proves, or null when its username is not one. */
export function loginHandle(
  platform: string,
  username: string | null | undefined,
): string | null {
  const raw = (username ?? "").trim();
  if (platform === "YOUTUBE" && !raw.startsWith("@")) return null;
  const normalized = normalizeHandle(platform, raw);
  return normalized.ok ? normalized.handle : null;
}

async function liveHandleRows(db: Db, userId: string, platform: string, handle: string) {
  const rows = await db.connectedAccount.findMany({
    where: {
      userId,
      platform: platform as never,
      provider: PUBLIC_HANDLE_PROVIDER,
      disconnectedAt: null,
      ...sameHandleWhere(handle),
    },
    select: { id: true, campaignId: true, username: true },
  });
  // ILIKE treats `_` as a wildcard: keep exact matches only.
  return rows
    .filter((row) => isSameHandle(row.username, handle))
    .map(({ id, campaignId }) => ({ id, campaignId }));
}

function warn(input: RetirePublicHandleInput, err: unknown): void {
  console.warn("[public-handle-upgrade] retire failed; login connect kept", {
    userId: input.userId,
    platform: input.platform,
    loginAccountId: input.loginAccountId,
    error: err instanceof Error ? err.message : String(err),
  });
}

/**
 * Run inside the caller's transaction (the YouTube direct connect, under its
 * advisory lock). Everything after the SAVEPOINT (the handle lock, the read,
 * the writes) rolls back alone on failure, so the caller's transaction still
 * commits.
 *
 * The handle lock is the one a coach add takes (public-handle.ts), and it is
 * taken BEFORE the read: a coach add of this handle that is still in flight
 * either commits first (this read then sees its row and retires it) or waits
 * and then sees the login row (409 already connected). Read without the lock,
 * both rows could stay live.
 */
export async function retireMatchingPublicHandle(
  tx: Prisma.TransactionClient,
  input: RetirePublicHandleInput,
): Promise<RetirePublicHandleResult> {
  const handle = loginHandle(input.platform, input.username);
  if (!handle) return NONE;

  try {
    await tx.$executeRaw`SAVEPOINT retire_public_handle`;
    await lockPublicHandle(tx, input.platform, handle);
    const rows = await liveHandleRows(tx, input.userId, input.platform, handle);
    if (rows.length === 0) {
      await tx.$executeRaw`RELEASE SAVEPOINT retire_public_handle`;
      return NONE;
    }

    // Both ends of the move share one deal: the handle row leaves it, the
    // login row may join it. One guard call per row asks for both.
    const allowed: typeof rows = [];
    for (const row of rows) {
      const refusal = await refuseAdminControlledCampaignWrite(
        [row.campaignId],
        row.id,
        tx as unknown as GuardDb,
      );
      if (!refusal) allowed.push(row);
    }

    let movedCampaignId: string | null = null;
    const candidate = allowed.find((row) => row.campaignId)?.campaignId ?? null;
    if (candidate) {
      // Only when the login row has no deal: a deal picked during THIS
      // connect, or one it already had, always wins.
      const { count } = await tx.connectedAccount.updateMany({
        where: { id: input.loginAccountId, userId: input.userId, campaignId: null },
        data: { campaignId: candidate },
      });
      if (count === 1) movedCampaignId = candidate;
    }

    const ids = allowed.map((row) => row.id);
    if (ids.length > 0) {
      await tx.connectedAccount.updateMany({
        where: {
          id: { in: ids },
          userId: input.userId,
          provider: PUBLIC_HANDLE_PROVIDER,
          disconnectedAt: null,
        },
        data: { disconnectedAt: input.now ?? new Date(), campaignId: null },
      });
    }

    await tx.$executeRaw`RELEASE SAVEPOINT retire_public_handle`;
    return { retiredAccountIds: ids, movedCampaignId, failed: false };
  } catch (err) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT retire_public_handle`.catch(() => {});
    warn(input, err);
    return FAILED;
  }
}

/**
 * For a connect that wrote its row outside a transaction (Instagram / TikTok
 * direct, Post for Me reconcile). Always one short transaction: the read must
 * run under the handle lock (see {@link retireMatchingPublicHandle}), and an
 * unlocked "nothing matches" pre-read is exactly the race it closes.
 */
export async function retireMatchingPublicHandleAfterConnect(
  input: RetirePublicHandleInput,
): Promise<RetirePublicHandleResult> {
  if (!loginHandle(input.platform, input.username)) return NONE;
  try {
    return await prisma.$transaction((tx) => retireMatchingPublicHandle(tx, input));
  } catch (err) {
    warn(input, err);
    return FAILED;
  }
}
