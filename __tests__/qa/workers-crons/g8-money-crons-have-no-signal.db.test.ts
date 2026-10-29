/**
 * workers-crons E2 / G8 / J5 — the crons that MOVE MONEY are the ones with no
 * signal of any kind.
 *
 * `checkHeartbeatStaleness` (lib/alerts/heartbeat-staleness.ts) can only flag a
 * service that is PRESENT in the heartbeat hash:
 *
 *     const allStale = Object.entries(all.services).filter(([, s]) => s.stale);
 *
 * A cron that has never written a heartbeat is therefore not "stale" — it is
 * ABSENT, and absence is silence. The admin worker-status panel
 * (app/api/admin/worker-status/route.ts) reads the same hash, so it shows
 * nothing for it either.
 *
 * Measured over worker/index.ts at this SHA (`await heartbeat(` inside each
 * cron's `safeWithCronLock` body):
 *
 *   credit-cycle-rollover        heartbeat 0   recordAlert 1  (failed/truncated only)
 *   boosted-campaign-charges     heartbeat 0   recordAlert 1  (never on `deferred`)
 *   edit-request-timeout-sweep   heartbeat 0   recordAlert 0  ← MONEY, zero signal
 *   editor-pool-stale-sweep      heartbeat 0   recordAlert 0
 *   editor-job-notify            heartbeat 0   recordAlert 0
 *   escrow-disburse              heartbeat 2   recordAlert 1  (the control)
 *
 * worker/index.ts records the first two as a deliberate decision. The third is
 * the one nobody decided: `sweepEditRequestTimeouts` REFUNDS CREDITS, and its
 * `summary.failed` — every refund in the tick throwing — reaches a
 * `console.log` and nothing else. A creator charged 4 credits for an edit
 * nobody claimed gets neither the refund nor a signal that the refund failed;
 * WHAT THE CREATOR IS TOLD: nothing at all, and their balance is simply short.
 *
 * Two consequences this test pins:
 *   E2/G8 — drop `housekeeping` from every service and the money crons vanish
 *           with no stale heartbeat and no alert, because they never wrote one.
 *   J5    — the admin panel lists only services that have EVER written, so a
 *           role that never booted is absent, not "never run".
 *
 * Lane DB + lane Redis. Expected: RED.
 */
import { afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkHeartbeatStaleness } from "@/lib/alerts/heartbeat-staleness";
import { readAllHeartbeats } from "@/lib/worker-heartbeat";
import { prisma } from "@/lib/prisma";

const SRC = readFileSync(path.resolve(process.cwd(), "worker/index.ts"), "utf8");

/** The `safeWithCronLock("<name>", …)` body, up to its closing `  });`. */
function cronBody(name: string): string {
  const i = SRC.indexOf(`safeWithCronLock("${name}"`);
  if (i < 0) throw new Error(`cron ${name} not found in worker/index.ts`);
  const j = SRC.indexOf("\n  });", i);
  return SRC.slice(i, j < 0 ? undefined : j);
}

// SPEC CHANGE (owner 2026-10-21: "disable the credits system except for
// editing"): boosted-campaign-charges is unregistered, so it left the list.
// SPEC CHANGE (owner 2026-10-23: "Don't offer any credits."):
// credit-cycle-rollover is unregistered and retired from the heartbeat
// registry, so it left the list too.
const MONEY_CRONS = [
  "edit-request-timeout-sweep",
];

afterAll(async () => {
  await prisma.$disconnect();
});

describe("E2/G8 the money crons write no heartbeat, so their silence is invisible", () => {
  it("escrow-disburse is the control: it writes a heartbeat AND alerts", () => {
    const body = cronBody("escrow-disburse");
    expect(body).toMatch(/await heartbeat\(/);
    expect(body).toMatch(/recordAlert\(/);
  });

  for (const name of MONEY_CRONS) {
    it(`${name} writes a heartbeat, so a tick that never ran can be detected`, () => {
      expect(cronBody(name)).toMatch(/await heartbeat\(/);
    });
  }

  it("edit-request-timeout-sweep refunds credits and has NO alert on summary.failed", () => {
    const body = cronBody("edit-request-timeout-sweep");
    // The invariant: a sweep whose job is to give money back must raise
    // something an operator sees when it gives none back.
    expect({ mentionsFailed: /summary\.failed/.test(body), alerts: /recordAlert\(/.test(body) }).toEqual({
      mentionsFailed: true,
      alerts: true,
    });
  });

  it("a cron that never wrote a heartbeat is ABSENT, not stale — nothing can page on it", async () => {
    const all = await readAllHeartbeats();
    const report = await checkHeartbeatStaleness();
    const known = Object.keys(all.services);
    const flagged = new Set(report.staleServices ?? []);
    const invisible = MONEY_CRONS.filter((n) => !known.includes(n) && !flagged.has(n));
    // The invariant: a money cron must be observable whether or not it ran.
    expect(invisible).toEqual([]);
  }, 30_000);
});
