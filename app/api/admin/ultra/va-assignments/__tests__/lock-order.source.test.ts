/**
 * J9-d — SOURCE-ORDER guard for the admin VA-assignment POST transaction
 * (app/api/admin/ultra/va-assignments/route.ts).
 *
 * The POST platform-org auto-attach upserts a `BrandMembership` and (when null)
 * stamps `User.brandId`, so it is a per-creator lifecycle writer and MUST take the
 * creator-lifecycle advisory lock as the FIRST statement of its transaction — the
 * SAME per-creator key the reassign and delete take — or its membership/brandId
 * write can interleave with a concurrent reassign/delete of the same creator and
 * leave a stale cross-org membership (the J8-1 class). This path takes NO
 * va-slot/pay-cycle advisory lock (acquireVaSlotLockForCreator is dispatch-only),
 * so the lifecycle lock is the ONLY advisory lock in the tx.
 *
 * REGEX guard over raw source (no live-DB harness). Real two-connection
 * serialization remains a DEFERRED sim-vs-live CONCERN.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROUTE_PATH = path.resolve(__dirname, "..", "route.ts");
const raw = readFileSync(ROUTE_PATH, "utf8");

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

// The FIRST prisma.$transaction in the file is the POST tx (GET has none; DELETE
// is later). The lifecycle lock is added to the POST tx only.
const iTxOpen = code.indexOf("prisma.$transaction(");
const iLifecycleLock = code.indexOf("acquireCreatorLifecycleLock(");
const iVaSeatRead = code.indexOf("tx.brandTeamMember.findFirst(");
const iAutoAttachUpsert = code.indexOf("tx.brandMembership.upsert(");

describe("J9-d va-assignments POST — lifecycle lock FIRST", () => {
  it("takes the creator-lifecycle advisory lock exactly once, inside the POST tx", () => {
    expect(iLifecycleLock).toBeGreaterThan(-1);
    expect(code.indexOf("acquireCreatorLifecycleLock(", iLifecycleLock + 1)).toBe(-1);
    expect(iTxOpen).toBeGreaterThan(-1);
    expect(iTxOpen).toBeLessThan(iLifecycleLock);
  });

  it("the lifecycle lock is the FIRST tx statement — before the VA/creator reads AND the platform auto-attach upsert", () => {
    expect(iVaSeatRead).toBeGreaterThan(-1);
    expect(iAutoAttachUpsert).toBeGreaterThan(-1);
    expect(iLifecycleLock).toBeLessThan(iVaSeatRead);
    expect(iLifecycleLock).toBeLessThan(iAutoAttachUpsert);
  });

  it("(J10-4) the lock is the FIRST non-comment statement of the POST tx callback EXACTLY — nothing runs between `=> {` and the lock (an inserted read before it now FAILS here)", () => {
    // Tighter than "before the VA/creator reads": the stripped code must run
    // straight from the callback body-open `=> {` into `await
    // acquireCreatorLifecycleLock`. A statement inserted before the lock would put
    // non-whitespace between `{` and `await`, breaking this match.
    const between = code.slice(iTxOpen, iLifecycleLock);
    expect(between).toMatch(/=>\s*\{\s*await\s+$/);
  });
});
