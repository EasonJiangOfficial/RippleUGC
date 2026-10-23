/**
 * SOURCE guard over the shipped worker/index.ts — the clip-retention sweep is
 * DESTRUCTIVE (it deletes S3 objects), so it must be single-flight fleet-wide.
 * Same reasoning as destructive-sweep-and-retry-log.source.test.ts: worker
 * /index.ts registers BullMQ workers at module top level and cannot be
 * imported, so the shipped file is pinned by regex instead of mirrored.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const raw = readFileSync(path.resolve(__dirname, "..", "index.ts"), "utf8");
const code = raw
  .split("\n")
  .filter((line) => {
    const t = line.trim();
    return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
  })
  .join("\n");

describe("clip-retention sweep is registered behind a cron lock", () => {
  it("is called exactly once, from inside safeWithCronLock", () => {
    const calls = code.match(/runClipRetentionSweep\(\)/g) ?? [];
    expect(calls).toHaveLength(1);

    const idx = code.indexOf("runClipRetentionSweep()");
    const before = code.slice(0, idx);
    const openIdx = before.lastIndexOf("safeWithCronLock(");
    expect(openIdx).toBeGreaterThan(-1);
    const arg = /safeWithCronLock\(\s*"([^"]+)"\s*,/.exec(code.slice(openIdx));
    expect(arg?.[1]).toBe("clip-retention-sweep");
  });

  it("the raw-clip half runs in the SAME tick under the SAME lock", () => {
    const calls = code.match(/runEditAssetRetentionSweep\(\)/g) ?? [];
    expect(calls).toHaveLength(1);

    const idx = code.indexOf("runEditAssetRetentionSweep()");
    const openIdx = code.slice(0, idx).lastIndexOf("safeWithCronLock(");
    expect(openIdx).toBeGreaterThan(-1);
    const arg = /safeWithCronLock\(\s*"([^"]+)"\s*,/.exec(code.slice(openIdx));
    expect(arg?.[1]).toBe("clip-retention-sweep");
  });

  it("recovers only the entity-scoped retention alert after both halves finish with zero failures", () => {
    const clip = code.indexOf("const r = await runClipRetentionSweep()");
    const assets = code.indexOf("const a = await runEditAssetRetentionSweep()");
    const failed = code.indexOf("const failed = r.failed + a.failed", assets);
    const heartbeat = code.indexOf('await heartbeat(\n        "clip-retention-sweep"', failed);
    const catchStart = code.indexOf("} catch (err) {", heartbeat);
    const success = code.slice(heartbeat, catchStart);

    expect(clip).toBeGreaterThan(-1);
    expect(assets).toBeGreaterThan(clip);
    expect(failed).toBeGreaterThan(assets);
    expect(heartbeat).toBeGreaterThan(failed);
    expect(success).toMatch(/if \(failed === 0\)\s*\{\s*await noteAlertRecovery\(\{\s*source: ALERT_SOURCES\.WORKER_PROCESS,\s*code: ALERT_CODES\.WORKER_UNHANDLED_ERROR,\s*entityType: "ServiceHeartbeat",\s*entityId: "clip-retention-sweep",\s*\}\);\s*\}/);
  });
});
