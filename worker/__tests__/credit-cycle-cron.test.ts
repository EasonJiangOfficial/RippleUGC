/**
 * The Hyper Credits cycle cron, and the Drive watch-folder charge — both live
 * in `worker/index.ts`.
 *
 * `worker/index.ts` registers BullMQ Workers and cron jobs at import time, so it
 * cannot be imported into a test (the same reason `drive-import-tx-cleanup.test.ts`
 * and `drive-slot-fill.test.ts` mirror their blocks). This file therefore does
 * BOTH things, because either alone is weak:
 *
 *   • a SOURCE SCAN of the real file on disk — the only thing that can prove the
 *     cron is actually registered, under the right role, with the right lock.
 *     A mirror test cannot: it would keep passing after someone deleted the
 *     registration, which is precisely how `grantCycleCredits` came to have zero
 *     call sites in the first place;
 *   • a BEHAVIOURAL MIRROR of the Drive poller's credit-refusal branch, which a
 *     regex cannot judge.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const WORKER_INDEX = path.resolve(__dirname, "..", "index.ts");
const SRC = fs.readFileSync(WORKER_INDEX, "utf8");

/**
 * The registration block: EXACTLY one cron registration, from the start of the
 * line that opens it to the start of the next `cron.schedule(` in the file.
 *
 * ⚠️ REPLACED (not deleted) 2026-08-09, and the old version was WEAKER THAN IT
 * LOOKED. It started at the `cron.schedule(` token — which cuts off the
 * `if (roles.has("housekeeping")) ` prefix sitting on the same line — and ran a
 * FIXED 2500 characters, which spilled into whatever cron happened to be
 * registered next. So the "is gated on the `housekeeping` role" assertion below
 * was passing on the FOLLOWING cron's role gate, not on this one's: delete this
 * cron's gate and the test stayed green. Adding a new cron between them is what
 * exposed it.
 *
 * Both ends are fixed. The start is the LINE start, so the inline role guard is
 * inside the block; the end is the next registration, so a block can never
 * borrow its neighbour's properties again.
 */
function cronBlock(lockName: string): string {
  const at = SRC.indexOf(`safeWithCronLock("${lockName}"`);
  if (at === -1) return "";
  const schedule = SRC.lastIndexOf("cron.schedule(", at);
  const start = schedule === -1 ? at : SRC.lastIndexOf("\n", schedule) + 1;
  const next = SRC.indexOf("cron.schedule(", at);
  return SRC.slice(start, next === -1 ? at + 2500 : next);
}

describe("THE CREDIT CYCLE CRON IS REGISTERED — the engine has a caller", () => {
  const block = cronBlock("credit-cycle-rollover");

  it("exists at all", () => {
    // ⚠️ THE SENTINEL. `lib/credits/cycle.ts` shipped as a complete, fully
    // tested engine with ZERO call sites — the charge path was wired and the
    // grant path was not, so every metered creator would have sat at 0 credits
    // and been refused on their first schedule. Delete the registration and
    // every unit test in lib/credits still passes; this is what fails.
    expect(block, "no `credit-cycle-rollover` cron in worker/index.ts").not.toBe("");
    expect(SRC).toContain("runCreditCycle");
    expect(SRC).toContain('from "@/lib/credits/cycle-driver"');
  });

  it("runs DAILY at 03:00 UTC", () => {
    // Daily, not monthly: each user's cycleKey comes from THEIR billing period,
    // so a non-anniversary day is a duplicate ack and a missed tick self-heals
    // on the next one. A `0 3 1 * *` monthly cron cannot do either, and would
    // also mis-bucket every creator whose anchor is not the 1st.
    expect(block).toMatch(/cron\.schedule\(\s*"0 3 \* \* \*"/);
  });

  it("is gated on the `housekeeping` role", () => {
    // Without the gate every Railway replica runs it concurrently.
    expect(block).toMatch(/roles\.has\("housekeeping"\)/);
  });

  it("holds a cron lock, so two replicas cannot roll the same user over twice", () => {
    // Belt to the CreditCycleEvent braces: idempotency is structural, but the
    // lock keeps two replicas from racing on the same rows in the first place.
    expect(block).toMatch(/safeWithCronLock\(\s*"credit-cycle-rollover",\s*30 \* 60 \* 1000/);
  });

  it("alerts when users were missed, since the driver swallows each failure", () => {
    // `runCreditCycle` isolates per-user failures on purpose. That protects the
    // rest of the run and makes this alert the ONLY signal it happened.
    expect(block).toMatch(/s\.failed > 0/);
    expect(block).toMatch(/recordAlert/);
    expect(block).toMatch(/severity: "ERROR"/);
  });

  it("logs a digest line even on a clean run (proof-of-run)", () => {
    expect(block).toMatch(/credit-cycle-rollover: \$\{s\.scanned\} scanned/);
  });
});

describe("THE BOOSTED-CAMPAIGN CHARGE CRON IS REGISTERED — the CHARGE has a caller", () => {
  const block = cronBlock("boosted-campaign-charges");

  it("exists at all", () => {
    // ⚠️ THE SENTINEL, POINTING THE OTHER WAY FROM THE ONE ABOVE. The grant
    // engine shipped with zero callers and every metered creator sat at 0
    // credits. A CHARGE driver with zero callers is the mirror failure: every
    // boosted campaign runs at $25/month of partner cost, forever, unbilled —
    // which is precisely the leak `Campaign.fulfilment` was added to close.
    // Delete the registration and every unit test in lib/plan still passes;
    // this is what fails.
    expect(block, "no `boosted-campaign-charges` cron in worker/index.ts").not.toBe("");
    expect(SRC).toContain("runBoostedCampaignCharges");
    expect(SRC).toContain('from "@/lib/plan/boosted-campaign-billing"');
  });

  it("runs DAILY, and AFTER the 03:00 grant", () => {
    // Daily for the same reason the grant is: the key is the creator's BILLING
    // PERIOD, so a non-anniversary day re-derives an already-charged key and
    // writes nothing, and a missed tick self-heals instead of skipping a month
    // — which for a CHARGE would be a month of partner cost nobody paid for.
    //
    // The 03:20 slot is belt only. The braces are the GRANT-FIRST INVARIANT in
    // the driver (a creator whose period grant has not landed is DEFERRED), so
    // the ORDER of the two crons is deliberately not load-bearing.
    expect(block).toMatch(/cron\.schedule\(\s*"20 3 \* \* \*"/);
  });

  it("is gated on the `housekeeping` role", () => {
    // Without the gate every Railway replica bills the same campaigns
    // concurrently. The ledger's unique idempotencyKey means they cannot
    // double-charge, but they would fight for the same rows every night.
    expect(block).toMatch(/roles\.has\("housekeeping"\)/);
  });

  it("holds a cron lock", () => {
    expect(block).toMatch(/safeWithCronLock\(\s*"boosted-campaign-charges",\s*30 \* 60 \* 1000/);
  });

  it("⛔ ALERTS on a suspension — a creator's boost stopping is not a silent event", () => {
    // Every suspension is $25/month of partner cost switched off AND a creator
    // told their campaign left the partner rail. A `failed` creator may be
    // running a boosted campaign UNBILLED until the next tick. Both must reach
    // an operator, and the driver deliberately swallows per-creator errors, so
    // this alert is the only signal.
    expect(block).toMatch(/s\.suspended > 0/);
    expect(block).toMatch(/s\.failed > 0/);
    expect(block).toMatch(/recordAlert/);
    expect(block).toMatch(/severity: "ERROR"/);
  });

  it("⛔ a suspend-notification FAILURE also reaches the alert path, not console-only", () => {
    // `suspendBoost` (lib/plan/boosted-campaign-billing.ts) writes the
    // un-boost FIRST and notifies second; until this fix a notification that
    // threw was console.error-only — invisible to ops, and a creator whose
    // boost stopped had no way to ever learn why. `notifyFailed` is the
    // counter that carries the failure out of the per-creator try/catch
    // (which deliberately swallows it to protect the rest of the sweep) into
    // this cron's own end-of-run alert.
    expect(block).toMatch(/s\.notifyFailed > 0/);
    expect(block).toMatch(/notifyFailed/);
  });

  it("⚠️ ALERT-LIFECYCLE VERDICT (Codex review of c3835129): notifyFailed does NOT share the auto-resolve defect", () => {
    // Reviewed alongside SHEET_WRITEBACK_PUBLISHED_UNTRACKED's fix (which
    // auto-resolved a durable incident from a transient per-tick set — see
    // lib/sheets/__tests__/handoff-writeback.test.ts). `notifyFailed` is
    // ALSO a per-run counter, so it was checked for the same class of bug.
    // Verdict: it is FINE, for a different reason — this cron block never
    // calls `resolveAlert` for its code at all (WORKER_UNHANDLED_ERROR is a
    // fire-and-a-human-clears-it code shared across ~30 unrelated worker
    // crons in this file, none of which auto-resolve it either). A clean
    // run with notifyFailed back at 0 therefore does NOT clear a PRIOR run's
    // alert — the human who has to act on it still sees it. That is exactly
    // the "raise it as non-auto-resolving, a human clears it explicitly"
    // option, already the safe shape. This pins that shape so a future edit
    // adding a same-code `resolveAlert` here would need to re-litigate this,
    // not slip in silently.
    expect(block).not.toMatch(/resolveAlert/);
  });

  it("⛔ an UNDEPLOYED migration is logged, NOT alerted", () => {
    // `Campaign.fulfilment` / `Campaign.boostedAt` are written-and-unapplied
    // migrations. Alerting on that would page every night until the deploy, and
    // an alert nobody can act on is an alert everybody learns to ignore.
    expect(block).toMatch(/!s\.available/);
  });

  it("logs a digest line even on a clean run (proof-of-run)", () => {
    expect(block).toMatch(/boosted-campaign-charges: \$\{s\.scanned\} creators scanned/);
  });
});

describe("DRIVE WATCH-FOLDER POSTS ARE NO LONGER FREE", () => {
  /** The `createScheduledPostRow` intent literal in the Drive poller. */
  const intent = (() => {
    const at = SRC.indexOf('origin: "DRIVE_WATCH_WORKER"');
    const open = SRC.lastIndexOf("{", at);
    let depth = 0;
    for (let i = open; i < SRC.length; i += 1) {
      if (SRC[i] === "{") depth += 1;
      else if (SRC[i] === "}") {
        depth -= 1;
        if (depth === 0) return SRC.slice(open, i + 1);
      }
    }
    return "";
  })();

  it("passes `tx` on the intent — the debit joins the insert's transaction", () => {
    // This is the two-line fix that removed the last charge waiver. Without
    // `tx` the hook fails closed and the whole path throws; WITH it the charge
    // and the row commit or roll back together.
    expect(intent).not.toBe("");
    expect(intent).toMatch(/\btx,/);
  });

  it("passes the EFFECTIVE plan, resolved worker-safely", () => {
    // `lib/plan.ts` pulls next-auth and cannot load here; the drift-guarded
    // mirror can. Reading it on `tx` puts the plan in the same snapshot as the
    // row being charged for.
    expect(intent).toMatch(/plan:\s*await loadEffectivePlan\(folder\.userId,\s*tx\)/);
    expect(SRC).toContain('from "@/lib/credits/effective-plan"');
  });

  it("handles a credit refusal BEFORE the lost-commit-ack witness read", () => {
    // Ordering matters. A `ScheduleCreditsRefusedError` is thrown INSIDE the
    // transaction callback, so the callback never returned and the commit was
    // never attempted — the rollback is proven, and the commit-witness read
    // below it is both unnecessary and misleading. It must also not be
    // classified as an unknown transaction failure.
    const refusalAt = SRC.indexOf("isScheduleCreditsRefusedError(err)");
    const witnessAt = SRC.indexOf("const committed = await prisma.scheduledPost");
    expect(refusalAt).toBeGreaterThan(-1);
    expect(witnessAt).toBeGreaterThan(-1);
    expect(refusalAt).toBeLessThan(witnessAt);
  });

  it("reports a refusal as WARN, not as a transaction failure", () => {
    const at = SRC.indexOf("isScheduleCreditsRefusedError(err)");
    const branch = SRC.slice(at, at + 2600);
    expect(branch).toMatch(/severity: "WARN"/);
    expect(branch).toMatch(/outcome: "credits-refused"/);
  });
});

/**
 * Behavioural mirror of the Drive poller's refusal branch. Mirrors drift, which
 * is why the source scan above pins the real file's shape and this pins only
 * the behaviour a regex cannot judge: what gets cleaned up, and that the loop
 * survives.
 */
const h = vi.hoisted(() => ({
  videoDelete: vi.fn(),
  deleteStorageObject: vi.fn(),
  recordAlert: vi.fn(),
  findFirstPost: vi.fn(),
}));

class FakeRefusal extends Error {
  readonly name = "ScheduleCreditsRefusedError";
  reason = "INSUFFICIENT_CREDITS";
  requiredCredits = 1;
  balanceCredits = 0;
  shortfallCredits = 1;
}
const isRefusal = (e: unknown): e is FakeRefusal =>
  e instanceof Error && e.name === "ScheduleCreditsRefusedError";

/** The real branch's shape: refusal → clean up, WARN, return null (skip file). */
async function importOneFile(run: () => Promise<{ id: string }>) {
  try {
    return await run();
  } catch (err) {
    if (isRefusal(err)) {
      await h.deleteStorageObject();
      await h.videoDelete();
      await h.recordAlert({ severity: "WARN", outcome: "credits-refused" });
      return null;
    }
    // Everything else takes the commit-witness path.
    const committed = await h.findFirstPost();
    if (committed) return committed;
    await h.deleteStorageObject();
    await h.videoDelete();
    await h.recordAlert({ severity: "ERROR", outcome: "rollback-confirmed-cleaned" });
    return null;
  }
}

describe("a credit refusal degrades sanely instead of stalling delivery", () => {
  beforeEach(() => vi.clearAllMocks());

  it("clears the video + dedupe marker so the file re-imports after a top-up", async () => {
    // The dedupe marker is `(userId, driveFileId)` on the Video row. Leaving it
    // in place would block every future poll and silently lose the delivery
    // forever; deleting it means the file lands the moment credits exist.
    const post = await importOneFile(async () => {
      throw new FakeRefusal("insufficient credits");
    });

    expect(post).toBe(null);
    expect(h.videoDelete).toHaveBeenCalledTimes(1);
    expect(h.deleteStorageObject).toHaveBeenCalledTimes(1);
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", outcome: "credits-refused" }),
    );
  });

  it("does NOT run the commit-witness read — the rollback is already proven", async () => {
    await importOneFile(async () => {
      throw new FakeRefusal("insufficient credits");
    });
    expect(h.findFirstPost).not.toHaveBeenCalled();
  });

  it("one skint creator does not stop the other files in the poll", async () => {
    const results = [];
    for (const outcome of ["ok1", "refuse", "ok2"]) {
      results.push(
        await importOneFile(async () => {
          if (outcome === "refuse") throw new FakeRefusal("insufficient credits");
          return { id: outcome };
        }),
      );
    }
    expect(results).toEqual([{ id: "ok1" }, null, { id: "ok2" }]);
  });

  it("a NON-credit failure still takes the commit-witness path", () => {
    // Guards the guard: if `isRefusal` matched everything, the F17 lost-commit
    // protection would be silently bypassed for real transaction failures.
    h.findFirstPost.mockResolvedValueOnce({ id: "committed" });
    return importOneFile(async () => {
      throw new Error("P2028 transaction timeout");
    }).then((post) => {
      expect(post).toEqual({ id: "committed" });
      expect(h.findFirstPost).toHaveBeenCalledTimes(1);
      expect(h.videoDelete).not.toHaveBeenCalled();
    });
  });
});
