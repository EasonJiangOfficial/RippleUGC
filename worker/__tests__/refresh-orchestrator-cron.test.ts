/**
 * Static-source contract for the unified refresh orchestrator cron.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");

describe("worker — refresh orchestrator cron", () => {
  const src = readFileSync(WORKER_INDEX_PATH, "utf8");

  it("registers an hourly refresh-orchestrator cron that delegates to the tick module", () => {
    const marker = "// ─── Unified refresh orchestrator (Phase 2)";
    const blockStart = src.indexOf(marker);
    expect(blockStart).toBeGreaterThan(-1);
    const block = src.slice(blockStart, blockStart + 500);
    expect(block).toContain('cron.schedule("0 * * * *"');
    expect(block).toContain("runRefreshOrchestratorTick");
  });

  it("legacy inspiration-refresh and auto-refresh-views crons delegate to the orchestrator", () => {
    expect(src).toContain('safeWithCronLock("inspiration-refresh"');
    expect(src).toContain('safeWithCronLock("auto-refresh-views"');
    const inspStart = src.indexOf('safeWithCronLock("inspiration-refresh"');
    const inspEnd = src.indexOf("});", inspStart);
    const inspBlock = src.slice(inspStart, inspEnd);
    expect(inspBlock).toContain("runRefreshOrchestratorTick");

    const autoStart = src.indexOf('safeWithCronLock("auto-refresh-views"');
    const autoEnd = src.indexOf("});", autoStart);
    const autoBlock = src.slice(autoStart, autoEnd);
    expect(autoBlock).toContain("runRefreshOrchestratorTick");
  });

  it("does not remove the popular-creator metric refresh daily cron", () => {
    expect(src).toContain('safeWithCronLock("popular-creator-metric-refresh"');
    expect(src).toContain('cron.schedule("0 6 * * *"');
  });

  it("tick module writes a refresh-orchestrator heartbeat", () => {
    const tickSrc = readFileSync(
      path.resolve(__dirname, "..", "refresh-orchestrator-tick.ts"),
      "utf8",
    );
    expect(tickSrc).toContain('withCronLock(\n    "refresh-orchestrator"');
    expect(tickSrc).toContain('withCronLock(\n    "refresh-orchestrator"');
    expect(tickSrc).toContain("decideRefreshOrchestrator");
    expect(tickSrc).toContain("getEffectiveOrchestratorHour");
  });
});
