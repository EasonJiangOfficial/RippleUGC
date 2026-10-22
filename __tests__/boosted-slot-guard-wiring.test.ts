import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every server door that puts a boosted post at a time must run the Swello
 * window + spacing guard (lib/swello/boosted-slot-guard.ts). Incident
 * 2026-10-04: one door without it booked 06:16 ET, 2 h from a sibling, and
 * Swello never took the post. Behaviour is pinned in the guard's own tests;
 * this pins that each door still calls it.
 */
const src = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

describe("boosted slot guard wiring", () => {
  // SPEC CHANGE 2026-10-21: boosted posting ended, so POST /api/posts and the
  // Drive ingest can no longer create a boosted post and dropped the guard.
  // These two cases are inverted so the Swello slot rules cannot creep back
  // onto the normal create paths.
  it("POST /api/posts no longer runs the boosted slot guard — it cannot create a boosted post", () => {
    const s = src("app/api/posts/route.ts");
    expect(s).not.toMatch(/assertBoostedSlotInTx\(/);
  });

  it("PATCH /api/posts/[id] checks before writing and re-checks under the lock on reschedule and retarget", () => {
    const s = src("app/api/posts/[id]/route.ts");
    expect(s).toContain("const problem = await checkBoostedSlot(boostedSlot);");
    expect(s).toMatch(/\} else if \(boostedSlot\) \{\s+cas = await prisma\.\$transaction\(async \(tx\) => \{\s+await assertBoostedSlotInTx\(tx, boostedSlot\);/);
    expect(s).toMatch(/const retarget = await prisma\.\$transaction\(async \(tx\) => \{\s+if \(boostedSlot\) await assertBoostedSlotInTx\(tx, boostedSlot\);/);
    expect(s).toContain("if (err instanceof BoostedSlotRefusal) return NextResponse.json(err.body(), { status: err.status });");
  });

  it("PATCH judges the FINAL rail: the slot check runs after the campaign re-stamp and before the first write", () => {
    const s = src("app/api/posts/[id]/route.ts");
    const stamp = s.indexOf("effectivePremiumRail = stamped;");
    const check = s.indexOf("const boostedSlot =");
    const firstWrite = s.indexOf("if (postToAccountIds === undefined) {\n    // Regular (non-managed, non-retarget) parent write");
    expect(stamp).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(stamp);
    expect(firstWrite).toBeGreaterThan(check);
  });

  it("every PATCH transaction that writes a time or targets re-checks under the lock", () => {
    const s = src("app/api/posts/[id]/route.ts");
    // revision, settings, plain reschedule, retarget; the cancel branch never runs with a slot.
    expect(s.match(/if \(boostedSlot\) await assertBoostedSlotInTx\(tx, boostedSlot\);/g)).toHaveLength(3);
    expect(s).toMatch(/\} else if \(boostedSlot\) \{\s+cas = await prisma\.\$transaction/);
    // release-from-hold moves a past-due slot to now + 5 min
    expect(s).toMatch(/const release = await prisma\.\$transaction\(async \(tx\) => \{\s+if \(releaseSlotLimits && newScheduledAt\) \{\s+await assertBoostedSlotInTx\(tx, /);
  });

  it("the Swello remote reschedule is guarded inside its locked transaction", () => {
    expect(src("lib/swello/remote-edit.ts")).toMatch(/await assertRescheduleEntitlement\(tx, scope\.userId, patch\);\s+if \(slotLimits && patch\.scheduled_for\) await assertBoostedSlotInTx\(tx, /);
  });

  it("the batch planner refuses boosted rows outside the posting window", () => {
    expect(src("app/api/posts/batch-plan/route.ts")).toMatch(/findBoostedSlotProblem\(\{[\s\S]{0,200}siblings: \[\]/);
  });

  it("the Swello dispatcher re-checks right before the SCHEDULE call and never sends on a refusal", () => {
    const s = src("lib/swello/dispatcher.ts");
    const check = s.indexOf("const refusal = await boostedSlotRefusalNow(");
    expect(check).toBeGreaterThan(s.indexOf("if (!claimed) return"));
    expect(check).toBeLessThan(s.indexOf("await client.schedule("));
  });

  it("neither Drive ingest path moves a boosted slot any more — Drive posts are normal-rail only", () => {
    const s = src("worker/index.ts");
    expect(s).not.toMatch(/await moveBoostedSlotInTx\(tx, /);
  });
});
