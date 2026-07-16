/**
 * J9-d — SOURCE-ORDER guard for the ultra-application APPROVE transaction
 * (app/api/admin/ultra/applications/[id]/route.ts).
 *
 * The approve path upserts a platform `BrandMembership` and stamps `User.brandId`
 * (route.ts §approve). Like the ultra brand-reassign and the account-delete, it is
 * a per-creator lifecycle writer, so it MUST take the creator-lifecycle advisory
 * lock as the FIRST statement of its transaction — the SAME per-creator key — or
 * its membership/brandId write can interleave with a concurrent reassign/delete of
 * the same creator and leave a stale cross-org membership (the J8-1 class).
 *
 * The repo has no live-DB harness (vitest mocks Prisma, CI has no Postgres), so —
 * like user-delete-lock-order.source.test.ts and reassign-lock-order.source.test.ts
 * — this is a REGEX guard over the raw source, NOT an execution of Postgres locks.
 * It pins so a future edit that drops or re-orders the lock FAILS here. Real
 * two-connection serialization remains a DEFERRED sim-vs-live CONCERN.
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
const iMembershipUpsert = code.indexOf("tx.brandMembership.upsert(");

describe("J9-d applications approve — lifecycle lock FIRST", () => {
  it("takes the creator-lifecycle advisory lock exactly once, inside the tx", () => {
    expect(iLifecycleLock).toBeGreaterThan(-1);
    expect(code.indexOf("acquireCreatorLifecycleLock(", iLifecycleLock + 1)).toBe(-1);
    expect(iTxOpen).toBeGreaterThan(-1);
    expect(iTxOpen).toBeLessThan(iLifecycleLock);
  });

  it("the lifecycle lock is the FIRST tx statement — before the idempotency claim AND the platform membership upsert", () => {
    expect(iClaim).toBeGreaterThan(-1);
    expect(iMembershipUpsert).toBeGreaterThan(-1);
    expect(iLifecycleLock).toBeLessThan(iClaim);
    expect(iLifecycleLock).toBeLessThan(iMembershipUpsert);
  });
});
