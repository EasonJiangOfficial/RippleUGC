/**
 * J9-d / J10-1 / J11 — SOURCE-ORDER guard for the ultra-application DECISION
 * transaction (app/api/admin/ultra/applications/[id]/route.ts).
 *
 * The APPROVE path upserts a platform `BrandMembership` and stamps `User.brandId`,
 * so it is a per-creator lifecycle writer and MUST take the creator-lifecycle
 * advisory lock — the SAME per-creator key the ultra brand-reassign and the
 * account-delete take — or its membership/brandId write can interleave with a
 * concurrent reassign/delete of the same creator and leave a stale cross-org
 * membership (the J8-1 class).
 *
 * (J10-1) The lock is taken ONLY on the APPROVE branch. reject and waitlist write
 * NO membership/brandId — the application-row compare-and-set (the
 * `ultraApplication.updateMany` claim) already serializes competing decisions — so
 * they must NOT block on the lifecycle lock (a >5s hold would otherwise surface as
 * an uncaught P2028 500 on those branches too).
 *
 * (J11) The lock is taken BEFORE the application-row CAS, not after. J10 scoped the
 * lock to approve correctly but placed it AFTER the CAS, so the approve tx grabbed
 * the application ROW lock first and then blocked on the advisory lock — while a
 * concurrent account-delete held the advisory lock and its user.delete CASCADE
 * (UltraApplication.userId ON DELETE Cascade) blocked on that same application row
 * → an ABBA Postgres deadlock (P2034). Every OTHER lifecycle writer
 * (lib/user-delete.ts, lib/remove-creator.ts, the brand-reassign) takes the
 * advisory lock as the FIRST statement, BEFORE any row lock; the approve must match
 * that {advisory(creator) → row locks} order. So the lock is the FIRST statement of
 * the tx callback's `if (action === "approve")` guard, BEFORE the CAS. A losing
 * approve now MAY acquire the lock and then find count 0 — REQUIRED for ordering.
 *
 * (J10-1d) The brandId stamp is an in-tx compare-and-set (`tx.user.updateMany`
 * WHERE brandId:null), NOT gated on the pre-tx `application.user.brandId` snapshot
 * read outside the lock, so a concurrently-set brandId is never overwritten.
 *
 * The repo has no live-DB harness (vitest mocks Prisma, CI has no Postgres), so —
 * like the other lock-order source guards — this is a REGEX guard over the raw
 * source, NOT an execution of Postgres locks. It pins so a future edit that drops
 * or re-orders the lock FAILS here. Real two-connection deadlock serialization
 * remains a DEFERRED sim-vs-live CONCERN.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROUTE_PATH = path.resolve(__dirname, "..", "route.ts");
const raw = readFileSync(ROUTE_PATH, "utf8");

// Strip comments so explanatory prose cannot satisfy the ordering assertions —
// they must hold on ACTUAL code.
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

const iTxOpen = code.indexOf("prisma.$transaction(");
const iLifecycleLock = code.indexOf("acquireCreatorLifecycleLock(");
const iClaim = code.indexOf("tx.ultraApplication.updateMany(");
// The FIRST occurrence is the in-tx approve guard that takes the lock (`if
// (parsed.data.action === "approve")`); the membership-write approve branch and
// the post-commit Stripe-cancel guard are later in the file.
const iApproveBranch = code.indexOf('parsed.data.action === "approve"');
const iMembershipUpsert = code.indexOf("tx.brandMembership.upsert(");
// The brandId stamp — the ONLY `tx.user.updateMany` in the route (the plan flip is
// `tx.user.update`; the post-tx billing cleanup is `prisma.user.updateMany`).
const iBrandIdStamp = code.indexOf("tx.user.updateMany(");

describe("J9-d/J10-1/J11 applications approve — lifecycle lock scoped to approve, taken BEFORE the CAS", () => {
  it("takes the creator-lifecycle advisory lock exactly once, inside the tx", () => {
    expect(iLifecycleLock).toBeGreaterThan(-1);
    expect(code.indexOf("acquireCreatorLifecycleLock(", iLifecycleLock + 1)).toBe(-1);
    expect(iTxOpen).toBeGreaterThan(-1);
    expect(iTxOpen).toBeLessThan(iLifecycleLock);
  });

  it("(J11) the lock is taken BEFORE the application-row CAS — {advisory(creator) → row lock} order, matching every other lifecycle writer", () => {
    expect(iClaim).toBeGreaterThan(-1);
    // THE J11 INVERSION: the advisory lock now PRECEDES the CAS (in J10 it followed
    // it, which produced the approve↔delete ABBA deadlock).
    expect(iLifecycleLock).toBeLessThan(iClaim);
  });

  it('(J11) the lock is the FIRST statement of the approve guard — nothing runs between `=== "approve") {` and the lock', () => {
    expect(iApproveBranch).toBeGreaterThan(-1);
    expect(iApproveBranch).toBeLessThan(iLifecycleLock);
    // The stripped code must run straight from the approve-guard body-open into
    // `await acquireCreatorLifecycleLock` — any statement before the lock would put
    // non-whitespace between `{` and `await`.
    const between = code.slice(iApproveBranch, iLifecycleLock);
    expect(between).toMatch(/"approve"\)\s*\{\s*await\s+$/);
  });

  it("(J11) the approve guard CLOSES before the CAS — the CAS runs UNCONDITIONALLY for reject/waitlist too (they take no lock)", () => {
    // Between the lock call and the CAS the approve guard must close (`);` then
    // `}`), so the CAS is NOT nested inside the approve branch — reject and
    // waitlist reach the same claim with NO lock acquired.
    const afterLock = code.slice(iLifecycleLock, iClaim);
    expect(afterLock).toMatch(/\)\s*;\s*\}/);
  });

  it("the CAS still precedes the platform membership upsert it guards", () => {
    expect(iMembershipUpsert).toBeGreaterThan(-1);
    expect(iClaim).toBeLessThan(iMembershipUpsert);
    // …and the lock precedes the membership/brandId writes (guards them).
    expect(iLifecycleLock).toBeLessThan(iMembershipUpsert);
  });

  it("(J10-1d) the brandId stamp is an in-tx compare-and-set (tx.user.updateMany WHERE brandId:null) — not gated on the pre-tx snapshot", () => {
    expect(iBrandIdStamp).toBeGreaterThan(-1);
    // The stamp is AFTER the lock (guarded)…
    expect(iLifecycleLock).toBeLessThan(iBrandIdStamp);
    // …and its WHERE pins brandId:null so a concurrently-set brandId matches 0 rows
    // and is never overwritten.
    const stampRegion = code.slice(iBrandIdStamp, iBrandIdStamp + 220);
    expect(stampRegion).toMatch(/brandId:\s*null/);
    // The old pre-tx-snapshot guard (`application.user.brandId === null`) is gone.
    expect(code).not.toMatch(/application\.user\.brandId\s*===\s*null/);
  });

  it("(J11) a deadlock/serialization abort is mapped to a retryable conflict (isRetryableTxConflict), not left to 500", () => {
    // The route must classify P2034 / 40P01 / 40001 aborts via the repo-wide
    // classifier and return a 409 — a deadlock victim must never surface as a 500.
    expect(code).toMatch(/isRetryableTxConflict\s*\(/);
  });
});
