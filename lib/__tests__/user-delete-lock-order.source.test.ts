/**
 * J8-2 — SOURCE-ORDER guard for the account-delete transaction (lib/user-delete.ts).
 *
 * The reassign↔delete deadlock fix is expressed by the ORDER of statements in the
 * delete tx: the creator-lifecycle advisory lock MUST be the FIRST statement
 * (before the in-flight guard, the existence read, and user.delete), and the whole
 * tx MUST be withOpportunityTxRetry-wrapped so a lost 40001/40P01 conflict retries
 * instead of 500ing. The repo has no live-DB harness (vitest mocks Prisma, CI has
 * no Postgres), so — like reassign-lock-order.source.test.ts and the migration
 * adversarial guards — this is a REGEX guard over the raw source, NOT an execution
 * of Postgres locks. It pins so a future edit that re-inverts any of it FAILS here.
 *
 * Real two-connection serialization / deadlock elimination under a barrier remains
 * a DEFERRED sim-vs-live CONCERN.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const SRC_PATH = path.resolve(__dirname, "..", "user-delete.ts");
const raw = readFileSync(SRC_PATH, "utf8");

// Strip comments so the explanatory prose (which names the lock / retry wrap in
// text) cannot satisfy the ordering assertions — they must hold on ACTUAL code.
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

const iRetryWrap = code.indexOf("withOpportunityTxRetry(");
const iTxOpen = code.indexOf("prisma.$transaction(");
const iLifecycleLock = code.indexOf("acquireCreatorLifecycleLock(");
const iGuard = code.indexOf("assertNoInFlightPayouts(tx");
const iExistenceRead = code.indexOf("tx.user.findUnique(");
const iUserDelete = code.indexOf("tx.user.delete(");

describe("J8-2 user-delete — lifecycle lock FIRST + retry-wrapped tx", () => {
  it("every anchored statement is present exactly once in the code (not just the comments)", () => {
    expect(iRetryWrap).toBeGreaterThan(-1);
    expect(iTxOpen).toBeGreaterThan(-1);
    expect(iLifecycleLock).toBeGreaterThan(-1);
    expect(iGuard).toBeGreaterThan(-1);
    expect(iUserDelete).toBeGreaterThan(-1);
    expect(code.indexOf("acquireCreatorLifecycleLock(", iLifecycleLock + 1)).toBe(-1);
    expect(code.indexOf("prisma.$transaction(", iTxOpen + 1)).toBe(-1);
  });

  it("withOpportunityTxRetry WRAPS prisma.$transaction (a lost 40001/40P01 retries, not 500s)", () => {
    expect(iRetryWrap).toBeLessThan(iTxOpen);
  });

  it("the creator-lifecycle advisory lock is INSIDE the tx and is its FIRST statement — before the in-flight guard, the existence read, and user.delete", () => {
    // Inside the tx (after it opens).
    expect(iTxOpen).toBeLessThan(iLifecycleLock);
    // First statement: precedes the authoritative in-flight guard…
    expect(iLifecycleLock).toBeLessThan(iGuard);
    // …the existence read…
    expect(iLifecycleLock).toBeLessThan(iExistenceRead);
    // …and the destructive user.delete.
    expect(iLifecycleLock).toBeLessThan(iUserDelete);
  });

  it("(J10-4) the lock is the FIRST non-comment statement of the tx callback EXACTLY — nothing runs between `=> {` and the lock (an inserted read before it now FAILS here)", () => {
    // Tighter than "before the other anchors": the stripped code must run
    // straight from the callback body-open `=> {` into `await
    // acquireCreatorLifecycleLock`. A statement inserted before the lock would put
    // non-whitespace between `{` and `await`, breaking this match.
    const between = code.slice(iTxOpen, iLifecycleLock);
    expect(between).toMatch(/=>\s*\{\s*await\s+$/);
  });

  it("still deletes the user LAST (guard/lock precede the cascade)", () => {
    expect(iGuard).toBeLessThan(iUserDelete);
  });
});
