/**
 * Static-source contract for the token-expiry-alerts cron (health-sweep
 * #40). Pattern from auto-pay-cycles-cron.test.ts: worker/index.ts has
 * top-level side effects so it cannot be imported under vitest — asserted
 * against its source instead. The actual query/grouping DECISION LOGIC is
 * unit tested behaviorally in lib/posts/__tests__/token-expiry-scan.test.ts;
 * this file only proves the cron actually calls that logic instead of the
 * old inline blanket-exclusion query.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");
const src = readFileSync(WORKER_INDEX_PATH, "utf8");

function cronBlock(): string {
  const scheduleIdx = src.indexOf('cron.schedule("0 9 * * *"');
  expect(scheduleIdx).toBeGreaterThan(-1);
  const nextCron = src.indexOf("cron.schedule", scheduleIdx + 1);
  return src.slice(scheduleIdx, nextCron === -1 ? src.length : nextCron);
}

describe("worker — token-expiry-alerts cron (0 9 * * *)", () => {
  it("registers under the token-expiry-alerts lock", () => {
    const block = cronBlock();
    expect(block).toContain('safeWithCronLock("token-expiry-alerts"');
  });

  it("uses the shared buildTokenExpiryWhereClause / groupExpiringAccountsByEmail helpers", () => {
    const block = cronBlock();
    expect(block).toContain("buildTokenExpiryWhereClause(sevenDaysFromNow)");
    expect(block).toContain("groupExpiringAccountsByEmail(expiringAccounts, now)");
    expect(src).toContain('from "@/lib/posts/token-expiry-scan"');
  });

  it("no longer blanket-excludes every POST_FOR_ME account from the query", () => {
    const block = cronBlock();
    // The old bug: `provider: { not: "POST_FOR_ME" }` inline in this cron's
    // own where clause, unconditionally dropping every PFM account
    // regardless of needsReauthAt.
    expect(block).not.toContain('provider: { not: "POST_FOR_ME" }');
  });

  it("still reports errors via the same alert source on failure", () => {
    const block = cronBlock();
    expect(block).toContain("ALERT_SOURCES.CRON_TOKEN_EXPIRY_ALERTS");
  });
});
