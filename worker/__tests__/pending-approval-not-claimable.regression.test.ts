/**
 * Cross-process invariant pin (route ↔ worker).
 *
 * The reschedule PATCH (app/api/posts/[id]/route.ts) can return 409 from the
 * reHold / release paths AFTER the parent status write has already committed,
 * while publishJobId still points at a live BullMQ job. That is safe ONLY
 * because the publish worker treats a PENDING_APPROVAL parent as non-publishable:
 *
 *   1. worker/index.ts — an early `return` ("holding — not publishing") on
 *      `post.status === "PENDING_APPROVAL"`, BEFORE any publish work, and
 *   2. worker/index.ts — the atomic parent claim is
 *      `status: { in: ["SCHEDULED", "PUBLISHING"] }`, which EXCLUDES
 *      PENDING_APPROVAL, so a stray job for a held row claims 0 rows and no-ops.
 *
 * worker/index.ts CANNOT be imported into a vitest test — it constructs BullMQ
 * Workers (live Redis connections) at module load — so this pins the invariant at
 * the SOURCE level. The day someone widens the claim predicate to include
 * PENDING_APPROVAL, or drops the early hold, this reddens and flags that the
 * route's reHold/release-409 safety has been broken.
 *
 * SIMULATION CAVEAT: this asserts the worker SOURCE encodes the invariant, not
 * the worker's runtime behavior against Postgres/Redis (the worker runs in a
 * separate Railway process and cannot be exercised here).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const workerSource = readFileSync(join(__dirname, "..", "index.ts"), "utf8");

describe("worker holds PENDING_APPROVAL parents (route reHold/release-409 safety)", () => {
  it("early-returns (holds, does not publish) a PENDING_APPROVAL post", () => {
    // `if (post.status === "PENDING_APPROVAL") { ...; return; }` guard must exist,
    // with the return close behind the check (before any publish).
    const heldGuard = /post\.status === "PENDING_APPROVAL"[\s\S]{0,160}?return;/;
    expect(heldGuard.test(workerSource)).toBe(true);
  });

  it("the atomic parent claim allows ONLY SCHEDULED and PUBLISHING — never PENDING_APPROVAL", () => {
    // The parent-claim updateMany is keyed on `publishJobId: post.publishJobId`
    // with a `status: { in: [...] }` predicate. Capture and pin that exact set.
    const claim = /publishJobId:\s*post\.publishJobId[\s\S]*?status:\s*\{\s*in:\s*\[([^\]]*)\]/;
    const match = workerSource.match(claim);
    expect(match).not.toBeNull();
    const statuses = (match?.[1] ?? "")
      .split(",")
      .map((s) => s.replace(/["'\s]/g, ""))
      .filter(Boolean);
    // Exact set — adding PENDING_APPROVAL (or anything else) reddens this.
    expect(statuses).toEqual(["SCHEDULED", "PUBLISHING"]);
  });
});
