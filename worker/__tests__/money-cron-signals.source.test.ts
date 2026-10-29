/**
 * Source guards for four V2 QA findings about crons that spend, refund or
 * refuse MONEY while producing no signal an operator can see.
 *
 * Source-level for the reason worker/index.ts:301-308 already documents and
 * every sibling `*.source.test.ts` in this directory repeats: that file cannot
 * be imported in a test — it registers 52 crons, several BullMQ Workers and
 * Redis clients at import time. The thing under test is the REGISTRATION, which
 * is what decides the behaviour, so the registration is what is read.
 *
 *   workers-crons-07  edit-request-timeout-sweep REFUNDS CREDITS and fail-softs
 *                     every row into `summary.failed` by design — so that
 *                     counter is the only signal a refund did not happen, and
 *                     it reached a `console.log` and nothing else. A tick where
 *                     EVERY refund throws was completely silent, and the
 *                     creator is simply 4 credits short with nothing said.
 *   workers-crons-12  boosted-campaign-charges' `deferred` was printed in the
 *                     digest line and omitted from the alert predicate. One
 *                     deferral is normal; the SAME deferral every night is a
 *                     boosted campaign running UNBILLED at the owner's cost —
 *                     the state you get when the 03:00 grant cron is not
 *                     running at all.
 *   workers-crons-14  clip-retention-sweep wrote an `error` heartbeat and filed
 *                     no alert. `checkHeartbeatStaleness` filters on `stale`,
 *                     so a FRESH heartbeat that says `error` is invisible to it
 *                     AND to the admin panel: retention stops, the panel shows
 *                     a recent run, the storage bill keeps growing.
 *   workers-crons-15  the escrow payout KILL SWITCH returns scanned 0 /
 *                     processed 0, and the cron read only
 *                     `haltedByCoherenceCheck` — so an engaged emergency stop
 *                     wrote heartbeat `ok` / "Scanned 0, processed 0",
 *                     indistinguishable from a quiet night.
 *
 * escrow-disburse is the green control throughout: it has always paired its
 * heartbeat with a recordAlert.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(process.cwd(), "worker/index.ts"), "utf8");

/** The `safeWithCronLock("<name>", …)` callback body, to the next registration. */
function cronBody(name: string): string {
  const start = src.indexOf(`safeWithCronLock("${name}"`);
  expect(start, `cron ${name} not found in worker/index.ts`).toBeGreaterThan(-1);
  const next = src.indexOf("cron.schedule(", start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

describe("the money crons raise something an operator sees", () => {
  it("escrow-disburse is the control: heartbeat AND alert", () => {
    const body = cronBody("escrow-disburse");
    expect(body).toMatch(/await heartbeat\(/);
    expect(body).toMatch(/recordAlert\(/);
  });

  it("edit-request-timeout-sweep alerts when a refund fails", () => {
    const body = cronBody("edit-request-timeout-sweep");
    // The counter really is the only signal the sweep produces…
    expect(body).toMatch(/summary\.failed/);
    // …so something has to consume it.
    expect(body).toMatch(/summary\.failed > 0/);
    expect(body).toMatch(/recordAlert\(/);
  });

  // SPEC CHANGE (owner 2026-10-21: "disable the credits system except for
  // editing"): boosted-campaign-charges is unregistered, so it has no alert path.
  it("boosted-campaign-charges is no longer a money cron at all", () => {
    expect(src).not.toContain('safeWithCronLock("boosted-campaign-charges"');
  });
});

describe("a cron that reports `error` every tick must produce an alert row", () => {
  it("clip-retention-sweep alerts on both the failed-objects arm and the throw", () => {
    const body = cronBody("clip-retention-sweep");
    // Both arms write an `error` heartbeat; a fresh error heartbeat pages
    // nobody, so each needs a row of its own.
    expect(body).toMatch(/failed > 0[\s\S]{0,200}recordAlert\(/);
    const catchArm = body.slice(body.indexOf("catch (err)"));
    expect(catchArm).toMatch(/recordAlert\(/);
  });
});

describe("an engaged emergency stop is visible in the signal the operator watches", () => {
  it("escrow-disburse's heartbeat reads haltedByKillSwitch, not only the coherence halt", () => {
    const body = cronBody("escrow-disburse");
    expect(body).toMatch(/haltedByCoherenceCheck/);
    expect(body).toMatch(/haltedByKillSwitch/);
    // And the halt must reach the heartbeat STATUS, not only a console line.
    const heartbeatCall = body.slice(body.indexOf("await heartbeat("));
    expect(heartbeatCall).toMatch(/halted \? "error" : "ok"/);
  });
});

describe("one reminder sweep failing does not silence the other three", () => {
  const SWEEPS = [
    "runRoadmapReminderEmails",
    "runCreatorTodoReminders",
    "runWeeklyGoalReminders",
    "runCreatorReminderEmails",
  ] as const;

  it("all four still run in the one 14:00 tick (the precondition)", () => {
    const body = cronBody("roadmap-reminder-emails");
    for (const sweep of SWEEPS) expect(body).toContain(sweep);
  });

  it("each has its own error boundary", () => {
    const body = cronBody("roadmap-reminder-emails");
    for (const sweep of SWEEPS) {
      const after = body.slice(body.indexOf(sweep), body.indexOf(sweep) + 200);
      expect(after, `${sweep} is unisolated`).toMatch(/\.catch\s*\(/);
    }
  });
});

/**
 * workers-crons-G8 — a money cron that writes NO heartbeat cannot be missed.
 *
 * `credit-cycle-rollover` and `boosted-campaign-charges` each had a digest
 * console line and an ERROR alert, and nothing else. The alert only fires when
 * the run HAPPENED and went wrong; the log is not a signal. So "the
 * housekeeping role never booted" and "it ran and found nothing to do" were
 * indistinguishable — and the second of those is the NORMAL outcome on ~29
 * nights in 30, because the key is each creator's billing anniversary, not the
 * clock. The one state that must be loud was hidden behind the one that is
 * routine, and the failure it hides is a month of unpaid partner cost and a
 * cohort of creators who never got their allotment.
 *
 * The QA-suite version of this (which also drives the live staleness report)
 * is __tests__/qa/workers-crons/g8-money-crons-have-no-signal.db.test.ts — it
 * needs Redis and a database, and `__tests__/qa/**` is excluded from the
 * default vitest config, so it cannot be the gate. This is.
 */
describe("G8 the daily money crons write a heartbeat", () => {
  // SPEC CHANGE (owner 2026-10-21): boosted-campaign-charges is unregistered.
  // SPEC CHANGE (owner 2026-10-23, "Don't offer any credits."):
  // credit-cycle-rollover is unregistered too, so no daily money cron is left
  // here. A new one goes in this list.
  const MONEY_CRONS: readonly string[] = [];

  /** Index of the first `heartbeat(<name>)` call — the call spans lines. */
  const stampIndex = (body: string, name: string) =>
    body.search(new RegExp(`await heartbeat\\(\\s*"${name}"`));

  for (const name of MONEY_CRONS) {
    it(`${name} stamps a heartbeat, so a tick that never ran is detectable`, () => {
      const body = cronBody(name);
      expect(body).toMatch(new RegExp(`await heartbeat\\(\\s*"${name}"`));
    });

    it(`${name} stamps on the QUIET path, not only on failure`, () => {
      // The whole point: a nothing-to-do night must still leave proof of life.
      // So the stamp cannot sit inside an `if (failed)` branch.
      const body = cronBody(name);
      const at = stampIndex(body, name);
      const alertAt = body.indexOf("recordAlert(");
      expect(at).toBeGreaterThan(-1);
      expect(
        alertAt === -1 || at < alertAt,
        "stamp before the alert — a failing alert write must not also cost " +
          "the run its proof-of-life",
      ).toBe(true);
    });

    it(`${name} reports a failed/truncated run as heartbeat status "error"`, () => {
      const body = cronBody(name);
      expect(body).toMatch(/s\.failed > 0 \|\| s\.truncated \? "error" : "ok"/);
    });

    it(`${name} is registered in the heartbeat registry`, () => {
      // A name the union does not carry cannot be written, and one
      // STALE_THRESHOLDS / HEARTBEAT_OWNER omit is never checked for staleness
      // and breaks the role-coverage invariant.
      const hb = readFileSync(
        join(process.cwd(), "lib/worker-heartbeat.ts"),
        "utf8",
      );
      const roles = readFileSync(join(process.cwd(), "lib/worker/roles.ts"), "utf8");
      expect(hb).toMatch(new RegExp(`\\|\\s*"${name}"`));
      expect(hb).toMatch(new RegExp(`"${name}":\\s*\\d`));
      expect(roles).toMatch(new RegExp(`"${name}":\\s*"housekeeping"`));
    });
  }

  it("credit-cycle-rollover is retired, not left to page as a stale heartbeat", () => {
    const hb = readFileSync(join(process.cwd(), "lib/worker-heartbeat.ts"), "utf8");
    const roles = readFileSync(join(process.cwd(), "lib/worker/roles.ts"), "utf8");
    const retired = hb.slice(
      hb.indexOf("RETIRED_HEARTBEAT_SERVICES"),
      hb.indexOf("]);", hb.indexOf("RETIRED_HEARTBEAT_SERVICES")),
    );
    expect(retired).toContain('"credit-cycle-rollover"');
    expect(hb).not.toMatch(/\|\s*"credit-cycle-rollover"/);
    expect(hb).not.toMatch(/"credit-cycle-rollover":\s*\d/);
    expect(roles).not.toMatch(/"credit-cycle-rollover":/);
    expect(src).not.toContain('safeWithCronLock("credit-cycle-rollover"');
  });

});
