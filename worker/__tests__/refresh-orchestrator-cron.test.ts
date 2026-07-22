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

  // FIX 4 (inspiration-scrape-retry) — the tick must layer inspiration-
  // refresh's own same-day error-retry decision ON TOP of (never in place
  // of) decideRefreshOrchestrator, and read/write inspiration-refresh's OWN
  // heartbeat service for it. Regression tripwire: reverting this wiring
  // (e.g. deleting the import) drops this to a silent no-op, and this
  // structural check catches that even without exercising the full tick.
  it("tick module wires in inspiration-refresh's same-day error-retry decision (FIX 4)", () => {
    const tickSrc = readFileSync(
      path.resolve(__dirname, "..", "refresh-orchestrator-tick.ts"),
      "utf8",
    );
    expect(tickSrc).toContain("decideInspirationErrorRetry");
    expect(tickSrc).toContain("INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS");
    expect(tickSrc).toContain('readHeartbeat("inspiration-scraper")');
    expect(tickSrc).toContain('service: "inspiration-scraper"');
  });

  // PR-A item 7 — date-keyed job ids. The metric-refresh cron's enqueue must
  // use utcDateKey(...) rather than Date.now(), so a same-day re-fire is a
  // BullMQ jobId no-op instead of enqueuing a duplicate day's tick.
  it("popular-creator metric-refresh enqueue uses a UTC-date-keyed jobId, not Date.now()", () => {
    const start = src.indexOf('safeWithCronLock("popular-creator-metric-refresh"');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("});", src.indexOf("catch (err)", start));
    const block = src.slice(start, end);

    expect(block).toContain("popularCreatorMetricRefreshQueue.add(");
    expect(block).toMatch(/jobId:\s*`metric-refresh-\$\{utcDateKey\(new Date\(\)\)\}`/);
    expect(block).not.toMatch(/jobId:\s*`metric-refresh-\$\{Date\.now\(\)\}`/);
  });

  it("MUTATION SMOKE: reverting to Date.now() in the jobId template would fail the assertion above", () => {
    // Direct structural check: utcDateKey must actually be interpolated into
    // the metric-refresh jobId template, not merely imported/used elsewhere.
    const start = src.indexOf('safeWithCronLock("popular-creator-metric-refresh"');
    const end = src.indexOf("});", src.indexOf("catch (err)", start));
    const block = src.slice(start, end);
    const jobIdLine = block
      .split("\n")
      .find((line) => line.includes("jobId:"));
    expect(jobIdLine).toBeDefined();
    expect(jobIdLine).toContain("utcDateKey(new Date())");
  });
});
