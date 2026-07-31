/**
 * J7 — SOURCE-ORDER guard for the ultra brand-reassign transaction
 * (app/api/admin/ultra/creators/[id]/brand/route.ts).
 *
 * The lock order that keeps the reassign deadlock-free and closes the #3 residual
 * is expressed by the ORDER of the write statements in the transaction body. The
 * repo has no live-DB harness (vitest mocks Prisma, CI has no Postgres), so — like
 * the migration adversarial guards and lock-order.test.ts — this is a REGEX guard
 * over the raw route source, NOT an execution of Postgres locks. It pins, so a
 * future edit that re-inverts any of it FAILS here:
 *
 *   1. DELETE-FIRST: the departing-membership `brandMembership.deleteMany` runs
 *      BEFORE the applicant-scoped `communityOpportunityApplication.findMany` scan
 *      and BEFORE `forceDeclineMemberApplications` — so the decline reads the
 *      POST-delete snapshot (canonical membership → opportunity order, and the
 *      applicant-scoped scan catches in-window-created memberships).
 *   2. ALIGNED with lib/user-delete.ts: the membership `deleteMany` (which takes
 *      the BrandMembership locks) runs BEFORE `tx.user.update` (which takes the
 *      User(creator) lock) — the SAME {membership → User(creator)} acquisition
 *      order as user-delete's {lockMembershipRow → user.delete}, so the two admin
 *      paths cannot deadlock on the same creator.
 *   3. The post-delete scan is APPLICANT-SCOPED (`applicantId: creatorId`), not a
 *      pre-computed community set, and de-duplicated by community.
 *
 * Real two-connection serialization under a barrier remains a DEFERRED sim-vs-live
 * CONCERN.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROUTE_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "app",
  "api",
  "admin",
  "ultra",
  "creators",
  "[id]",
  "brand",
  "route.ts",
);
const raw = readFileSync(ROUTE_PATH, "utf8");

// Strip comments so the extensive explanatory prose (which NAMES deleteMany /
// user.update / forceDecline in text) cannot satisfy the ordering assertions —
// they must hold on the ACTUAL code. Drops `//` line comments and `/* */` /
// `/** */` block-comment lines (` * …`, `*/`, `/**`).
const code = raw
  .split("\n")
  .filter((line) => {
    const t = line.trim();
    return (
      !t.startsWith("//") &&
      !t.startsWith("*") &&
      !t.startsWith("/*") &&
      !t.startsWith("/**")
    );
  })
  .join("\n");

// Distinctive CODE tokens (paren distinguishes the forceDecline CALL from its
// import). Each appears exactly once in the stripped code.
const iDelete = code.indexOf("tx.brandMembership.deleteMany(");
const iScan = code.indexOf("tx.communityOpportunityApplication.findMany(");
const iForceDecline = code.indexOf("forceDeclineMemberApplications(");
// (J9-c) the brand flip is now the eligibility CAS `tx.user.updateMany(`, NOT a
// bare `tx.user.update(` — count===0 rolls back a reassign of a downgraded user.
const iUserUpdate = code.indexOf("tx.user.updateMany(");
const iUpsert = code.indexOf("tx.brandMembership.upsert(");
// (J8-1) the lifecycle lock (FIRST tx statement) and the in-tx brandId re-read
// (tx.user.findUnique) that recomputes orgChanged under the lock.
const iLifecycleLock = code.indexOf("acquireCreatorLifecycleLock(");
const iInTxReRead = code.indexOf("tx.user.findUnique(");
const iTxOpen = code.indexOf("prisma.$transaction(");
const iRetryWrap = code.indexOf("withOpportunityTxRetry(");

describe("J7 reassign route — DELETE-FIRST statement ordering", () => {
  it("every anchored statement is present exactly once in the code (not just the comments)", () => {
    expect(iDelete).toBeGreaterThan(-1);
    expect(iScan).toBeGreaterThan(-1);
    expect(iForceDecline).toBeGreaterThan(-1);
    expect(iUserUpdate).toBeGreaterThan(-1);
    expect(iUpsert).toBeGreaterThan(-1);
    // deleteMany appears once (upsert is a different call).
    expect(code.indexOf("tx.brandMembership.deleteMany(", iDelete + 1)).toBe(-1);
    expect(code.indexOf("tx.user.updateMany(", iUserUpdate + 1)).toBe(-1);
    expect(
      code.indexOf("forceDeclineMemberApplications(", iForceDecline + 1),
    ).toBe(-1);
  });

  it("(J9-c) the brand flip is an ATOMIC eligibility CAS scoped to ROSTER MEMBERSHIP + role:CREATOR — not a bare update (a concurrent de-rostering rolls the reassign back)", () => {
    // The authoritative guard is the WHERE on the write itself, so the token must
    // be updateMany AND its where-clause must carry the membership/role
    // predicate. Spec Q17 deleted the ULTRA tier this used to spell literally;
    // the predicate is now spread from the shared `MANAGED_CREATOR_WHERE`
    // constant, which is ALSO what makes it un-drifted from every other roster
    // gate — so the source token to look for is the constant, not a literal.
    expect(iUserUpdate).toBeGreaterThan(-1);
    expect(code).not.toMatch(/tx\.user\.update\(\{/);
    const casRegion = code.slice(iUserUpdate, iUpsert > -1 ? iUpsert : undefined);
    expect(casRegion).toMatch(/\.\.\.MANAGED_CREATOR_WHERE/);
    expect(casRegion).toMatch(/role:\s*"CREATOR"/);
    // …and the constant is genuinely imported, not a same-named local.
    expect(code).toMatch(
      /import\s*\{[^}]*MANAGED_CREATOR_WHERE[^}]*\}\s*from\s*"@\/lib\/va\/managed-creator"/,
    );
  });

  it("(J9-b) the reassign tx carries an explicit timeout compatible with the 60s lock hold (so it can wait the lifecycle lock out instead of dying P2028 at 5s)", () => {
    expect(code).toMatch(/timeout:\s*60_000/);
  });

  it("DELETE-FIRST: membership deleteMany precedes the applicant-scoped scan AND the force-decline (membership → opportunity order; decline reads the post-delete snapshot)", () => {
    expect(iDelete).toBeLessThan(iScan);
    expect(iDelete).toBeLessThan(iForceDecline);
    expect(iScan).toBeLessThan(iForceDecline);
  });

  it("ALIGNED with user-delete: membership deleteMany precedes tx.user.update (so User(creator) is locked AFTER the membership — no {User ↔ membership} inversion)", () => {
    expect(iDelete).toBeLessThan(iUserUpdate);
  });

  it("the new-membership upsert runs LAST (after the brand flip)", () => {
    expect(iUserUpdate).toBeLessThan(iUpsert);
  });

  it("the post-delete scan is APPLICANT-SCOPED and de-duplicated by community (not a pre-computed community set)", () => {
    // The findMany that feeds the decline keys on the applicant and dedups by
    // community — the crux of catching in-window-created memberships.
    const scanRegion = code.slice(iScan, iForceDecline);
    expect(scanRegion).toMatch(/applicantId:\s*creatorId/);
    expect(scanRegion).toMatch(/status:\s*\{\s*in:\s*\["PENDING",\s*"ACCEPTED"\]/);
    expect(scanRegion).toMatch(/distinct:\s*\[\s*"communityId"\s*\]/);
  });

  it("the transaction is withOpportunityTxRetry-wrapped (a transient 40001/40P01 vs a concurrent accept RETRIES, not 500s)", () => {
    expect(code).toMatch(/withOpportunityTxRetry\(/);
  });

  it("no lockCommunityRow/lockMembershipRow Phase-1 pre-lock survives (the J6 pre-lock-snapshot scan was removed)", () => {
    expect(code).not.toContain("lockCommunityRow(");
    expect(code).not.toContain("lockMembershipRow(");
  });
});

describe("J8-1 reassign route — lifecycle lock is FIRST + orgChanged re-read is IN-tx", () => {
  it("acquires the creator-lifecycle advisory lock exactly once, and it is inside the retry-wrapped transaction", () => {
    expect(iLifecycleLock).toBeGreaterThan(-1);
    expect(code.indexOf("acquireCreatorLifecycleLock(", iLifecycleLock + 1)).toBe(-1);
    // withOpportunityTxRetry wraps prisma.$transaction, and the lock lives inside
    // the tx (after it opens) — so it is a TRANSACTION-scoped advisory lock.
    expect(iRetryWrap).toBeGreaterThan(-1);
    expect(iRetryWrap).toBeLessThan(iTxOpen);
    expect(iTxOpen).toBeLessThan(iLifecycleLock);
  });

  it("the lifecycle lock is the FIRST tx statement — before the in-tx re-read AND every write", () => {
    expect(iLifecycleLock).toBeLessThan(iInTxReRead);
    expect(iLifecycleLock).toBeLessThan(iDelete);
    expect(iLifecycleLock).toBeLessThan(iUserUpdate);
    expect(iLifecycleLock).toBeLessThan(iUpsert);
  });

  it("(J10-4) the lock is the FIRST non-comment statement of the tx callback EXACTLY — nothing runs between `=> {` and the lock (an inserted read before it now FAILS here)", () => {
    // Tighter than "before the in-tx re-read + writes": the stripped code must run
    // straight from the callback body-open `=> {` into `await
    // acquireCreatorLifecycleLock`. A statement inserted before the lock would put
    // non-whitespace between `{` and `await`, breaking this match.
    const between = code.slice(iTxOpen, iLifecycleLock);
    expect(between).toMatch(/=>\s*\{\s*await\s+$/);
  });

  it("orgChanged is computed from an IN-tx re-read (tx.user.findUnique) that runs AFTER the lock and BEFORE the writes — not from the pre-tx snapshot", () => {
    // The in-tx re-read exists, sits under the lock, and precedes the mutations.
    expect(iInTxReRead).toBeGreaterThan(-1);
    expect(iInTxReRead).toBeLessThan(iDelete);
    expect(iInTxReRead).toBeLessThan(iUserUpdate);
    // orgChanged must be derived from the in-tx re-read (currentBrandId), not from
    // the stale pre-tx `creator.brandId` snapshot. Pin that the comparison uses
    // currentBrandId and that no `creator.brandId !== brandId` pre-tx form remains.
    expect(code).toMatch(/orgChanged\s*=\s*currentBrandId\s*!==\s*brandId/);
    expect(code).not.toMatch(/creator\.brandId\s*!==\s*brandId/);
  });
});
