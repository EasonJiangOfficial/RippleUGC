/**
 * Keep a login account's stored @handle current with what the platform shows.
 *
 * Creators rename. Post for Me never sends a TikTok @handle
 * (lib/providers/pfm-reconcile.ts), so 142 of 214 live PFM TikTok rows stored
 * a raw `spc_…` id, and a renamed account kept its old name forever
 * ("studywithbrent" is now "buildwith_brent"). A post URL carries the current
 * handle for free; the sync hands it here.
 *
 * Rules:
 *  - The handle must be valid for the platform (the same `normalizeHandle`
 *    rule a coach add and the tracking-only retire use) and must never be a
 *    provider id (`isProviderPlaceholderUsername`).
 *  - Only a LIVE login row is written. A tracking-only row (PUBLIC_HANDLE) is
 *    keyed on its handle and is never renamed here.
 *  - The write is a compare-and-set on the username read: a concurrent writer
 *    (another sync, a reconcile) wins, and the next sync reconverges.
 *  - After a rename, a coach's tracking-only row for the NEW handle retires,
 *    exactly as on a login connect. Best effort; it never throws.
 *
 * Reconcile keeps a real handle once stored (`resolvePfmStoredUsername`), so a
 * handle written here survives it.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isProviderPlaceholderUsername } from "@/lib/platform-display";
import { normalizeHandle } from "@/lib/connected-account/handle-format";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import { retireMatchingPublicHandleAfterConnect } from "@/lib/connected-account/public-handle-upgrade";

export type ObservedHandleSource = "tiktok-permalink" | "instagram-owner";

export interface ApplyObservedHandleInput {
  accountId: string;
  userId: string;
  platform: "TIKTOK" | "INSTAGRAM";
  /** Raw handle, with or without "@". */
  observed: string | null | undefined;
  source: ObservedHandleSource;
}

export type ApplyObservedHandleResult =
  | { kind: "updated"; from: string; to: string }
  | { kind: "unchanged" }
  /** Empty, provider-id shaped, or not a valid handle for the platform. */
  | { kind: "invalid" }
  /** Row gone, disconnected, tracking-only, or changed under us. */
  | { kind: "skipped" };

const bare = (value: string) => value.trim().replace(/^@+/, "");

export async function applyObservedHandle(
  input: ApplyObservedHandleInput,
  db: Pick<PrismaClient, "connectedAccount"> = prisma,
): Promise<ApplyObservedHandleResult> {
  const raw = bare(input.observed ?? "");
  if (!raw || isProviderPlaceholderUsername(raw)) return { kind: "invalid" };
  const normalized = normalizeHandle(input.platform, raw);
  if (!normalized.ok) return { kind: "invalid" };
  const to = normalized.handle;

  const row = await db.connectedAccount.findUnique({
    where: { id: input.accountId },
    select: { userId: true, platform: true, provider: true, disconnectedAt: true, username: true },
  });
  if (
    !row ||
    row.userId !== input.userId ||
    row.platform !== input.platform ||
    row.provider === PUBLIC_HANDLE_PROVIDER ||
    row.disconnectedAt
  ) {
    return { kind: "skipped" };
  }
  if (bare(row.username).toLowerCase() === to.toLowerCase()) return { kind: "unchanged" };

  const { count } = await db.connectedAccount.updateMany({
    where: {
      id: input.accountId,
      username: row.username,
      disconnectedAt: null,
      provider: { not: PUBLIC_HANDLE_PROVIDER },
    },
    data: { username: to },
  });
  if (count !== 1) return { kind: "skipped" };

  console.log(
    `[observed-handle] account=${input.accountId} ${input.platform} ${row.username} -> ${to} (${input.source})`,
  );
  await retireMatchingPublicHandleAfterConnect({
    userId: input.userId,
    platform: input.platform,
    username: to,
    loginAccountId: input.accountId,
  });
  return { kind: "updated", from: row.username, to };
}
