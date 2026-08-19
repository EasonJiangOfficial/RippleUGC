/**
 * Outstand outcome plumbing — the half that tells Ripple whether a post
 * actually went out.
 *
 * Two independent paths write the SAME outcomes through the SAME applier:
 *
 *   1. The webhook (app/api/webhooks/outstand/route.ts) — fast, but optional
 *      per Outstand's docs and silently droppable.
 *   2. `reconcileOutstandPosts()` — polls `GET /v1/posts/{postId}` for targets
 *      still PUBLISHING, which is what stops a post sitting "pending" forever
 *      when the webhook never arrives. Same safety-net intent as
 *      lib/posting/publish-recovery.ts does for Post for Me.
 *
 * ── IDEMPOTENCY (webhook retries AND webhook-vs-reconciler) ──────────────
 * Every write is an ATOMIC CONDITIONAL CLAIM: `updateMany` filtered on the
 * target still being unsettled (SCHEDULED/PUBLISHING). A redelivered event,
 * or a reconciler tick that races the webhook, updates ZERO rows and returns
 * "noop". No dedupe table, no event log — the row's own status IS the ledger,
 * exactly as `recoverStuckPublishingTarget` already does. Same trick for
 * `account.token_expired`: the stamp is filtered on `needsReauthAt: null`, so
 * first detection wins and a redelivery never bumps the timestamp forward.
 *
 * ── accountId TYPE DRIFT ─────────────────────────────────────────────────
 * Outstand sends `data.accountId` as a NUMBER on `account.token_expired` and
 * as a STRING inside `data.socialAccounts[].accountId` on the post events.
 * Everything here goes through {@link normalizeAccountId}, which coerces both
 * (and rejects null/undefined/objects/NaN) to the string we store in
 * `ConnectedAccount.providerAccountId`.
 *
 * Pure lib module — prisma + sibling lib helpers only.
 */
import { prisma } from "@/lib/prisma";
import { clearNeedsReauth, stampNeedsReauthIfHardFailure } from "@/lib/posts/needs-reauth";
import { recomputeScheduledPostStatusAfterRecovery } from "@/lib/posts/recompute-status";

/**
 * `ConnectedAccount.provider` value for Outstand-backed rows. The column is a
 * plain String (see prisma/schema.prisma), so this literal is the whole
 * contract. Kept here so the webhook + reconciler can never disagree; if the
 * publishing lane exports its own, collapse to one.
 */
export const OUTSTAND_PROVIDER = "OUTSTAND";

/**
 * How long a PUBLISHING target must sit untouched before the reconciler
 * treats it as missed rather than as actively in flight. Same 3 minutes and
 * same reasoning as `STUCK_TARGET_QUIET_MS` in lib/posting/publish-recovery.ts
 * — NOT imported from there because that module pulls Post for Me's HTTP
 * client in, and nothing about Outstand should drag PFM's client into this
 * route's bundle. The applier's atomic claims protect the overlap anyway.
 */
export const OUTSTAND_QUIET_MS = 3 * 60 * 1000;

export interface OutstandSocialAccount {
  accountId?: unknown;
  network?: string | null;
  username?: string | null;
  platformPostId?: string | null;
  platformPostUrl?: string | null;
  error?: string | null;
}

export interface OutstandPostEventData {
  postId?: string | null;
  orgId?: string | null;
  socialAccounts?: OutstandSocialAccount[] | null;
}

export interface OutstandTokenExpiredData {
  orgId?: string | null;
  accountId?: unknown;
  network?: string | null;
  username?: string | null;
  error?: string | null;
}

export interface OutstandEnvelope {
  event?: string;
  timestamp?: string;
  data?: unknown;
}

/**
 * Coerce Outstand's `accountId` to the string stored in
 * `ConnectedAccount.providerAccountId`. Accepts a string OR a number (the
 * `account.token_expired` payload sends a number); rejects everything else,
 * including NaN/Infinity, so a malformed payload skips rather than matching
 * the literal row `"NaN"`.
 */
export function normalizeAccountId(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value.trim();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  return null;
}

export type OutstandApplyResult = "published" | "failed" | "pending" | "noop";

/**
 * Settle ONE target from an Outstand per-account result.
 *
 * `noop` means either "no such target" or "already settled" — both are the
 * correct response to a redelivery and both are safe to return 2xx on.
 * Returns the touched `scheduledPostId` so the caller can recompute the
 * parent post ONCE per post instead of once per account.
 */
export async function applyOutstandAccountOutcome(args: {
  postId: string;
  account: OutstandSocialAccount;
}): Promise<{ result: OutstandApplyResult; scheduledPostId?: string }> {
  const accountId = normalizeAccountId(args.account.accountId);
  if (!accountId) return { result: "noop" };

  const target = await prisma.postTarget.findFirst({
    where: {
      providerPostId: args.postId,
      connectedAccount: { providerAccountId: accountId },
    },
    select: {
      id: true,
      scheduledPostId: true,
      connectedAccountId: true,
      connectedAccount: { select: { platform: true, username: true } },
    },
  });
  if (!target) return { result: "noop" };

  const label = `${target.connectedAccount.platform} @${target.connectedAccount.username}`;
  const platformPostId = args.account.platformPostId ?? null;
  const error = args.account.error ?? null;

  if (platformPostId) {
    // Atomic claim — a second delivery (or the reconciler) finds the row
    // already PUBLISHED and writes nothing.
    const claim = await prisma.postTarget.updateMany({
      where: { id: target.id, status: { in: ["SCHEDULED", "PUBLISHING"] } },
      data: { status: "PUBLISHED", platformPostId, publishedAt: new Date() },
    });
    if (claim.count === 0) return { result: "noop" };

    await prisma.postLog
      .create({
        data: {
          scheduledPostId: target.scheduledPostId,
          level: "INFO",
          message: `Published to ${label} — post ID: ${platformPostId}${
            args.account.platformPostUrl ? ` (${args.account.platformPostUrl})` : ""
          }`,
        },
      })
      .catch(() => {});

    // A confirmed publish is live proof the credential works.
    await clearNeedsReauth(target.connectedAccountId).catch((e) =>
      console.error(
        `[outstand] failed to clear needsReauthAt for account ${target.connectedAccountId}:`,
        e instanceof Error ? e.message : e,
      ),
    );
    return { result: "published", scheduledPostId: target.scheduledPostId };
  }

  if (error) {
    const claim = await prisma.postTarget.updateMany({
      where: { id: target.id, status: { in: ["SCHEDULED", "PUBLISHING"] } },
      data: { status: "FAILED" },
    });
    if (claim.count === 0) return { result: "noop" };

    await prisma.postLog
      .create({
        data: {
          scheduledPostId: target.scheduledPostId,
          level: "ERROR",
          message: `Failed ${label}: ${error}`,
        },
      })
      .catch(() => {});

    // Hard credential failure → reconnect banner. First detection wins.
    await stampNeedsReauthIfHardFailure(target.connectedAccountId, error).catch((e) =>
      console.error(
        `[outstand] failed to stamp needsReauthAt for account ${target.connectedAccountId}:`,
        e instanceof Error ? e.message : e,
      ),
    );
    return { result: "failed", scheduledPostId: target.scheduledPostId };
  }

  // Neither an id nor an error — Outstand has no outcome for this account
  // yet. Write nothing; the next poll settles it.
  return { result: "pending" };
}

/**
 * Apply a whole `post.published` / `post.error` payload. Partial success is
 * normal, so each `socialAccounts[]` entry is settled independently and the
 * parent ScheduledPost is recomputed once at the end — the shared ladder in
 * `derivePublishStatus` turns the per-target tally into
 * PUBLISHED / PARTIALLY_PUBLISHED / FAILED, and
 * `runPublishOutcomeEffects` (itself idempotent) sends the creator's email +
 * notification. That is the SAME path the PFM publish + recovery use.
 */
export async function applyOutstandPostEvent(
  data: OutstandPostEventData,
): Promise<{ applied: number; pending: number; noop: number }> {
  const postId = typeof data.postId === "string" ? data.postId : null;
  const accounts = Array.isArray(data.socialAccounts) ? data.socialAccounts : [];
  const tally = { applied: 0, pending: 0, noop: 0 };
  if (!postId || accounts.length === 0) return tally;

  const touched = new Set<string>();
  for (const account of accounts) {
    const { result, scheduledPostId } = await applyOutstandAccountOutcome({
      postId,
      account,
    });
    if (result === "pending") tally.pending++;
    else if (result === "noop") tally.noop++;
    else {
      tally.applied++;
      if (scheduledPostId) touched.add(scheduledPostId);
    }
  }

  for (const scheduledPostId of touched) {
    await recomputeScheduledPostStatusAfterRecovery(scheduledPostId).catch((e) =>
      console.error(
        `[outstand] recompute failed for post ${scheduledPostId}:`,
        e instanceof Error ? e.message : e,
      ),
    );
  }
  return tally;
}

/**
 * `account.token_expired` → the existing needs-reauth signal, so the creator
 * gets the reconnect banner instead of silent failures. Filtered on
 * `needsReauthAt: null` so a redelivery is a zero-row update and the ORIGINAL
 * detection time survives (matches lib/posts/needs-reauth.ts's contract).
 *
 * Not routed through `stampNeedsReauthIfHardFailure`: that helper classifies
 * a free-text provider message, while this event IS the classification.
 */
export async function applyOutstandTokenExpired(
  data: OutstandTokenExpiredData,
): Promise<number> {
  const accountId = normalizeAccountId(data.accountId);
  if (!accountId) return 0;
  const stamped = await prisma.connectedAccount.updateMany({
    where: {
      providerAccountId: accountId,
      provider: OUTSTAND_PROVIDER,
      needsReauthAt: null,
      disconnectedAt: null,
    },
    data: { needsReauthAt: new Date() },
  });
  if (stamped.count > 0) {
    console.warn(
      `[outstand] account ${accountId} (${data.network ?? "?"} @${data.username ?? "?"}) flagged for reconnect: ${data.error ?? "token expired"}`,
    );
  }
  return stamped.count;
}

/**
 * `GET /v1/posts/{postId}`. Same response shape as the webhook payload, so it
 * feeds the exact same applier.
 *
 * ponytail: base URL + key come from env rather than importing the publishing
 * lane's client, so this module has no cross-lane coupling. Collapse onto that
 * client if it grows retry/auth logic worth sharing.
 */
export async function fetchOutstandPost(
  postId: string,
): Promise<OutstandPostEventData | null> {
  const key = process.env.OUTSTAND_API_KEY;
  if (!key) return null;
  const base = (process.env.OUTSTAND_API_BASE ?? "https://api.outstand.com").replace(/\/+$/, "");
  const res = await fetch(`${base}/v1/posts/${encodeURIComponent(postId)}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Outstand GET /v1/posts/${postId} → ${res.status}`);
  const body = (await res.json()) as { data?: OutstandPostEventData } & OutstandPostEventData;
  // Outstand wraps the webhook payload in `data`; the REST read may or may
  // not. Accept both rather than guessing.
  const payload = body?.data ?? body;
  return payload ? { postId, ...payload } : null;
}

/**
 * The safety net. Finds Outstand targets still PUBLISHING and quiet for
 * longer than {@link OUTSTAND_QUIET_MS}, asks Outstand what happened, and
 * settles them through {@link applyOutstandPostEvent}.
 *
 * Cannot double-apply: the applier's claims are conditional on the target
 * still being unsettled, so anything the webhook already recorded comes back
 * "noop" and nothing is rewritten — no second PostLog, no second email, no
 * bumped publishedAt.
 */
export async function reconcileOutstandPosts(
  now: number = Date.now(),
): Promise<{ scanned: number; applied: number }> {
  const stuck = await prisma.postTarget.findMany({
    where: {
      status: "PUBLISHING",
      providerPostId: { not: null },
      updatedAt: { lt: new Date(now - OUTSTAND_QUIET_MS) },
      connectedAccount: { provider: OUTSTAND_PROVIDER },
    },
    select: { providerPostId: true },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: 50,
  });

  // N targets of one post share one providerPostId — ask once per post.
  const postIds = [...new Set(stuck.map((t) => t.providerPostId!).filter(Boolean))];
  let applied = 0;
  for (const postId of postIds) {
    try {
      const payload = await fetchOutstandPost(postId);
      if (!payload) continue;
      const tally = await applyOutstandPostEvent(payload);
      applied += tally.applied;
    } catch (e) {
      // A provider outage must not mass-fail in-flight targets — leave them
      // PUBLISHING and try again next tick.
      console.error(
        `[outstand-reconcile] lookup failed for post ${postId}:`,
        e instanceof Error ? e.message : e,
      );
    }
  }
  return { scanned: postIds.length, applied };
}
