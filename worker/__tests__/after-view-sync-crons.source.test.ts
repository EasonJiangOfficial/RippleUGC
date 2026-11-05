/**
 * Source guard: the two sync-dependent crons (creator-trend-alerts and
 * creator-performance-emails) run in the gated 08–14 UTC window after the
 * nightly view sync, and a COMPLETED run writes an ok heartbeat even with
 * per-org/per-creator errors (only a thrown run writes error and is retried
 * by the next gated tick). Source-level because worker/index.ts registers
 * crons, BullMQ workers and Redis clients at import time.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

import { STALE_THRESHOLDS } from "@/lib/worker-heartbeat";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";

const src = readFileSync(join(process.cwd(), "worker/index.ts"), "utf8");
const HOUR = 60 * 60 * 1000;

function block(name: string): string {
  const end = src.indexOf(`}, { name: "${name}" });`);
  expect(end).toBeGreaterThan(-1);
  const start = src.lastIndexOf("cron.schedule(", end);
  return src.slice(start, end);
}

describe.each([
  ["creator-trend-alerts", "15 8-14 * * *"],
  ["creator-performance-emails", "30 8-14 * * *"],
] as const)("%s", (name, schedule) => {
  it("schedules the gated window in index.ts and the registry", () => {
    expect(block(name).startsWith(`cron.schedule("${schedule}"`)).toBe(true);
    expect(CRON_REGISTRY[name].schedule).toBe(schedule);
  });

  it("asks the shared view-sync gate with its own service name before running", () => {
    const b = block(name);
    const gate = b.indexOf(`shouldRunAfterViewSync("${name}", now)`);
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(b.indexOf("Running creator"));
  });

  it("writes ok for a completed run (errors in the message), error only when thrown", () => {
    const b = block(name);
    const [done, thrown] = b.split("} catch (err) {");
    expect(done).toMatch(new RegExp(`heartbeat\\(\\s*"${name}",\\s*"ok",`));
    expect(done).not.toContain('"error"');
    expect(thrown).toMatch(new RegExp(`heartbeat\\(\\s*"${name}",\\s*"error",`));
  });

  it("tolerates the worst run-to-run gap (08:xx one day, 14:xx the next = 30h)", () => {
    expect(STALE_THRESHOLDS[name]).toBe(31 * HOUR);
  });
});
