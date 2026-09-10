/**
 * Source guard: the two Swello outbox crons must be OBSERVABLE WHEN THEY DIE.
 *
 * ═══ WHY ══════════════════════════════════════════════════════════════════
 * `swello-intent-recovery` (every two minutes, role `publish`) IS THE OUTBOX
 * FOR MONEY ALREADY DEBITED — it finishes authorized-but-unconfirmed Swello
 * intents a durable page at a time. `swello-status-sync` (every fifteen
 * minutes, role `housekeeping`) learns what the provider actually did.
 * (Their cron specs are spelled out in words here on purpose: the literal
 * spec contains the two characters that close a block comment.)
 *
 * Both were registered as a bare `void fn().catch(() => console.error(...))`:
 * no `ServiceName`, no `STALE_THRESHOLDS` entry, no heartbeat and no
 * `safeWithCronLock`. So a replica that never booted wrote nothing, logged
 * nothing and alerted nothing — and with the rollout flags OFF, every healthy
 * tick is a no-op, which is precisely the state a silent outage imitates.
 *
 * That is the ruling `lib/worker-heartbeat.ts` already records for
 * `edit-request-timeout-sweep` (and the `editor-job-digest` TOMBSTONE above
 * it): *a rejected tick is a tick that RAN and lost the lock. A role that never
 * booted rejects nothing, logs nothing and alerts nothing.*
 *
 * ═══ WHY SOURCE-LEVEL ═════════════════════════════════════════════════════
 * Same constraint as clip-retention-heartbeat.source.test.ts: worker/index.ts
 * registers crons, BullMQ workers and Redis clients at import time, so it
 * cannot be imported under vitest. The registry/threshold assertions below are
 * real value assertions; the tick shape is asserted against the source text.
 *
 * Mutation smokes:
 *   SMOKE-A: drop either `heartbeat(... "ok" ...)` call
 *            -> "stamps on EVERY tick, no-ops included" fails for that cron.
 *   SMOKE-B: rename either outer lock to the cron's own name
 *            -> "the outer lock name is not the cron name" fails. (That
 *               mutation is the one that silently kills the lane in prod: see
 *               the non-reentrancy note below.)
 *   SMOKE-C: narrow either STALE_THRESHOLDS entry to the bare cadence
 *            -> the margin test fails, naming the cadence + redeploy terms.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

import { STALE_THRESHOLDS } from "@/lib/worker-heartbeat";
import { HEARTBEAT_OWNER } from "@/lib/worker/roles";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";
import { stripComments } from "../../__tests__/design/strip-comments";

const src = readFileSync(join(process.cwd(), "worker/index.ts"), "utf8");
/**
 * Comment-free view, for the "the lock name is not the cron name" guard only.
 * worker/index.ts explains that hazard in prose right above the registration,
 * and the prose quotes the forbidden call verbatim — a comment must never trip
 * a guard that greps source (the shared helper's own rationale). Offsets are
 * preserved, so this is interchangeable with `src` for index arithmetic.
 */
const code = stripComments(src);

/** The body of one cron's `safeWithCronLock("<service>-tick", ...)` callback. */
function tickBlock(service: "swello-intent-recovery" | "swello-status-sync"): string {
  const start = src.indexOf(`safeWithCronLock("${service}-tick"`);
  expect(start, `no safeWithCronLock("${service}-tick") in worker/index.ts`).toBeGreaterThan(-1);
  const end = src.indexOf(`}, { name: "${service}" });`, start);
  expect(end, `no observed cron registration closing "${service}"`).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe.each([
  { service: "swello-intent-recovery", role: "publish", cadenceMs: 2 * 60 * 1000 },
  { service: "swello-status-sync", role: "housekeeping", cadenceMs: 15 * 60 * 1000 },
] as const)("$service — the money outbox pair is visible when it dies", ({ service, role, cadenceMs }) => {
  it("is a registered ServiceName with a staleness threshold", () => {
    expect(STALE_THRESHOLDS[service]).toBeDefined();
  });

  it("has a HEARTBEAT_OWNER, and it is the role that registers the cron", () => {
    expect(HEARTBEAT_OWNER[service]).toBe(role);
    expect(CRON_REGISTRY[service].role).toBe(role);
  });

  it("allows the cadence plus missed ticks plus a Railway redeploy, and no more", () => {
    const t = STALE_THRESHOLDS[service];
    // The cadence alone is never enough: node-cron drift, cross-replica lock
    // contention and a redeploy all land inside one threshold window. This is
    // the tight-margin false-CRITICAL that health-sweep finding 4 fixed.
    expect(t).toBeGreaterThanOrEqual(cadenceMs * 3);
    // ...and a money-bearing lane must not be allowed to go an hour unnoticed.
    expect(t).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  it("is at or above the cron-observation maxGapMs — an escalation ladder, not a contradiction", () => {
    // cron-observations flags a LATE tick; the heartbeat flags a role that is
    // not there at all. If the heartbeat threshold were the tighter of the two,
    // the coarser signal would fire second on the same incident for no reason.
    expect(STALE_THRESHOLDS[service]).toBeGreaterThanOrEqual(CRON_REGISTRY[service].maxGapMs);
  });

  it("wraps the tick in safeWithCronLock (SMOKE-B)", () => {
    expect(src).toContain(`void safeWithCronLock("${service}-tick", 120_000, async () => {`);
  });

  it("the outer lock name is NOT the cron name — withCronLock is not reentrant (SMOKE-B)", () => {
    // The callee already runs its body inside `withCronLock("<service>", …)`,
    // which acquires `SET lock:cron:<service> NX`. An outer lock under the same
    // name holds that exact key, so the inner acquire returns `{ ran: false }`
    // on every tick and the lane goes permanently dark — with NO error
    // anywhere, because a skipped lock is by design not a failure.
    expect(code).not.toContain(`safeWithCronLock("${service}",`);
  });

  it("stamps a heartbeat on EVERY tick, no-ops included (SMOKE-A)", () => {
    const block = tickBlock(service);
    // The message is assigned by an unconditional ternary and then handed to a
    // single unconditional `heartbeat(..., "ok", message, ...)`, so there is no
    // path through the try arm that returns without stamping.
    expect(block).toContain("const message = !outcome.ran");
    expect(block).toContain(`heartbeat("${service}", "ok", message, Date.now() - start);`);
    // The no-work path must SAY it did no work rather than stamping silence.
    expect(block).toContain("no-op tick:");
  });

  it("writes an error heartbeat from the catch arm and rethrows to the alerting wrapper", () => {
    const block = tickBlock(service);
    const catchIdx = block.indexOf("} catch (error) {");
    expect(catchIdx).toBeGreaterThan(-1);
    const arm = block.slice(catchIdx);
    // A FRESH heartbeat that says `error` is the only thing that can see a cron
    // which ticks and fails forever — staleness never can, because a failing
    // tick keeps `lastRunAt` new (QA D7).
    expect(arm).toContain(`"${service}",`);
    expect(arm).toContain('"error",');
    // Rethrow: safeWithCronLock is what files the WORKER_UNHANDLED_ERROR alert
    // naming the cron, and swallowing here would silence it.
    expect(arm).toContain("throw error;");
  });
});
