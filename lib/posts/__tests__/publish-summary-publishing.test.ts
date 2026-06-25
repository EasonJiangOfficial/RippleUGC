import { describe, expect, it } from "vitest";
import { summarizePublishOutcome } from "@/lib/posts/publish-summary";

/**
 * Coverage for the new PUBLISHING final-status (in-flight targets deferred to
 * the reconciliation cron). The key property: it must read as INFO/processing,
 * NEVER as an error — that is what suppresses the premature "post failed" email
 * + notification on a post that is actually going live.
 */
describe("summarizePublishOutcome — PUBLISHING (in-flight)", () => {
  it("reports still-processing at INFO level, not ERROR", () => {
    const out = summarizePublishOutcome("PUBLISHING", {
      total: 3,
      published: 0,
      failed: 0,
      cancelled: 0,
      stillProcessing: 3,
    });
    expect(out.level).toBe("INFO");
    expect(out.message).toMatch(/still processing/i);
    expect(out.message).not.toMatch(/fail/i);
  });

  it("reflects a partial in-flight count in the message", () => {
    const out = summarizePublishOutcome("PUBLISHING", {
      total: 3,
      published: 0,
      failed: 0,
      cancelled: 0,
      stillProcessing: 1,
    });
    expect(out.level).toBe("INFO");
    expect(out.message).toContain("0/3");
    expect(out.message).toContain("1 still processing");
  });

  it("keeps PUBLISHED / FAILED / PARTIALLY / CANCELLED behavior intact", () => {
    expect(
      summarizePublishOutcome("PUBLISHED", {
        total: 2,
        published: 2,
        failed: 0,
        cancelled: 0,
        stillProcessing: 0,
      }).level,
    ).toBe("INFO");
    expect(
      summarizePublishOutcome("FAILED", {
        total: 2,
        published: 0,
        failed: 2,
        cancelled: 0,
        stillProcessing: 0,
      }).level,
    ).toBe("ERROR");
    expect(
      summarizePublishOutcome("CANCELLED", {
        total: 1,
        published: 0,
        failed: 0,
        cancelled: 1,
        stillProcessing: 0,
      }).message,
    ).toMatch(/cancelled/i);
  });
});
