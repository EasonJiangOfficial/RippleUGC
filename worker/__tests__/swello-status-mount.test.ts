import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";
const source = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");
it("mounts one finite 15-minute housekeeping observer with graceful shutdown", () => {
  expect(CRON_REGISTRY["swello-status-sync"]).toEqual({ schedule: "*/15 * * * *", role: "housekeeping", maxGapMs: 2700000 });
  expect(source).toContain('const swelloStatusObserver = roles.has("housekeeping") ? createSwelloStatusObserver() : null;');
  expect(source).toContain('if (swelloStatusObserver) installRetryShutdown({ close: () => swelloStatusObserver.shutdown() });');
  expect(source).toMatch(/if \(roles\.has\("housekeeping"\)\) cron\.schedule\("\*\/15 \* \* \* \*", \(\) => \{\s*void swelloStatusObserver!\.run\(\)\.catch\(\(\) => \{\s*console\.error\("\[swello-status-sync\] observation tick failed"\);\s*\}\);\s*\}, \{ name: "swello-status-sync" \}\);/);
  expect(source.match(/name: "swello-status-sync"/g)).toHaveLength(1);
  expect(source.match(/swelloStatusObserver!\.run\(/g)).toHaveLength(1);
});
