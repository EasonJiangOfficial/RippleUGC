/**
 * Outstand polling reconciler — the safety net for a webhook that never
 * arrived.
 *
 * Webhooks are optional per Outstand's docs and can silently stop, which is
 * exactly how a post sits "pending" forever. `reconcileOutstandPosts` polls
 * GET /v1/posts/{postId} for targets still PUBLISHING and settles them
 * through the SAME applier the webhook uses.
 *
 * Locked here:
 *   - a missed webhook is caught and the target settles PUBLISHED;
 *   - an outcome the webhook ALREADY recorded is not double-applied (no
 *     second PostLog, no second parent recompute, no rewritten publishedAt);
 *   - one lookup per post, not one per target, when a post fans out;
 *   - a provider outage leaves targets PUBLISHING instead of mass-failing;
 *   - normalizeAccountId takes both the number and the string form.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

interface FakeTarget {
  id: string;
  scheduledPostId: string;
  providerPostId: string | null;
  connectedAccountId: string;
  status: string;
  platformPostId: string | null;
  publishedAt: Date | null;
  updatedAt: Date;
  account: { providerAccountId: string; provider: string; platform: string; username: string };
}

const db: { targets: FakeTarget[]; logs: unknown[] } = { targets: [], logs: [] };

function matchesStatus(status: string, filter: unknown): boolean {
  if (filter === undefined) return true;
  if (typeof filter === "string") return status === filter;
  const inList = (filter as { in?: string[] }).in;
  return inList ? inList.includes(status) : true;
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postTarget: {
      findFirst: async ({ where }: any) => {
        const t = db.targets.find(
          (x) =>
            x.providerPostId === where.providerPostId &&
            x.account.providerAccountId === where.connectedAccount.providerAccountId,
        );
        return t
          ? {
              id: t.id,
              scheduledPostId: t.scheduledPostId,
              connectedAccountId: t.connectedAccountId,
              connectedAccount: {
                platform: t.account.platform,
                username: t.account.username,
              },
            }
          : null;
      },
      findMany: async ({ where }: any) =>
        db.targets
          .filter(
            (t) =>
              t.status === where.status &&
              t.providerPostId !== null &&
              t.account.provider === where.connectedAccount.provider &&
              t.updatedAt < where.updatedAt.lt,
          )
          .map((t) => ({ providerPostId: t.providerPostId })),
      updateMany: async ({ where, data }: any) => {
        const hits = db.targets.filter(
          (t) => t.id === where.id && matchesStatus(t.status, where.status),
        );
        for (const t of hits) Object.assign(t, data);
        return { count: hits.length };
      },
    },
    postLog: { create: async (a: unknown) => db.logs.push(a) },
    connectedAccount: { updateMany: async () => ({ count: 0 }) },
  },
}));

const mockRecompute = vi.fn();
vi.mock("@/lib/posts/recompute-status", () => ({
  recomputeScheduledPostStatusAfterRecovery: async (...a: unknown[]) => mockRecompute(...a),
}));
vi.mock("@/lib/posts/needs-reauth", () => ({
  clearNeedsReauth: async () => {},
  stampNeedsReauthIfHardFailure: async () => true,
}));

import {
  normalizeAccountId,
  reconcileOutstandPosts,
  applyOutstandPostEvent,
  OUTSTAND_QUIET_MS,
} from "@/lib/providers/outstand-reconcile";

const NOW = new Date("2026-08-19T12:00:00Z").getTime();
const QUIET = new Date(NOW - OUTSTAND_QUIET_MS - 60_000);

function target(over: Partial<FakeTarget> = {}): FakeTarget {
  return {
    id: "tgt_1",
    scheduledPostId: "sp_1",
    providerPostId: "9dyJS",
    connectedAccountId: "ca_1",
    status: "PUBLISHING",
    platformPostId: null,
    publishedAt: null,
    updatedAt: QUIET,
    account: {
      providerAccountId: "a1B2c3",
      provider: "OUTSTAND",
      platform: "INSTAGRAM",
      username: "x",
    },
    ...over,
  };
}

const fetchMock = vi.fn();

describe("normalizeAccountId", () => {
  it("takes the string form the post events send", () => {
    expect(normalizeAccountId("a1B2c3")).toBe("a1B2c3");
  });
  it("takes the number form account.token_expired sends", () => {
    expect(normalizeAccountId(42)).toBe("42");
  });
  it("rejects anything that could match a bogus row", () => {
    expect(normalizeAccountId(null)).toBeNull();
    expect(normalizeAccountId(undefined)).toBeNull();
    expect(normalizeAccountId("")).toBeNull();
    expect(normalizeAccountId(NaN)).toBeNull();
    expect(normalizeAccountId({ id: 1 })).toBeNull();
  });
});

describe("reconcileOutstandPosts", () => {
  beforeEach(() => {
    db.targets = [target()];
    db.logs = [];
    vi.clearAllMocks();
    process.env.OUTSTAND_API_KEY = "sk_test";
    process.env.OUTSTAND_API_BASE = "https://api.outstand.test";
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    delete process.env.OUTSTAND_API_KEY;
    delete process.env.OUTSTAND_API_BASE;
    vi.unstubAllGlobals();
  });

  const okResponse = (payload: unknown) => ({
    ok: true,
    status: 200,
    json: async () => payload,
  });

  it("catches a webhook that never arrived and settles the target", async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        data: {
          postId: "9dyJS",
          socialAccounts: [
            { accountId: "a1B2c3", network: "instagram", platformPostId: "123" },
          ],
        },
      }),
    );
    const out = await reconcileOutstandPosts(NOW);
    expect(out).toEqual({ scanned: 1, applied: 1 });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.outstand.test/v1/posts/9dyJS",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer sk_test" }),
      }),
    );
    expect(db.targets[0].status).toBe("PUBLISHED");
    expect(db.targets[0].platformPostId).toBe("123");
    expect(mockRecompute).toHaveBeenCalledWith("sp_1");
  });

  it("does NOT double-apply an outcome the webhook already recorded", async () => {
    // The webhook got there first.
    await applyOutstandPostEvent({
      postId: "9dyJS",
      socialAccounts: [{ accountId: "a1B2c3", platformPostId: "123" }],
    });
    const webhookPublishedAt = db.targets[0].publishedAt;
    expect(db.logs).toHaveLength(1);
    expect(mockRecompute).toHaveBeenCalledTimes(1);

    // The reconciler no longer sees it (not PUBLISHING) — and even if it is
    // handed the same payload, the atomic claim writes nothing.
    const out = await reconcileOutstandPosts(NOW);
    expect(out).toEqual({ scanned: 0, applied: 0 });
    expect(fetchMock).not.toHaveBeenCalled();

    const replay = await applyOutstandPostEvent({
      postId: "9dyJS",
      socialAccounts: [{ accountId: "a1B2c3", platformPostId: "456" }],
    });
    expect(replay).toEqual({ applied: 0, pending: 0, noop: 1 });
    expect(db.targets[0].platformPostId).toBe("123");
    expect(db.targets[0].publishedAt).toBe(webhookPublishedAt);
    expect(db.logs).toHaveLength(1);
    expect(mockRecompute).toHaveBeenCalledTimes(1);
  });

  it("asks once per post when a post fans out to several accounts", async () => {
    db.targets = [
      target({ id: "tgt_a" }),
      target({
        id: "tgt_b",
        connectedAccountId: "ca_2",
        account: {
          providerAccountId: "d4E5f6",
          provider: "OUTSTAND",
          platform: "TIKTOK",
          username: "y",
        },
      }),
    ];
    fetchMock.mockResolvedValue(
      okResponse({
        postId: "9dyJS",
        socialAccounts: [
          { accountId: "a1B2c3", platformPostId: "123" },
          { accountId: "d4E5f6", error: "Rate limit exceeded" },
        ],
      }),
    );
    const out = await reconcileOutstandPosts(NOW);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ scanned: 1, applied: 2 });
    expect(db.targets[0].status).toBe("PUBLISHED");
    expect(db.targets[1].status).toBe("FAILED");
    expect(mockRecompute).toHaveBeenCalledTimes(1);
  });

  it("leaves a target PUBLISHING when Outstand has no outcome yet", async () => {
    fetchMock.mockResolvedValue(
      okResponse({ postId: "9dyJS", socialAccounts: [{ accountId: "a1B2c3" }] }),
    );
    const out = await reconcileOutstandPosts(NOW);
    expect(out).toEqual({ scanned: 1, applied: 0 });
    expect(db.targets[0].status).toBe("PUBLISHING");
    expect(mockRecompute).not.toHaveBeenCalled();
  });

  it("leaves targets PUBLISHING when the lookup fails (no mass-fail on an outage)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    const out = await reconcileOutstandPosts(NOW);
    expect(out).toEqual({ scanned: 1, applied: 0 });
    expect(db.targets[0].status).toBe("PUBLISHING");
  });

  it("ignores a target that is still fresh", async () => {
    db.targets = [target({ updatedAt: new Date(NOW - 1000) })];
    const out = await reconcileOutstandPosts(NOW);
    expect(out).toEqual({ scanned: 0, applied: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
