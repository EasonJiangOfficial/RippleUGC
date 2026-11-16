/**
 * Who the server flags for the "reconnect YouTube" prompt, per switch value
 * (lib/accounts/youtube-direct-prompt.ts), and that GET /api/accounts carries
 * the flag only while the rollout is on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  postTargetFindMany: vi.fn(),
  accountFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postTarget: { findMany: (...a: unknown[]) => mocks.postTargetFindMany(...a) },
    connectedAccount: { findMany: (...a: unknown[]) => mocks.accountFindMany(...a) },
    platformPost: {
      groupBy: async (a: never) =>
        (await import("@/__tests__/helpers/synced-post-counts-mock")).syncedPostGroupBy(
          mocks.accountFindMany,
        )(a),
    },
  },
}));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: "u1", error: null, session: { user: {} } }),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: async (id: string) => ({ actingUserId: id, impersonating: false }),
}));
vi.mock("@/lib/community/session-scope", () => ({ connectedAccountScopeWhere: async () => ({}) }));

import { youtubeDirectPromptAccountIds, SHARED_QUOTA_LOG_MARKER } from "@/lib/accounts/youtube-direct-prompt";

const NOW = new Date("2026-10-16T12:00:00Z");
const accounts = [
  { id: "yt_hit", platform: "YOUTUBE", provider: "POST_FOR_ME" },
  { id: "yt_clean", platform: "YOUTUBE", provider: "POST_FOR_ME" },
  { id: "yt_direct", platform: "YOUTUBE", provider: "YOUTUBE_DIRECT" },
  { id: "tt", platform: "TIKTOK", provider: "POST_FOR_ME" },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.postTargetFindMany.mockResolvedValue([{ connectedAccountId: "yt_hit" }]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("youtubeDirectPromptAccountIds", () => {
  it("off: nobody, and no query", async () => {
    expect(await youtubeDirectPromptAccountIds(accounts, "off", NOW)).toEqual(new Set());
    expect(mocks.postTargetFindMany).not.toHaveBeenCalled();
  });

  it("all: every Post for Me YouTube account, and no query", async () => {
    expect(await youtubeDirectPromptAccountIds(accounts, "all", NOW)).toEqual(new Set(["yt_hit", "yt_clean"]));
    expect(mocks.postTargetFindMany).not.toHaveBeenCalled();
  });

  it("quota: only the ones with a shared-limit failure in the last 30 days", async () => {
    expect(await youtubeDirectPromptAccountIds(accounts, "quota", NOW)).toEqual(new Set(["yt_hit"]));
    const where = mocks.postTargetFindMany.mock.calls[0][0].where;
    expect(where.connectedAccountId).toEqual({ in: ["yt_hit", "yt_clean"] });
    expect(where.scheduledPost.logs.some).toEqual({
      createdAt: { gte: new Date("2026-09-16T12:00:00Z") },
      message: { contains: SHARED_QUOTA_LOG_MARKER },
    });
    expect(SHARED_QUOTA_LOG_MARKER).toBe("Video Uploads per day");
  });

  it("quota: no Post for Me YouTube account means no query", async () => {
    await youtubeDirectPromptAccountIds([accounts[2], accounts[3]], "quota", NOW);
    expect(mocks.postTargetFindMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/accounts", () => {
  const row = (over: Record<string, unknown>) => ({
    userId: "u1",
    username: "u",
    platformUserId: "UC",
    providerPlatformSlug: null,
    tokenExpiresAt: null,
    needsReauthAt: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    proxyUrl: null,
    createdAt: new Date(),
    campaignId: null,
    campaign: null,
    mediaCount: null,
    profileSyncedAt: null,
    _count: { platformPosts: 0 },
    ...over,
  });

  async function get() {
    const { GET } = await import("@/app/api/accounts/route");
    const res = await GET(new Request("http://localhost/api/accounts") as never);
    return (await res.json()) as Array<Record<string, unknown>>;
  }

  beforeEach(() => {
    mocks.accountFindMany.mockResolvedValue([
      // Different channels (distinct handles), so the accounts list keeps two cards.
      row({ id: "yt_hit", platform: "YOUTUBE", provider: "POST_FOR_ME", username: "Shared Channel" }),
      row({ id: "yt_direct", platform: "YOUTUBE", provider: "YOUTUBE_DIRECT", platformUserId: "UC2", username: "Direct Channel" }),
    ]);
  });

  it("off: the field is absent and the prompt query never runs", async () => {
    const body = await get();
    for (const a of body) expect(a).not.toHaveProperty("needsYouTubeDirectReconnect");
    expect(mocks.postTargetFindMany).not.toHaveBeenCalled();
  });

  it("quota: flags the account that hit the shared limit, never the converted one", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "quota");
    const body = await get();
    const byId = Object.fromEntries(body.map((a) => [a.id, a.needsYouTubeDirectReconnect]));
    expect(byId).toEqual({ yt_hit: true, yt_direct: false });
  });
});
