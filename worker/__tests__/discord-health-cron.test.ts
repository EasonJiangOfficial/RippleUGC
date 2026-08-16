/**
 * Pins the discord-health cron the same way sibling cron tests pin theirs:
 * worker/index.ts has import-time side effects, so this reads the source.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");
const src = readFileSync(WORKER_INDEX_PATH, "utf8");

function cronBlock(): string {
  const scheduleIdx = src.indexOf('cron.schedule("15 */6 * * *"');
  expect(scheduleIdx).toBeGreaterThan(-1);
  const nextCron = src.indexOf("cron.schedule", scheduleIdx + 1);
  return src.slice(scheduleIdx, nextCron === -1 ? src.length : nextCron);
}

describe("worker — discord-health cron (15 */6 * * *)", () => {
  it("registers under the discord-health lock", () => {
    const block = cronBlock();
    expect(block).toContain('safeWithCronLock("discord-health"');
  });

  it("calls runDiscordHealthSweep, not the admin route", () => {
    const block = cronBlock();
    expect(block).toContain("runDiscordHealthSweep()");
    expect(src).toContain('from "./discord-health"');
    expect(block).not.toContain("/api/admin/discord-health");
  });

  it("is gated on housekeeping only", () => {
    const lockIdx = src.indexOf('safeWithCronLock("discord-health"');
    const scheduleIdx = src.lastIndexOf("cron.schedule(", lockIdx);
    const lineStart = src.lastIndexOf("\n", scheduleIdx) + 1;
    const line = src.slice(lineStart, src.indexOf("\n", scheduleIdx));
    expect(line).toContain('roles.has("housekeeping")');
    expect(line).not.toContain('roles.has("enrich")');
    expect(line).not.toContain('roles.has("scrape")');
  });
});
