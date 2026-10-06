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
  it("POST /api/posts guards inside the create transaction and maps the refusal", () => {
    const s = src("app/api/posts/route.ts");
    expect(s).toMatch(/assertBoostedSlotInTx\(db as Prisma\.TransactionClient, \{ connectedAccountIds: accountIds, scheduledAt, limits: boostedLimits \}\)/);
    expect(s).toMatch(/err instanceof BoostedSlotRefusal[\s\S]{0,80}releaseOpKey\(\)/);
  });

  it("PATCH /api/posts/[id] checks before writing and re-checks under the lock on reschedule and retarget", () => {
    const s = src("app/api/posts/[id]/route.ts");
    expect(s).toContain("const problem = await checkBoostedSlot(boostedSlot);");
    expect(s).toMatch(/\} else if \(boostedSlot\) \{\s+cas = await prisma\.\$transaction\(async \(tx\) => \{\s+await assertBoostedSlotInTx\(tx, boostedSlot\);/);
    expect(s).toMatch(/const retarget = await prisma\.\$transaction\(async \(tx\) => \{\s+if \(boostedSlot\) await assertBoostedSlotInTx\(tx, boostedSlot\);/);
    expect(s).toContain("if (err instanceof BoostedSlotRefusal) return NextResponse.json(err.body(), { status: err.status });");
  });

  it("the Swello remote reschedule is guarded inside its locked transaction", () => {
    expect(src("lib/swello/remote-edit.ts")).toMatch(/await assertRescheduleEntitlement\(tx, scope\.userId, patch\);\s+if \(slotLimits && patch\.scheduled_for\) await assertBoostedSlotInTx\(tx, /);
  });

  it("the batch planner refuses boosted rows outside the posting window", () => {
    expect(src("app/api/posts/batch-plan/route.ts")).toMatch(/findBoostedSlotProblem\(\{[\s\S]{0,200}siblings: \[\]/);
  });

  it("both Drive ingest paths move a boosted slot instead of stranding the file", () => {
    const s = src("worker/index.ts");
    expect(s.match(/await nextBoostedSlotInTx\(tx, /g)).toHaveLength(2);
    expect(s).toContain("slot.at = scheduleTime;");
  });
});
