/**
 * refreshCreatorAccounts: the creator refresh loop, shared by the creator's
 * own dashboard refresh and a coach's refresh of one student.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({
  findMany: vi.fn(),
  sync: vi.fn(),
  fresh: vi.fn(),
  followers: vi.fn(),
  link: vi.fn(),
  match: vi.fn(),
  publicHandle: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findMany: m.findMany } } }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: (...a: unknown[]) => m.sync(...a) }));
vi.mock("@/lib/token-refresh", () => ({ ensureFreshAccountToken: (...a: unknown[]) => m.fresh(...a) }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: (...a: unknown[]) => m.followers(...a) }));
vi.mock("@/lib/matching/link-scheduled", () => ({ linkFromScheduledPosts: (...a: unknown[]) => m.link(...a) }));
// matchJobId keeps lib/queue.ts's shape: a per-user, per-minute bucket.
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: (...a: unknown[]) => m.match(...a) },
  matchJobId: (u: string) => `match-user-${u}-${Math.floor(Date.now() / 60_000)}`,
}));
vi.mock("@/lib/sync/public-handle-refresh", () => ({
  refreshOnePublicHandleAccount: (...a: unknown[]) => m.publicHandle(...a),
}));

import { refreshCreatorAccounts } from "@/lib/refresh/creator-accounts";

const LOGIN = { id: "a-login", platform: "YOUTUBE", provider: "YOUTUBE_DIRECT" };
const TRACK = { id: "a-track", platform: "INSTAGRAM", provider: "PUBLIC_HANDLE" };
const ctx = { pfmSyncs: new Map() } as never;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  m.findMany.mockResolvedValue([LOGIN, TRACK]);
  m.fresh.mockImplementation(async (a: { id: string }) => ({ ...a, fresh: true }));
  m.sync.mockResolvedValue({ synced: 4, errors: 0 });
  m.publicHandle.mockResolvedValue({ outcome: "ok", discovered: 10, updated: 1 });
});

describe("refreshCreatorAccounts", () => {
  it("dashboard mode (default): every live row through the provider sync, as before; no tracking-only step", async () => {
    const r = await refreshCreatorAccounts("u1", { manualContext: ctx, viewFreezeDays: 30 });
    expect(m.findMany).toHaveBeenCalledWith({ where: { userId: "u1", disconnectedAt: null } });
    expect(m.sync.mock.calls.map((c) => c[0].id)).toEqual(["a-login", "a-track"]);
    expect(m.sync.mock.calls[0]).toEqual([{ ...LOGIN, fresh: true }, { viewFreezeDays: 30, manualContext: ctx }]);
    expect(m.publicHandle).not.toHaveBeenCalled();
    expect(m.followers.mock.calls.map((c) => c[1])).toEqual([{ tier: "interactive" }, { tier: "interactive" }]);
    expect(r).toEqual({ synced: 8, accounts: 2 });
    expect(m.link).toHaveBeenCalledWith("u1");
    expect(m.match).toHaveBeenCalledWith("match-after-refresh", { userId: "u1" }, { jobId: expect.stringMatching(/^match-user-u1-\d+$/) });
  });

  it("includeTrackingOnly: a tracking-only row is read by the public-feed step, a login row by the provider", async () => {
    const r = await refreshCreatorAccounts("u1", { manualContext: ctx, includeTrackingOnly: true, label: "coach-refresh" });
    expect(m.sync.mock.calls.map((c) => c[0].id)).toEqual(["a-login"]);
    expect(m.publicHandle).toHaveBeenCalledWith("a-track", { mode: "manual", source: "coach-refresh" });
    expect(r.synced).toBe(4 + 11);
  });

  it("two refreshes in a row each get a match job: never collapsed onto the first, completed one", async () => {
    // BullMQ: add() with an id that is still retained (completed or not) is a no-op.
    const retained = new Set<string>();
    const ran: string[] = [];
    m.match.mockImplementation(async (_name: string, _data: unknown, opts: { jobId: string }) => {
      if (retained.has(opts.jobId)) return;
      retained.add(opts.jobId); // the job runs and stays retained as completed
      ran.push(opts.jobId);
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.parse("2026-11-05T06:00:00Z"));
      await refreshCreatorAccounts("u1", { manualContext: ctx });
      vi.setSystemTime(Date.parse("2026-11-05T06:11:00Z")); // the next refresh, 11 minutes later
      await refreshCreatorAccounts("u1", { manualContext: ctx });
    } finally {
      vi.useRealTimers();
    }
    expect(ran).toHaveLength(2);
  });

  it("nothing synced: no match job", async () => {
    m.sync.mockResolvedValue({ synced: 0, errors: 0 });
    await refreshCreatorAccounts("u1", { manualContext: ctx });
    expect(m.match).not.toHaveBeenCalled();
  });

  it("a link or match failure never throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.link.mockRejectedValue(new Error("db"));
    m.match.mockRejectedValue(new Error("redis"));
    await expect(refreshCreatorAccounts("u1", { manualContext: ctx })).resolves.toEqual({ synced: 8, accounts: 2 });
  });
});
