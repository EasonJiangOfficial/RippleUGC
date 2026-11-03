/**
 * GET /api/posts/graph-data — impersonation cross-tenant scope (VIEW-AS wave A /
 * A3). Under "View as" only accounts/posts whose CAMPAIGN is owned by the bound
 * org may feed the graph; accounts/posts with no campaign are denied
 * (fail-closed). Non-impersonated self-access is byte-identical.
 *
 * Real scopeControlledCampaignIds runs against mocked Prisma. SIM-VS-LIVE: filter
 * logic only.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    connectedAccount: { findMany: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/posts/graph-data/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

function req() {
  return new NextRequest("http://localhost/api/posts/graph-data");
}

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

function pp(id: string, accountId: string, views: number) {
  return {
    id,
    platform: "TIKTOK",
    postedAt: new Date("2026-04-15T00:00:00Z"),
    viewCount: views,
    connectedAccountId: accountId,
    unifiedVideoLink: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([
    { id: "accA", campaignId: "campA" },
    { id: "accB", campaignId: "campB" },
    { id: "accNull", campaignId: null },
  ]);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve(
        (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
  );
  // Each account pays distinct views so a leak is detectable.
  mocks.prisma.platformPost.findMany.mockImplementation(
    (args: { where?: { connectedAccountId?: { in?: string[] } } }) => {
      const ids = args?.where?.connectedAccountId?.in ?? [];
      const rows: ReturnType<typeof pp>[] = [];
      if (ids.includes("accA")) rows.push(pp("ppA", "accA", 100));
      if (ids.includes("accB")) rows.push(pp("ppB", "accB", 999));
      if (ids.includes("accNull")) rows.push(pp("ppN", "accNull", 42));
      return Promise.resolve(rows);
    },
  );
});

describe("GET /api/posts/graph-data — impersonation tenant scope", () => {
  it("charts ONLY bound-org accounts — brand B's 999-view post and the campaignless account never appear", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: ORG_A,
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body: Array<{ views: number }> = await res.json();
    const views = body.map((e) => e.views);
    expect(views).toContain(100); // accA (org A) present
    expect(views).not.toContain(999); // accB (org B) excluded
    expect(views).not.toContain(42); // campaignless account excluded
  });

  it("F-sweep: a scheduled post's target on a REASSIGNED account is excluded from its platforms + views", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: ORG_A,
      impersonating: true,
      error: null,
    });
    // One in-scope post (campA) with an in-scope target (accA) AND a target on an
    // account reassigned to org B (accB) — the latter must not feed the chart.
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      {
        id: "sp-1",
        scheduledAt: new Date("2026-05-01T00:00:00Z"),
        status: "PUBLISHED",
        campaignId: "campA",
        targets: [
          // FIXTURE SHAPE CHANGE, not a weakened assertion: a target's views now
          // come from its linked PlatformPost (`PostTarget.viewCount` is
          // write-dead since PR #1553). The asserted scope outcome below is
          // unchanged — accA's 100 in, accB's 999 out.
          { platformPost: { id: "pA", viewCount: 100 }, connectedAccountId: "accA", connectedAccount: { platform: "TIKTOK" } },
          { platformPost: { id: "pB", viewCount: 999 }, connectedAccountId: "accB", connectedAccount: { platform: "INSTAGRAM" } },
        ],
      },
    ]);

    const res = await GET(req());
    const body: Array<{ source: string; views: number; platforms: string[] }> = await res.json();
    const scheduled = body.find((e) => e.source === "scheduled");
    expect(scheduled).toBeDefined();
    // Only the in-scope accA target counts: 100 views, TikTok only.
    expect(scheduled!.views).toBe(100);
    expect(scheduled!.platforms).toEqual(["tiktok"]);
    expect(scheduled!.platforms).not.toContain("instagram");
  });

  it("self-session (not impersonating) is byte-identical: all accounts charted, no scope resolver", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(req());
    const body: Array<{ views: number }> = await res.json();
    const views = body.map((e) => e.views);
    expect(views).toContain(999);
    expect(views).toContain(42);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/posts/graph-data — one video's views are its best platform", () => {
  it("a 505 TikTok / 662 YouTube video plots 662, for a unified group and for a scheduled post", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER, sessionUserId: MEMBER, scopeOrgId: null, impersonating: false, error: null,
    });
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      {
        id: "sp-x",
        scheduledAt: new Date("2026-05-01T00:00:00Z"),
        status: "PUBLISHED",
        campaignId: "campA",
        targets: [
          { platformPost: { id: "s1", viewCount: 505 }, connectedAccountId: "accA", connectedAccount: { platform: "TIKTOK" } },
          { platformPost: { id: "s2", viewCount: 662 }, connectedAccountId: "accB", connectedAccount: { platform: "YOUTUBE" } },
        ],
      },
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      { ...pp("g1", "accA", 505), unifiedVideoLink: { unifiedVideoId: "uv-1" } },
      { ...pp("g2", "accB", 662), platform: "YOUTUBE", unifiedVideoLink: { unifiedVideoId: "uv-1" } },
      pp("solo", "accA", 505),
    ]);

    const body: Array<{ source: string; views: number }> = await (await GET(req())).json();
    expect(body.find((e) => e.source === "scheduled")!.views).toBe(662);
    const synced = body.filter((e) => e.source === "synced").map((e) => e.views).sort((a, b) => a - b);
    // The unified group is ONE point at 662 (not 1167); the single-platform video is unchanged.
    expect(synced).toEqual([505, 662]);
  });
});
