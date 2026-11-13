/**
 * refreshAllCreators: every creator once, at most `lanes` at a time, one
 * failure never stops the rest, and the summary counts each outcome.
 */
import { describe, it, expect } from "vitest";
import { refreshAllCreators, refreshAllMessage } from "@/components/org/refresh-all";
import type { CoachRefreshResult } from "@/components/org/coach-api";

const ok = (synced: number): CoachRefreshResult => ({
  kind: "ok",
  body: { synced, accounts: 2, refreshedAt: "2026-11-12T00:00:00.000Z", remainingToday: 4 },
});

describe("refreshAllCreators", () => {
  it("refreshes each creator once, never more than `lanes` at a time, and reports progress", async () => {
    let running = 0;
    let peak = 0;
    const seen: string[] = [];
    const progress: number[] = [];
    const summary = await refreshAllCreators(
      ["a", "b", "c", "d", "e"],
      async (id) => {
        running++;
        peak = Math.max(peak, running);
        seen.push(id);
        await new Promise((r) => setTimeout(r, 1));
        running--;
        return ok(3);
      },
      (finished, total) => {
        expect(total).toBe(5);
        progress.push(finished);
      },
      2,
    );
    expect(seen.sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(peak).toBe(2);
    expect(progress).toEqual([1, 2, 3, 4, 5]);
    expect(summary).toEqual({ done: 5, limited: 0, failed: 0, synced: 15 });
  });

  it("a limited, a failed and a throwing creator are counted; the others still run", async () => {
    const summary = await refreshAllCreators(["ok", "lim", "err", "throw"], async (id) => {
      if (id === "lim") return { kind: "limited", error: "Try later.", retryAfterSec: 60, remainingToday: 3 };
      if (id === "err") return { kind: "error" };
      if (id === "throw") throw new Error("network");
      return ok(1);
    });
    expect(summary).toEqual({ done: 1, limited: 1, failed: 2, synced: 1 });
  });

  it("no creators: no call, an empty summary", async () => {
    const summary = await refreshAllCreators([], async () => {
      throw new Error("never called");
    });
    expect(summary).toEqual({ done: 0, limited: 0, failed: 0, synced: 0 });
  });
});

describe("refreshAllMessage", () => {
  it.each([
    [{ done: 3, limited: 0, failed: 0, synced: 9 }, "success", "Refreshed 3 creators."],
    [{ done: 1, limited: 1, failed: 0, synced: 2 }, "warning", "Refreshed 1 creator. 1 creator was refreshed recently. Try them again later."],
    [{ done: 2, limited: 0, failed: 1, synced: 2 }, "warning", "Refreshed 2 creators. 1 creator could not be refreshed."],
    [{ done: 0, limited: 0, failed: 2, synced: 0 }, "error", "2 creators could not be refreshed."],
    [{ done: 0, limited: 0, failed: 0, synced: 0 }, "success", "No creators to refresh."],
  ] as const)("%j → %s", (summary, tone, text) => {
    expect(refreshAllMessage(summary)).toEqual({ tone, text });
  });
});
