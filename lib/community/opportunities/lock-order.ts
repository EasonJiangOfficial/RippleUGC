/**
 * lib/community/opportunities/lock-order.ts — THE ONE LOCK ORDER for every
 * Community Opportunities write path (plan §2.8, CR-15 / D-C7#1).
 *
 * Every write path (leader post/approve/reject/close/reopen/delete/accept/
 * decline, member referral-create, member apply) runs inside a single
 * `prisma.$transaction` and acquires row locks in EXACTLY this order — skipping
 * only a step that does not apply — so the lock graph is deadlock-free by
 * construction:
 *
 *   1. Community `User`  — FOR SHARE  + re-read `opportunitiesEnabled` (all paths)
 *   2. Member `BrandMembership` — FOR UPDATE + re-read (member write paths ONLY)
 *   3. Opportunity — FOR UPDATE + re-read status/deadline/slots/closeReason
 *      (paths acting on an EXISTING opportunity ONLY)
 *   4. Application mutation — insert/update the row / opportunity status flip
 *      (performed by the CALLER, after this helper returns)
 *
 * Leader paths run 1 → 3 → 4 (a leader is not a member; no step 2). Referral
 * CREATE has no opportunity row yet, so step 2 (its membership lock) is its
 * serialization point (1 → 2 → 4).
 *
 * WHY the shared lock on the community User (step 1): a concurrent
 * settings-disable `User.update` takes the EXCLUSIVE row lock, so it serializes
 * against every in-flight write — the invariant "no write commits while
 * observing opportunitiesEnabled=false" (plan F5). Concurrent members hold only
 * the SHARE lock, so they never contend with each other.
 *
 * WHY the FOR UPDATE on the membership (step 2): roster removal
 * (lib/remove-creator.ts) deletes the same BrandMembership row inside its own
 * transaction, so a member write blocks until removal commits and then sees 0
 * rows → denied (plan F1). This is the AUTHORITATIVE membership check on member
 * WRITE paths (the guard's findUnique is only a fast pre-reject).
 *
 * Raw SQL is PARAMETERIZED via Prisma tagged templates (never string-
 * interpolated), mirroring lib/editor/locked-post.ts:77 and
 * app/api/posts/_group-lock.ts. This helper NEVER opens the transaction, maps to
 * HTTP, mutates, or dispatches notifications — it returns the locked snapshots
 * (or null when a row is absent) and lets the route decide, exactly like
 * lockEditPostRow. MONEY-FREE.
 */
import { Prisma } from "@prisma/client";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";

/** The transaction-client surface these helpers require (a `$transaction` tx). */
export type OpportunityTx = Prisma.TransactionClient;

/** Lock-held snapshot of the community `User` row (step 1). */
export interface LockedCommunity {
  role: string;
  orgType: string;
  opportunitiesEnabled: boolean;
}

/** Lock-held snapshot of an opportunity row (step 3). */
export interface LockedOpportunity {
  id: string;
  status: string;
  deadline: Date | null;
  slots: number | null;
  closeReason: string | null;
  postedByUserId: string | null;
}

/**
 * STEP 1 — take the community `User` row's SHARED lock and re-read the fields the
 * write paths gate on. Returns `null` when the id is not a User row at all. The
 * caller treats `null` / `role !== "BRAND"` / `orgType !== "COMMUNITY"` /
 * `!opportunitiesEnabled` as an abort (guard status 404).
 */
export async function lockCommunityRow(
  tx: OpportunityTx,
  communityId: string,
): Promise<LockedCommunity | null> {
  const rows = await tx.$queryRaw<LockedCommunity[]>`
    SELECT "role", "orgType", "opportunitiesEnabled"
    FROM "User"
    WHERE "id" = ${communityId}
    FOR SHARE`;
  return rows[0] ?? null;
}

/**
 * STEP 2 — take the member `BrandMembership` row's EXCLUSIVE lock and confirm the
 * membership still exists. Returns `null` when the caller was removed from the
 * roster (0 rows) — the caller maps that to 403/409. Member write paths ONLY.
 */
export async function lockMembershipRow(
  tx: OpportunityTx,
  communityId: string,
  memberId: string,
): Promise<{ creatorId: string } | null> {
  const rows = await tx.$queryRaw<Array<{ creatorId: string }>>`
    SELECT "creatorId"
    FROM "BrandMembership"
    WHERE "brandId" = ${communityId} AND "creatorId" = ${memberId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * STEP 3 — take the opportunity row's EXCLUSIVE lock (scoped to its community, so
 * a cross-tenant id misses → `null` → 404) and re-read the state the transition
 * gates on. Paths acting on an EXISTING opportunity ONLY.
 */
export async function lockOpportunityRow(
  tx: OpportunityTx,
  opportunityId: string,
  communityId: string,
): Promise<LockedOpportunity | null> {
  const rows = await tx.$queryRaw<LockedOpportunity[]>`
    SELECT "id", "status", "deadline", "slots", "closeReason", "postedByUserId"
    FROM "CommunityOpportunity"
    WHERE "id" = ${opportunityId} AND "communityId" = ${communityId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * The accepted-application count derived UNDER the opportunity row lock (step 3),
 * used to evaluate slots/auto-close. `slots` is a target, never a decrement
 * counter — the truth is always this count (plan §8).
 *
 * SLOT TRUTH (codex #2 / J2-2): a slot is consumed ONLY by an ACCEPTED
 * application whose applicant is STILL a live member of this community. An
 * ACCEPTED row can outlive its member two ways — account deletion SET-NULLs
 * `applicantId` (a "tombstone"), and roster removal deletes the BrandMembership
 * while (pre-J2-1) the ACCEPTED row lingered — and either would otherwise pin a
 * slot forever. So we INNER JOIN `BrandMembership(brandId = application
 * communityId, creatorId = applicantId)`: a null applicantId can never match, and
 * a removed member has no row, so both are excluded and the slot is freed for a
 * real member. Runs under the opportunity FOR UPDATE lock like the old count.
 * The literal 'ACCEPTED' is a constant; `opportunityId` is parameterized.
 */
export async function countAcceptedApplications(
  tx: OpportunityTx,
  opportunityId: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ count: bigint }>>`
    SELECT COUNT(*) AS count
    FROM "CommunityOpportunityApplication" AS a
    JOIN "BrandMembership" AS m
      ON m."brandId" = a."communityId" AND m."creatorId" = a."applicantId"
    WHERE a."opportunityId" = ${opportunityId}
      AND a."status" = 'ACCEPTED'`;
  return Number(rows[0]?.count ?? 0);
}

/** The locked snapshots returned by {@link acquireOpportunityWriteLocks}. */
export interface AcquiredOpportunityLocks {
  /** Step 1 result. `null` → the id is not a User row (abort → 404). */
  community: LockedCommunity | null;
  /**
   * Step 2 result. `undefined` when no `memberId` was requested (leader path);
   * `null` when the caller is no longer a roster member (abort → 403/409).
   */
  membership: { creatorId: string } | null | undefined;
  /**
   * Step 3 result. `undefined` when no `opportunityId` was requested (create
   * path); `null` when the opportunity is absent / cross-tenant (abort → 404).
   */
  opportunity: LockedOpportunity | null | undefined;
}

/**
 * Acquire the write locks for a Community Opportunities mutation in THE ONE LOCK
 * ORDER. Encodes the sequence in one place so no route can lock out of order.
 *
 * - Always runs step 1 (community FOR SHARE). If it returns `null`, SHORT-
 *   CIRCUITS (does not lock a membership/opportunity under a non-community id).
 * - Runs step 2 (membership FOR UPDATE) iff `memberId` is provided; short-
 *   circuits on a removed member.
 * - Runs step 3 (opportunity FOR UPDATE) iff `opportunityId` is provided.
 *
 * Returns the locked snapshots; the CALLER validates them (flag/orgType/role,
 * membership, opportunity state), performs step 4 (the mutation), and — for the
 * community/opportunity NOT-FOUND cases — maps to the HTTP status. This helper
 * never touches NextResponse.
 */
export async function acquireOpportunityWriteLocks(
  tx: OpportunityTx,
  params: { communityId: string; memberId?: string; opportunityId?: string },
): Promise<AcquiredOpportunityLocks> {
  const { communityId, memberId, opportunityId } = params;

  // STEP 1 — community User FOR SHARE (+ flag re-read). Always.
  const community = await lockCommunityRow(tx, communityId);
  if (!community) {
    return { community: null, membership: undefined, opportunity: undefined };
  }

  // STEP 2 — member BrandMembership FOR UPDATE. Member write paths only.
  let membership: { creatorId: string } | null | undefined;
  if (memberId !== undefined) {
    membership = await lockMembershipRow(tx, communityId, memberId);
    if (!membership) {
      return { community, membership: null, opportunity: undefined };
    }
  }

  // STEP 3 — opportunity FOR UPDATE (+ state re-read). Existing-opportunity paths.
  let opportunity: LockedOpportunity | null | undefined;
  if (opportunityId !== undefined) {
    opportunity = await lockOpportunityRow(tx, opportunityId, communityId);
  }

  return { community, membership, opportunity };
}

/**
 * Run `fn` (which opens the `prisma.$transaction`) with a bounded retry on a
 * Postgres write-conflict / deadlock (P2034 / 40001 / 40P01), reusing the
 * repo-wide {@link isRetryableTxConflict} classifier. Anything else — including a
 * P2002 unique violation (→ 409 already_applied) — propagates immediately.
 *
 * `maxAttempts` counts total tries (default 3): a transient conflict is retried
 * up to `maxAttempts - 1` times, then the last error is re-thrown so the write
 * fails loudly rather than silently stranding.
 */
export async function withOpportunityTxRetry<T>(
  fn: () => Promise<T>,
  opts: { maxAttempts?: number } = {},
): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 3;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (isRetryableTxConflict(err) && attempt < maxAttempts) {
        continue;
      }
      throw err;
    }
  }
  // Unreachable when maxAttempts >= 1 (the loop either returns or throws), but
  // keeps the type checker honest and re-throws the final conflict.
  throw lastError;
}
