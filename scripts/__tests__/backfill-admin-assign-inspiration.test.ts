/**
 * Tests for scripts/backfill-admin-assign-inspiration.ts's failure-observable
 * fix.
 *
 * THE BUG: syncInspirationForAssignedCampaign (lib/brand-inspiration.ts)
 * catches every exception internally and resolves successfully regardless —
 * a repair script that `await`s it directly can never tell a real repair
 * from a caught-and-swallowed Prisma error. A transient failure printed an
 * unchanged link count, kept going, printed "done.", and exited 0 with links
 * still missing.
 *
 * THE FIX: callSyncDetectingFailure wraps the call with a console.error spy
 * that watches for the callee's OWN deterministic failure line
 * (SYNC_ASSIGNED_CAMPAIGN_FAILURE_MARKER) — the one signal the callee already
 * emits before swallowing — without changing the callee itself (other
 * callers, e.g. lib/inspiration/popular-creators.ts's `void` fire-and-forget
 * call, depend on it never throwing).
 *
 * The module runs `main()` at import time (this repo's existing convention
 * for these backfill scripts — see scripts/dedupe-trend-videos.ts and its
 * own test's comment), so `@/lib/prisma` and `@/lib/brand-inspiration` are
 * mocked at the TOP of this file (never a live DB / real sync) and every
 * test dynamically re-imports the module after `vi.resetModules()` so each
 * test gets a fresh `main()` run against its own mock configuration.
 *
 * Covers:
 *  - SYNC_ASSIGNED_CAMPAIGN_FAILURE_MARKER is pinned to the EXACT string
 *    lib/brand-inspiration.ts's catch block logs, so the two can't silently
 *    drift apart.
 *  - callSyncDetectingFailure returns false and still forwards the real
 *    console.error line when the callee logs its failure marker; returns
 *    true on a clean run; isn't fooled by an unrelated console.error call;
 *    always restores the original console.error, even if the callee throws.
 *  - end-to-end: main() with --apply sets process.exitCode = 1 (never a
 *    silent 0) when a campaign's repair is swallowed, and leaves it unset
 *    when every campaign repairs cleanly. Both runs still reach and print
 *    "done." — the script degrades honestly, it doesn't crash.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    publicCreator: { findMany: vi.fn(async (): Promise<any[]> => []) },
    campaign: { findMany: vi.fn(async (): Promise<any[]> => []) },
    refreshTarget: { findMany: vi.fn(async (): Promise<any[]> => []) },
    campaignRefreshLink: {
      findMany: vi.fn(async (): Promise<any[]> => []),
      count: vi.fn(async (): Promise<number> => 0),
    },
    connectedAccount: { findMany: vi.fn(async (): Promise<any[]> => []) },
    $disconnect: vi.fn(async () => undefined),
  },
  syncInspirationForAssignedCampaign: vi.fn(async () => undefined),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-inspiration", () => ({
  syncInspirationForAssignedCampaign: mocks.syncInspirationForAssignedCampaign,
}));

function resetPrismaToEmpty() {
  mocks.prisma.publicCreator.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.refreshTarget.findMany.mockResolvedValue([]);
  mocks.prisma.campaignRefreshLink.findMany.mockResolvedValue([]);
  mocks.prisma.campaignRefreshLink.count.mockResolvedValue(0);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
}

describe("SYNC_ASSIGNED_CAMPAIGN_FAILURE_MARKER pins the callee's real string", () => {
  beforeEach(() => {
    vi.resetModules();
    resetPrismaToEmpty();
    process.argv = ["node", "script"]; // dry run; no creators in scope → no-op
  });

  it("matches the exact text lib/brand-inspiration.ts's catch block logs", async () => {
    const fs = await import("node:fs/promises");
    const source = await fs.readFile(
      new URL("../../lib/brand-inspiration.ts", import.meta.url),
      "utf8",
    );
    const { SYNC_ASSIGNED_CAMPAIGN_FAILURE_MARKER } = await import(
      "@/scripts/backfill-admin-assign-inspiration"
    );
    expect(source).toContain(SYNC_ASSIGNED_CAMPAIGN_FAILURE_MARKER);
  });
});

describe("callSyncDetectingFailure", () => {
  beforeEach(() => {
    vi.resetModules();
    resetPrismaToEmpty();
    mocks.syncInspirationForAssignedCampaign.mockReset();
    process.argv = ["node", "script"]; // dry run for the module-load main()
  });

  it("returns false AND still forwards the real console.error line when the callee swallows a failure", async () => {
    mocks.syncInspirationForAssignedCampaign.mockImplementation(async () => {
      // Exactly what lib/brand-inspiration.ts's catch block does: log then
      // resolve — never throw.
      console.error(
        "[brand-inspiration] syncInspirationForAssignedCampaign failed:",
        new Error("P2028: transaction timed out"),
      );
    });
    const { callSyncDetectingFailure } = await import(
      "@/scripts/backfill-admin-assign-inspiration"
    );
    const realErrorSpy = vi.spyOn(console, "error");
    const consoleErrorBeforeCall = console.error;

    const ok = await callSyncDetectingFailure("camp-1");

    expect(ok).toBe(false);
    // The operator still sees the real error — the spy forwards, not swallows.
    expect(realErrorSpy).toHaveBeenCalledWith(
      "[brand-inspiration] syncInspirationForAssignedCampaign failed:",
      expect.any(Error),
    );
    // Unwound afterward — console.error is back to what it was before the call.
    expect(console.error).toBe(consoleErrorBeforeCall);
    realErrorSpy.mockRestore();
  });

  it("returns true on a clean run that never logs the failure marker", async () => {
    mocks.syncInspirationForAssignedCampaign.mockImplementation(async () => {
      // A normal run logs nothing to console.error at all.
    });
    const { callSyncDetectingFailure } = await import(
      "@/scripts/backfill-admin-assign-inspiration"
    );

    const ok = await callSyncDetectingFailure("camp-2");

    expect(ok).toBe(true);
  });

  it("is not fooled by an UNRELATED console.error call during the same invocation", async () => {
    mocks.syncInspirationForAssignedCampaign.mockImplementation(async () => {
      console.error("[some-other-module] unrelated warning, not this failure");
    });
    const { callSyncDetectingFailure } = await import(
      "@/scripts/backfill-admin-assign-inspiration"
    );

    const ok = await callSyncDetectingFailure("camp-3");

    expect(ok).toBe(true);
  });

  it("restores the ORIGINAL console.error even if the callee ever threw synchronously", async () => {
    const originalError = console.error;
    mocks.syncInspirationForAssignedCampaign.mockImplementation(async () => {
      throw new Error(
        "unexpected — the real callee never throws, but the wrapper must not leak a patched console.error if it somehow did",
      );
    });
    const { callSyncDetectingFailure } = await import(
      "@/scripts/backfill-admin-assign-inspiration"
    );

    await expect(callSyncDetectingFailure("camp-4")).rejects.toThrow();
    expect(console.error).toBe(originalError);
  });
});

describe("main() --apply: the exit code reflects whether every repair actually succeeded", () => {
  const CAMPAIGN = {
    id: "camp-1",
    name: "Standalone Master",
    userId: "owner-1",
    brandId: null,
    masterCampaignId: null,
    isMaster: false,
    archivedAt: null,
  };

  beforeEach(() => {
    vi.resetModules();
    process.exitCode = undefined;
    mocks.syncInspirationForAssignedCampaign.mockReset();
    process.argv = ["node", "script", "--apply"];
    mocks.prisma.publicCreator.findMany.mockResolvedValue([
      { platform: "INSTAGRAM", username: "assignedcreator", popularCampaignId: "camp-1" },
    ]);
    mocks.prisma.campaign.findMany.mockResolvedValue([CAMPAIGN]);
    mocks.prisma.refreshTarget.findMany.mockResolvedValue([]);
    mocks.prisma.campaignRefreshLink.findMany.mockResolvedValue([]);
    mocks.prisma.campaignRefreshLink.count.mockResolvedValue(0);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  it("sets process.exitCode = 1 when the callee swallows a failure for a campaign — NOT a silent 0", async () => {
    mocks.syncInspirationForAssignedCampaign.mockImplementation(async () => {
      console.error(
        "[brand-inspiration] syncInspirationForAssignedCampaign failed:",
        new Error("P2028"),
      );
    });
    const logSpy = vi.spyOn(console, "log");

    await import("@/scripts/backfill-admin-assign-inspiration");
    // main() runs at module load and awaits internally; give the microtask
    // queue a couple of turns to drain its internal awaits before asserting.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(process.exitCode).toBe(1);
    expect(logSpy.mock.calls.some((c) => String(c[0]).includes("done."))).toBe(true);
    logSpy.mockRestore();
  });

  it("leaves process.exitCode unset (never 1) when every repair succeeds cleanly", async () => {
    mocks.syncInspirationForAssignedCampaign.mockImplementation(async () => {});
    const logSpy = vi.spyOn(console, "log");

    await import("@/scripts/backfill-admin-assign-inspiration");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(process.exitCode).not.toBe(1);
    expect(logSpy.mock.calls.some((c) => String(c[0]).includes("done."))).toBe(true);
    logSpy.mockRestore();
  });
});
