/**
 * workers-crons E6 — worker/escrow-disburse.ts returns `haltedByKillSwitch`, but
 * the cron at worker/index.ts (safeWithCronLock("escrow-disburse")) reads only
 * `haltedByCoherenceCheck`: an engaged emergency stop writes heartbeat `ok`
 * "Scanned 0, processed 0", indistinguishable from a quiet night.
 * Lane DB. Expected: RED (the source assertion) + the tick behaviour recorded.
 */
import { afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { setEscrowKillSwitch } from "@/lib/escrow/kill-switch";
import { runEscrowDisburseTick } from "@/worker/escrow-disburse";

afterAll(async () => { await setEscrowKillSwitch({ engaged: false, actor: "qa:workers-crons" }); await prisma.$disconnect(); });

describe("E6 engaged kill switch -> heartbeat says ok / Scanned 0", () => {
  it("tick reports haltedByKillSwitch=true with nothing scanned", async () => {
    await setEscrowKillSwitch({ engaged: true, actor: "qa:workers-crons", reason: "E6 drill" });
    const r = await runEscrowDisburseTick();
    expect(r.haltedByKillSwitch).toBe(true);
    expect(r.scanned).toBe(0);
  }, 30_000);
  it("source: the cron's heartbeat/log never reads haltedByKillSwitch", () => {
    const src = readFileSync(path.resolve(process.cwd(), "worker/index.ts"), "utf8");
    const i = src.indexOf('safeWithCronLock("escrow-disburse"');
    const block = src.slice(i, src.indexOf("cron.schedule(", i + 1));
    expect(block).toMatch(/haltedByCoherenceCheck/);
    expect(block).toMatch(/haltedByKillSwitch/);
  });
});
