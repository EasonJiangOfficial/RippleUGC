/**
 * POST/GET /api/org/members/[creatorId]/refresh — a community coach refreshes
 * one student's posts and views (owner 2026-11-05: "It should just refresh all
 * of the videos across all of the accounts attached to that student. As if I
 * were logged in as Eason and refreshed my own").
 *
 * Real: the route, lib/refresh/creator-accounts.ts (the loop the creator's own
 * dashboard refresh runs), the roster and account filters. Stubbed: the org
 * gate, Prisma, the provider sync, the tracking-only step, and Redis (an
 * in-memory sliding window with the same contract as lib/rate-limit.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const m = vi.hoisted(() => ({
  gate: vi.fn(),
  guard: vi.fn(async (): Promise<Response | null> => null),
  rosterFindFirst: vi.fn(),
  userFindUnique: vi.fn(),
  accountCount: vi.fn(),
  accountFindMany: vi.fn(),
  sync: vi.fn(),
  publicHandle: vi.fn(),
  followers: vi.fn(),
  link: vi.fn(),
  match: vi.fn(),
  state: vi.fn(),
  getJob: vi.fn(),
  clock: 0,
  redisDown: false,
  windows: new Map<string, number[]>(),
}));

vi.mock("@/lib/org/post-detail", () => ({ requireOrgMemberGate: (...a: unknown[]) => m.gate(...a) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: () => m.guard() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findFirst: m.rosterFindFirst, findUnique: m.userFindUnique },
    connectedAccount: { count: m.accountCount, findMany: m.accountFindMany },
  },
}));
vi.mock("@/lib/rate-limit", () => {
  type Opts = { maxRequests: number; windowSec: number; failClosed?: boolean };
  const live = (key: string, windowSec: number) => {
    const hits = (m.windows.get(key) ?? []).filter((t) => t > m.clock - windowSec * 1000);
    m.windows.set(key, hits);
    return hits;
  };
  const read = (key: string, o: Opts, consume: boolean) => {
    if (m.redisDown) return o.failClosed ? { allowed: false, remaining: 0, retryAfterSec: 60 } : { allowed: true, remaining: o.maxRequests, retryAfterSec: 0 };
    const hits = live(key, o.windowSec);
    if (hits.length >= o.maxRequests) {
      return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil((hits[0] + o.windowSec * 1000 - m.clock) / 1000)) };
    }
    if (consume) hits.push(m.clock);
    return { allowed: true, remaining: o.maxRequests - hits.length, retryAfterSec: 0 };
  };
  return {
    checkRateLimit: async (key: string, o: Opts) => read(key, o, true),
    peekRateLimit: async (key: string, o: Opts) => read(key, o, false),
    sharedRedis: () => ({
      zrange: async (redisKey: string) => {
        if (m.redisDown) throw new Error("down");
        const hits = m.windows.get(redisKey.replace(/^rl:/, "")) ?? [];
        return hits.length ? ["member", String(hits[hits.length - 1])] : [];
      },
    }),
  };
});
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: async () => ({ viewFreezeDays: 14 }) }));
vi.mock("@/lib/sync/manual-account-refresh", () => ({ createManualRefreshContext: () => ({ pfmSyncs: new Map() }) }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: (...a: unknown[]) => m.sync(...a) }));
vi.mock("@/lib/token-refresh", () => ({ ensureFreshAccountToken: async (a: unknown) => a }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: (...a: unknown[]) => m.followers(...a) }));
vi.mock("@/lib/matching/link-scheduled", () => ({ linkFromScheduledPosts: (...a: unknown[]) => m.link(...a) }));
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: (...a: unknown[]) => m.match(...a), getJob: (...a: unknown[]) => m.getJob(...a) },
}));
vi.mock("@/lib/sync/public-handle-refresh", () => ({
  refreshOnePublicHandleAccount: (...a: unknown[]) => m.publicHandle(...a),
}));

import { GET, POST } from "@/app/api/org/members/[creatorId]/refresh/route";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";

const T0 = Date.parse("2026-11-05T06:00:00Z");
const MIN = 60_000;
const GATE = { orgId: "org-c", orgKind: "COMMUNITY", orgName: "UGM", userId: "coach-1" };
const LOGIN = { id: "acc-login", userId: "brent", platform: "TIKTOK", provider: "POST_FOR_ME", disconnectedAt: null };
const TRACK = { id: "acc-track", userId: "brent", platform: "INSTAGRAM", provider: "PUBLIC_HANDLE", disconnectedAt: null };

const call = (verb: "GET" | "POST", creatorId = "brent", query = "") =>
  (verb === "GET" ? GET : POST)(
    new NextRequest(`http://localhost/api/org/members/${creatorId}/refresh?orgKind=community${query}`, { method: verb }),
    { params: Promise.resolve({ creatorId }) },
  );
const post = async () => {
  const res = await call("POST");
  return { status: res.status, body: await res.json(), headers: res.headers };
};

const setClock = (t: number) => {
  m.clock = t;
  vi.setSystemTime(t);
};
const advance = (ms: number) => setClock(m.clock + ms);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["Date"] });
  setClock(T0);
  m.redisDown = false;
  m.windows.clear();
  m.gate.mockResolvedValue({ gate: GATE, error: null });
  m.guard.mockResolvedValue(null);
  m.rosterFindFirst.mockResolvedValue({ id: "brent" });
  m.userFindUnique.mockResolvedValue({ adminRole: "NONE" });
  m.accountCount.mockResolvedValue(2);
  m.accountFindMany.mockResolvedValue([LOGIN, TRACK]);
  m.sync.mockResolvedValue({ synced: 7, errors: 0 });
  m.publicHandle.mockResolvedValue({ outcome: "ok", discovered: 48, updated: 2 });
  m.followers.mockResolvedValue(100);
  m.state.mockResolvedValue("completed");
  m.getJob.mockImplementation(async () => ({ data: { userId: "brent" }, getState: m.state }));
  m.match.mockResolvedValue(undefined);
});

describe("POST · gate", () => {
  it("the shared org gate's refusal is returned as is (401/403, not a member, a staff seat)", async () => {
    m.gate.mockResolvedValue({ gate: null, error: NextResponse.json({ error: "Not a member of this org" }, { status: 403 }) });
    expect((await post()).status).toBe(403);
    expect(m.sync).not.toHaveBeenCalled();
  });

  it("a brand org -> 403", async () => {
    m.gate.mockResolvedValue({ gate: { ...GATE, orgKind: "BRAND" }, error: null });
    expect((await post()).status).toBe(403);
    expect(m.sync).not.toHaveBeenCalled();
  });

  it("under View-as -> 403, no sync, no slot", async () => {
    m.guard.mockResolvedValue(NextResponse.json({ error: "x" }, { status: 403 }));
    expect((await post()).status).toBe(403);
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.windows.size).toBe(0);
  });

  it("a student no longer on the roster -> 404, no sync, no slot", async () => {
    m.rosterFindFirst.mockResolvedValue(null);
    const res = await post();
    expect(res.status).toBe(404);
    expect(m.rosterFindFirst.mock.calls[0][0].where).toEqual({
      id: "brent",
      creatorMemberships: { some: { brandId: "org-c" } },
    });
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.windows.size).toBe(0);
  });

  it("is classed for the View-as audit", () => {
    expect(IMPERSONATION_ROUTE_CLASSES["app/api/org/members/[creatorId]/refresh/route.ts"]).toBeDefined();
  });
});

describe("POST · the refresh", () => {
  it("reports failed matching as unmatched, with the job to read", async () => {
    m.state.mockResolvedValue("failed");
    const { body } = await post();
    expect(body.matched).toBe(false);
    expect(body.matchJobId).toMatch(/^match-refresh-brent-\d+-[a-f0-9]{8}$/);
  });

  // Owner, 2026-11-16: "when I reload it doesnt autoatmically match the vids
  // for some reason instantly, it should do that". The page polls this job.
  it("a job still running when the wait budget runs out: unmatched, and the job id the page polls", async () => {
    m.state.mockImplementation(async () => {
      advance(45_000);
      return "active";
    });
    const { body } = await post();
    expect(body.matched).toBe(false);
    expect(body.matchJobId).toBe(m.match.mock.calls[0][2].jobId);
  });

  // Vercel cost pass, 2026-11-16: the page polls `?match=` (#1928), so the POST
  // waits ~8 s, not 45 s — the long wait only held a function and its memory.
  it("stops waiting after ~8 s: a job still running at 10 s is handed to the page's poll", async () => {
    let polls = 0;
    m.state.mockImplementation(async () => {
      polls += 1;
      if (polls === 1) {
        advance(10_000);
        return "active";
      }
      return "completed"; // reached only if the route waited past 10 s
    });
    const { body } = await post();
    expect(body.matched).toBe(false);
    expect(polls).toBe(1);
  });

  it("matched: no job id in the body", async () => {
    const { body } = await post();
    expect(body.matched).toBe(true);
    expect(body).not.toHaveProperty("matchJobId");
  });

  it("an enqueue failure: nothing to wait for, so matched (the page never waits for nothing)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.match.mockRejectedValueOnce(new Error("queue down"));
    const { body } = await post();
    expect(body.matched).toBe(true);
    expect(body).not.toHaveProperty("matchJobId");
  });

  it("refreshes EVERY account of the student: login through the provider, tracking-only through the public feed", async () => {
    const { status, body } = await post();
    expect(status).toBe(200);
    expect(body).toEqual({ synced: 7 + 48 + 2, accounts: 2, refreshedAt: new Date(T0).toISOString(), remainingToday: 4, matched: true });
    // The student's live accounts, partner rows excluded.
    expect(m.accountFindMany.mock.calls[0][0].where).toEqual({ userId: "brent", disconnectedAt: null, provider: { not: "PARTNER" } });
    expect(m.sync).toHaveBeenCalledTimes(1);
    expect(m.sync.mock.calls[0][0]).toMatchObject({ id: "acc-login" });
    const orgRefreshAt = new Date(T0);
    expect(m.sync.mock.calls[0][1]).toMatchObject({ viewFreezeDays: 14, manualContext: expect.any(Object), orgRefreshAt });
    expect(m.publicHandle).toHaveBeenCalledWith("acc-track", { mode: "manual", source: "coach-refresh", orgRefreshAt });
    // Follower counts as on the creator's own refresh (interactive tier), both accounts.
    expect(m.followers.mock.calls.map((c) => [c[0].id, c[1]])).toEqual([
      ["acc-login", { tier: "interactive" }],
      ["acc-track", { tier: "interactive" }],
    ]);
    expect(m.link).toHaveBeenCalledWith("brent");
    expect(m.match).toHaveBeenCalledWith("match-after-refresh", { userId: "brent" }, { jobId: expect.stringMatching(/^match-refresh-brent-\d+-[a-f0-9]{8}$/) });
  });

  it("one failing account never stops the others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.sync.mockRejectedValue(new Error("PFM 500"));
    const { status, body } = await post();
    expect(status).toBe(200);
    expect(body.synced).toBe(50);
    expect(m.publicHandle).toHaveBeenCalledTimes(1);
  });

  it("a student with no live account spends no slot", async () => {
    m.accountCount.mockResolvedValue(0);
    const { status, body } = await post();
    expect(status).toBe(200);
    expect(body).toMatchObject({ synced: 0, accounts: 0, remainingToday: 5, matched: true });
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.windows.get("coach-refresh:brent") ?? []).toHaveLength(0);
    expect(m.windows.get("coach-refresh-spacing:brent") ?? []).toHaveLength(0);
  });
});

describe("POST · the quota is per student, 5 a day, 10 minutes apart", () => {
  it("a second refresh inside 10 minutes is 429 with the wait, and burns no daily slot", async () => {
    expect((await post()).status).toBe(200);
    m.sync.mockClear();
    advance(4 * MIN);
    const limited = await post();
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: expect.any(String), retryAfterSec: 6 * 60, remainingToday: 4 });
    expect(limited.headers.get("Retry-After")).toBe("360");
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.windows.get("coach-refresh:brent")).toHaveLength(1);
    advance(6 * MIN);
    expect((await post()).status).toBe(200);
  });

  it("the 6th refresh in 24 hours is 429 with remainingToday 0, and the window rolls", async () => {
    const remaining: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await post();
      expect(r.status).toBe(200);
      remaining.push(r.body.remainingToday);
      advance(11 * MIN);
    }
    expect(remaining).toEqual([4, 3, 2, 1, 0]);
    m.sync.mockClear();
    const sixth = await post();
    expect(sixth.status).toBe(429);
    expect(sixth.body).toEqual({ error: expect.stringContaining("5/5"), retryAfterSec: expect.any(Number), remainingToday: 0 });
    expect(m.sync).not.toHaveBeenCalled();
    // 24h after the first one, a slot is back.
    setClock(T0 + 24 * 60 * MIN + 1);
    expect((await post()).status).toBe(200);
  });

  it("the quota is per STUDENT across every community and coach, never the student's own plan pool", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await post()).status).toBe(200);
      advance(11 * MIN);
    }
    // A coach of ANOTHER community the student is in shares the same 5.
    m.gate.mockResolvedValue({ gate: { ...GATE, orgId: "org-d", userId: "coach-2" }, error: null });
    const other = await post();
    expect(other.status).toBe(429);
    expect(other.body.remainingToday).toBe(0);
    // Another student is untouched.
    m.rosterFindFirst.mockResolvedValue({ id: "maya" });
    expect((await call("POST", "maya")).status).toBe(200);
    expect([...m.windows.keys()].sort()).toEqual([
      "coach-refresh-spacing:brent",
      "coach-refresh-spacing:maya",
      "coach-refresh:brent",
      "coach-refresh:maya",
    ]);
  });

  it("the 10-minute spacing is per student across communities too", async () => {
    expect((await post()).status).toBe(200);
    m.gate.mockResolvedValue({ gate: { ...GATE, orgId: "org-d", userId: "coach-2" }, error: null });
    advance(2 * MIN);
    expect((await post()).status).toBe(429);
  });

  it("fails closed: no Redis, no refresh", async () => {
    m.redisDown = true;
    const r = await post();
    expect(r.status).toBe(429);
    expect(r.body.retryAfterSec).toBe(60);
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.publicHandle).not.toHaveBeenCalled();
  });

  it("an admin bypasses both windows", async () => {
    m.userFindUnique.mockResolvedValue({ adminRole: "ADMIN" });
    for (let i = 0; i < 7; i++) {
      const r = await post();
      expect(r.status).toBe(200);
      expect(r.body.remainingToday).toBe(5);
    }
    expect(m.userFindUnique.mock.calls[0][0]).toEqual({ where: { id: "coach-1" }, select: { adminRole: true } });
    expect(m.windows.size).toBe(0);
  });
});

describe("GET · status", () => {
  it("before any refresh: 5 left, never refreshed; it spends nothing", async () => {
    const res = await call("GET");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ remainingToday: 5, lastRefreshedAt: null });
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.windows.get("coach-refresh:brent") ?? []).toHaveLength(0);
  });

  it("after two refreshes: 3 left, and the newest time", async () => {
    await post();
    advance(11 * MIN);
    await post();
    const res = await call("GET");
    expect(await res.json()).toEqual({ remainingToday: 3, lastRefreshedAt: new Date(T0 + 11 * MIN).toISOString() });
  });

  it("the same gate as the POST", async () => {
    m.gate.mockResolvedValue({ gate: { ...GATE, orgKind: "BRAND" }, error: null });
    expect((await call("GET")).status).toBe(403);
  });

  it("Redis down: 0 left (fail closed), no time", async () => {
    m.redisDown = true;
    expect(await (await call("GET")).json()).toEqual({ remainingToday: 0, lastRefreshedAt: null });
  });
});

describe("GET ?match=<jobId> · the matching status the page polls", () => {
  const JOB = "match-refresh-brent-1762322400000-0a1b2c3d";
  const read = async (query = `&match=${JOB}`, creatorId = "brent") => {
    const res = await call("GET", creatorId, query);
    return { status: res.status, body: await res.json() };
  };

  it.each([
    ["waiting", "pending"],
    ["active", "pending"],
    ["delayed", "pending"],
    ["completed", "done"],
    ["failed", "failed"],
  ])("a %s job reads %s", async (state, match) => {
    m.state.mockResolvedValue(state);
    expect(await read()).toEqual({ status: 200, body: { match } });
    expect(m.getJob).toHaveBeenCalledWith(JOB);
  });

  it("a job the queue already removed (removeOnComplete) is done", async () => {
    m.getJob.mockResolvedValue(undefined);
    expect((await read()).body).toEqual({ match: "done" });
  });

  it("a queue read error is pending, never done", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.getJob.mockRejectedValue(new Error("redis"));
    expect((await read()).body).toEqual({ match: "pending" });
  });

  it("spends nothing and syncs nothing", async () => {
    await read();
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.windows.size).toBe(0);
  });

  it("the same gate as the POST: the org gate's refusal, a brand org", async () => {
    m.gate.mockResolvedValue({ gate: null, error: NextResponse.json({ error: "Not a member" }, { status: 403 }) });
    expect((await read()).status).toBe(403);
    m.gate.mockResolvedValue({ gate: { ...GATE, orgKind: "BRAND" }, error: null });
    expect((await read()).status).toBe(403);
    expect(m.getJob).not.toHaveBeenCalled();
  });

  it("a student no longer on the roster -> 404, the queue is never read", async () => {
    m.rosterFindFirst.mockResolvedValue(null);
    expect((await read()).status).toBe(404);
    expect(m.rosterFindFirst.mock.calls[0][0].where).toEqual({
      id: "brent",
      creatorMemberships: { some: { brandId: "org-c" } },
    });
    expect(m.getJob).not.toHaveBeenCalled();
  });

  it("another user's job -> 404: by its id, and by its data", async () => {
    expect((await read("&match=match-refresh-maya-1-0a1b2c3d")).status).toBe(404);
    expect((await read("&match=planner-brent")).status).toBe(404);
    expect(m.getJob).not.toHaveBeenCalled();
    // A creator id that is a prefix of another user's ("brent" of "brent-x").
    m.getJob.mockResolvedValue({ data: { userId: "brent-x" }, getState: m.state });
    expect((await read()).status).toBe(404);
  });

  it("without ?match the budget read is unchanged", async () => {
    expect((await read("")).body).toEqual({ remainingToday: 5, lastRefreshedAt: null });
  });
});
