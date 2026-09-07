import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";

// Execute the actual processor entrance, stopping before its large publish engine.
// This avoids booting cron/BullMQ while proving both stale-job branches use the guard.
const source = readFileSync("worker/index.ts", "utf8");
const start = source.indexOf("    if (isPostingPaused())", source.indexOf('new Worker<PublishJobData>'));
const end = source.indexOf("    // 1. Load the scheduled post", start);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const run = new AsyncFunction("job", "scheduledPostId", "prisma", "retryPublishTarget", "isPostingPaused", "isLegacyPublishTransport", "legacyEngine", source.slice(start, end) + "await legacyEngine();");

describe("stored transport fences stale BullMQ jobs before either legacy branch", () => {
  it.each(["SWELLO", "FUTURE_TRANSPORT", undefined].flatMap(publishTransport =>
    [undefined, "target-1"].map(retryTargetId => ({ publishTransport, retryTargetId }))))("refuses $publishTransport / retry=$retryTargetId", async ({ publishTransport, retryTargetId }) => {
    const retry = vi.fn(async () => ({ ok: true }));
    const legacyEngine = vi.fn();
    const prisma = { scheduledPost: { findUnique: vi.fn(async () => ({ publishTransport })) } };
    await run({ id: "still-matching-old-job", data: { retryTargetId } }, "post-1", prisma, retry, () => false, isLegacyPublishTransport, legacyEngine);
    expect(retry).not.toHaveBeenCalled();
    expect(legacyEngine).not.toHaveBeenCalled();
  });
  it("keeps explicit null legacy jobs on their original branch", async () => {
    for (const retryTargetId of [undefined, "target-1"]) {
      const retry = vi.fn(async () => ({ ok: true }));
      const legacyEngine = vi.fn();
      await run({ data: { retryTargetId } }, "post-1", { scheduledPost: { findUnique: vi.fn(async () => ({ publishTransport: null })) } }, retry, () => false, isLegacyPublishTransport, legacyEngine);
      expect(retry).toHaveBeenCalledTimes(retryTargetId ? 1 : 0);
      expect(legacyEngine).toHaveBeenCalledTimes(retryTargetId ? 0 : 1);
    }
  });
});
