/**
 * J9-d / J10-1 — SOURCE-ORDER guard for the ultra-application DECISION transaction
 * (app/api/admin/ultra/applications/[id]/route.ts).
 *
 * The APPROVE path upserts a platform `BrandMembership` and stamps `User.brandId`,
 * so it is a per-creator lifecycle writer and MUST take the creator-lifecycle
 * advisory lock — the SAME per-creator key the ultra brand-reassign and the
 * account-delete take — or its membership/brandId write can interleave with a
 * concurrent reassign/delete of the same creator and leave a stale cross-org
 * membership (the J8-1 class).
 *
 * (J10-1) The lock is now taken ONLY on the APPROVE branch. reject and waitlist
 * write NO membership/brandId — the application-row compare-and-set (the
 * `ultraApplication.updateMany` claim) already serializes competing decisions — so
 * they must NOT block on the lifecycle lock (a >5s hold would otherwise surface as
 * an uncaught P2028 500 on those branches too). So the lock is NOT the first
 * statement of the tx callback (the idempotency CLAIM is); it is the FIRST
 * statement of the APPROVE branch, AFTER the claim and BEFORE the membership upsert
 * + brandId stamp it guards.
 *
 * (J10-1d) The brandId stamp is an in-tx compare-and-set (`tx.user.updateMany`
 * WHERE brandId:null), NOT gated on the pre-tx `application.user.brandId` snapshot
 * read outside the lock, so a concurrently-set brandId is never overwritten.
 *
 * The repo has no live-DB harness (vitest mocks Prisma, CI has no Postgres), so —
 * like the other lock-order source guards — this is a REGEX guard over the raw
 * source, NOT an execution of Postgres locks. It pins so a future edit that drops
 * or re-orders the lock FAILS here. Real two-connection serialization remains a
 * DEFERRED sim-vs-live CONCERN.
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
// The FIRST occurrence is the in-tx approve branch (`if (parsed.data.action ===
// "approve")`); the post-commit Stripe-cancel guard is later in the file.
const iApproveBranch = code.indexOf('parsed.data.action === "approve"');
const iMembershipUpsert = code.indexOf("tx.brandMembership.upsert(");
// The brandId stamp — the ONLY `tx.user.updateMany` in the route (the plan flip is
// `tx.user.update`; the post-tx billing cleanup is `prisma.user.updateMany`).
const iBrandIdStamp = code.indexOf("tx.user.updateMany(");

describe("J9-d/J10-1 applications approve — lifecycle lock scoped to the approve branch", () => {
  it("takes the creator-lifecycle advisory lock exactly once, inside the tx", () => {
    expect(iLifecycleLock).toBeGreaterThan(-1);
    expect(code.indexOf("acquireCreatorLifecycleLock(", iLifecycleLock + 1)).toBe(-1);
    expect(iTxOpen).toBeGreaterThan(-1);
    expect(iTxOpen).toBeLessThan(iLifecycleLock);
  });

  it("(J10-1) the lock is AFTER the idempotency claim (reject/waitlist take no lock) and BEFORE the platform membership upsert", () => {
    expect(iClaim).toBeGreaterThan(-1);
    expect(iMembershipUpsert).toBeGreaterThan(-1);
    // The CAS claim runs first — UNLOCKED — for every branch; the lifecycle lock is
    // taken only inside the approve branch, so it now FOLLOWS the claim…
    expect(iClaim).toBeLessThan(iLifecycleLock);
    // …and still precedes the membership/brandId writes it guards.
    expect(iLifecycleLock).toBeLessThan(iMembershipUpsert);
  });

  it('(J10-1) the lock is the FIRST statement of the approve branch — nothing runs between `=== "approve") {` and the lock', () => {
    expect(iApproveBranch).toBeGreaterThan(-1);
    expect(iApproveBranch).toBeLessThan(iLifecycleLock);
    // The stripped code must run straight from the approve-branch body-open into
    // `await acquireCreatorLifecycleLock` — an inserted membership/brandId write
    // before the lock would put non-whitespace between `{` and `await`.
    const between = code.slice(iApproveBranch, iLifecycleLock);
    expect(between).toMatch(/"approve"\)\s*\{\s*await\s+$/);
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
});
