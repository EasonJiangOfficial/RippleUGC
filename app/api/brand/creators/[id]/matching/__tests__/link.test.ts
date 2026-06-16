/**
 * Tests for POST /api/brand/creators/[id]/matching/[groupId]/link — brand
 * adds a creator's post to an existing group (mirror of
 * POST /api/unified-videos/[id]/link with BRAND authz).
 *
 * Authz focus:
 *  - 401 / 403 COMMUNITY org (metrics-only) / 404 (foreign creator, foreign
 *    group, cross-campaign group — all not-found, no existence leak);
 *  - 404 when the incoming post belongs to another creator or lives on a
 *    campaign that isn't the brand's (creator-only campaign rejected).
 *
 * Invariant focus (mirror of the creator route):
 *  - one post per platform / max 4 (IG / TikTok / YouTube / Facebook) —
 *    both pre-checked AND re-checked inside the transaction (409, never an
 *    opaque 500);
 *  - the transaction takes a SELECT ... FOR UPDATE row lock on the group
 *    BEFORE the re-checks (serializes concurrent adds; asserted by call
 *    shape), 404s when the group dissolved while waiting, and maps a lost
 *    P2002 race on platformPostId to 409;
 *  - exclusions between the incoming post and the group's current members are
 *    deleted under the CREATOR's userId, AFTER the conflict checks;
 *  - the new link is manualOverride=true so auto-matchers never touch it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const BRAND_CAMPAIGN_ID = "brand-camp-1";
const GROUP_ID = "uv-1";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    $queryRaw: vi.fn(),
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    unifiedVideo: { findUnique: vi.fn() },
    platformPost: { findUnique: vi.fn() },
    unifiedVideoLink: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  txClient: {
    // The in-tx SELECT ... FOR UPDATE row lock on the group.
    $queryRaw: vi.fn(),
    unifiedVideoLink: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    // The in-tx irrelevant-flag re-check (Bugbot race fix).
    platformPost: { findMany: vi.fn() },
    matchExclusion: { deleteMany: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { POST } from "@/app/api/brand/creators/[id]/matching/[groupId]/link/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/brand/creators/${CREATOR_ID}/matching/${GROUP_ID}/link`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function params(id = CREATOR_ID, groupId = GROUP_ID) {
  return { params: Promise.resolve({ id, groupId }) };
}

/**
 * The campaign relation the route now reads (`connectedAccount.campaign.
 * brandId`), derived from the fixture's campaignId. The brand campaign belongs
 * to BRAND_ID; any other non-null campaign is a FOREIGN brand's (a member on
 * it fails the group's every-on-brand check → 404; an incoming post on it is a
 * 404); a null campaign has no relation row (`campaign?.brandId` undefined).
 */
function campaignFor(campaignId: string | null) {
  if (campaignId === null) return null;
  if (campaignId === BRAND_CAMPAIGN_ID) return { brandId: BRAND_ID };
  return { brandId: "brand-2" };
}

/** A group row: IG + TikTok members on the brand campaign by default. */
function groupRow(
  over: Partial<{
    userId: string;
    members: {
      linkId: string;
      postId: string;
      platform: string;
      campaignId: string | null;
      markedIrrelevantAt?: Date | null;
    }[];
  }> = {},
) {
  const members = over.members ?? [
    {
      linkId: "lk-ig",
      postId: "pp-ig",
      platform: "INSTAGRAM",
      campaignId: BRAND_CAMPAIGN_ID,
    },
    {
      linkId: "lk-tt",
      postId: "pp-tt",
      platform: "TIKTOK",
      campaignId: BRAND_CAMPAIGN_ID,
    },
  ];
  return {
    id: GROUP_ID,
    userId: over.userId ?? CREATOR_ID,
    links: members.map((m) => ({
      id: m.linkId,
      platformPostId: m.postId,
      platformPost: {
        platform: m.platform,
        markedIrrelevantAt: m.markedIrrelevantAt ?? null,
        connectedAccount: {
          campaignId: m.campaignId,
          campaign: campaignFor(m.campaignId),
        },
      },
    })),
  };
}

/** The incoming post — the creator's YouTube post on the brand campaign. */
function incomingPost(
  over: Partial<{
    userId: string;
    campaignId: string | null;
    platform: string;
    markedIrrelevantAt: Date | null;
  }> = {},
) {
  const campaignId =
    over.campaignId === undefined ? BRAND_CAMPAIGN_ID : over.campaignId;
  return {
    id: "pp-yt",
    platform: over.platform ?? "YOUTUBE",
    markedIrrelevantAt: over.markedIrrelevantAt ?? null,
    connectedAccount: {
      userId: over.userId ?? CREATOR_ID,
      campaignId,
      campaign: campaignFor(campaignId),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
  mocks.prisma.$queryRaw.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue({ id: BRAND_CAMPAIGN_ID });
  mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(groupRow());
  mocks.prisma.platformPost.findUnique.mockResolvedValue(incomingPost());
  mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.txClient),
  );
  // The FOR UPDATE lock finds the group row by default.
  mocks.txClient.$queryRaw.mockResolvedValue([{ id: GROUP_ID }]);
  // In-tx state mirrors the pre-read group by default.
  mocks.txClient.unifiedVideoLink.findMany.mockResolvedValue([
    { platformPostId: "pp-ig", platformPost: { platform: "INSTAGRAM" } },
    { platformPostId: "pp-tt", platformPost: { platform: "TIKTOK" } },
  ]);
  mocks.txClient.unifiedVideoLink.findUnique.mockResolvedValue(null);
  // No flags landed under the lock by default (the race re-check passes).
  mocks.txClient.platformPost.findMany.mockResolvedValue([]);
  mocks.txClient.unifiedVideoLink.create.mockResolvedValue({ id: "lk-new" });
  mocks.txClient.matchExclusion.deleteMany.mockResolvedValue({ count: 0 });
});

describe("POST .../matching/[groupId]/link — authz", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(401);
  });

  it("returns 403 for a COMMUNITY org (metrics-only — no match mutations)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 when the creator is not a member of the caller's brand", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 when the group belongs to a DIFFERENT creator", async () => {
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({ userId: "creator-2" }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(404);
  });

  it("returns 404 when a group member is NOT on the brand's campaign (fail closed)", async () => {
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({
        members: [
          {
            linkId: "lk-ig",
            postId: "pp-ig",
            platform: "INSTAGRAM",
            campaignId: "other-campaign",
          },
          {
            linkId: "lk-tt",
            postId: "pp-tt",
            platform: "TIKTOK",
            campaignId: BRAND_CAMPAIGN_ID,
          },
        ],
      }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(404);
  });

  it("returns 404 when the incoming post belongs to another creator", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ userId: "creator-2" }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(404);
  });

  it("returns 404 when the incoming post is on a creator-only campaign", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ campaignId: "creator-own-campaign" }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(404);
  });
});

describe("POST .../matching/[groupId]/link — invariants", () => {
  it("returns 400 on a malformed body", async () => {
    const res = await POST(makeReq({}), params());
    expect(res.status).toBe(400);
  });

  it("returns 409 when the post is already linked somewhere", async () => {
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({ id: "lk-x" });
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(409);
  });

  it("returns 409 when the group already has the incoming post's platform", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ platform: "TIKTOK" }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(409);
  });

  it("returns 409 when the group is already full (4 posts)", async () => {
    // A healthy full group spans all 4 matchable platforms, so any matchable
    // incoming post trips the one-per-platform 409 first. Isolate the max-4
    // gate with a (corrupt) duplicate-platform group whose 4 members leave
    // YOUTUBE free.
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({
        members: [
          { linkId: "l1", postId: "p1", platform: "INSTAGRAM", campaignId: BRAND_CAMPAIGN_ID },
          { linkId: "l2", postId: "p2", platform: "INSTAGRAM", campaignId: BRAND_CAMPAIGN_ID },
          { linkId: "l3", postId: "p3", platform: "TIKTOK", campaignId: BRAND_CAMPAIGN_ID },
          { linkId: "l4", postId: "p4", platform: "FACEBOOK", campaignId: BRAND_CAMPAIGN_ID },
        ],
      }),
    );
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ platform: "YOUTUBE" }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("A unified video can hold at most 4 posts");
  });

  // INVERTED PIN: this used to assert "FACEBOOK → 400 not matchable".
  // Facebook is now a full matchable platform — the same add must SUCCEED.
  it("adds a FACEBOOK post to an existing IG+TikTok group (FB is matchable)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ platform: "FACEBOOK" }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-fb" }), params());
    expect(res.status).toBe(201);
    expect(mocks.txClient.unifiedVideoLink.create).toHaveBeenCalledWith({
      data: {
        unifiedVideoId: GROUP_ID,
        platformPostId: "pp-fb",
        manualOverride: true,
      },
    });
  });

  it("returns 409 for a 2nd FACEBOOK post (one per platform applies to FB too)", async () => {
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({
        members: [
          { linkId: "lk-ig", postId: "pp-ig", platform: "INSTAGRAM", campaignId: BRAND_CAMPAIGN_ID },
          { linkId: "lk-fb", postId: "pp-fb", platform: "FACEBOOK", campaignId: BRAND_CAMPAIGN_ID },
        ],
      }),
    );
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ platform: "FACEBOOK" }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-fb2" }), params());
    expect(res.status).toBe(409);
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
  });

  it("returns 400 when the incoming post is marked irrelevant (flag ≠ unmatch)", async () => {
    // A brand-disowned ("Mark Irrelevant") post can't be pulled into an
    // EXISTING group either — mirror of the create route's guard. Letting it
    // join would leave its new siblings unflagged, so their views would
    // still count in brand-scoped stats.
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ markedIrrelevantAt: new Date("2026-06-01T00:00:00Z") }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("still adds an UNFLAGGED post (markedIrrelevantAt explicitly null)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ markedIrrelevantAt: null }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(201);
    expect(mocks.txClient.unifiedVideoLink.create).toHaveBeenCalled();
  });

  it("returns 400 when the TARGET GROUP already has a flagged member (no mixed groups)", async () => {
    // Mirror image of the flagged-incoming guard: a clean post joining a
    // disowned group would leave a MIXED group whose unflagged platforms
    // keep counting in brand-scoped stats.
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({
        members: [
          {
            linkId: "lk-ig",
            postId: "pp-ig",
            platform: "INSTAGRAM",
            campaignId: BRAND_CAMPAIGN_ID,
            markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
          },
          {
            linkId: "lk-tt",
            postId: "pp-tt",
            platform: "TIKTOK",
            campaignId: BRAND_CAMPAIGN_ID,
          },
        ],
      }),
    );
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ markedIrrelevantAt: null }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 400 when a flag lands UNDER the group lock (concurrent mark race)", async () => {
    // Pre-checks saw a clean group + clean incoming post; the in-tx re-check
    // (after the FOR UPDATE lock) sees a flag a concurrent mark-irrelevant
    // committed — the add must abort instead of building a mixed group.
    mocks.txClient.platformPost.findMany.mockResolvedValue([{ id: "pp-ig" }]);
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
  });

  it("returns 400 when the incoming FACEBOOK post is marked irrelevant (gating covers FB)", async () => {
    // Facebook is matchable now, so the irrelevant gate must hold for FB
    // posts exactly like the other platforms.
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({
        platform: "FACEBOOK",
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
      }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-fb" }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 400 when the group's FACEBOOK member is flagged (no mixed groups)", async () => {
    // A clean YouTube post may not join a group whose FACEBOOK member was
    // marked irrelevant — same mixed-group guard, FB member edition.
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({
        members: [
          { linkId: "lk-ig", postId: "pp-ig", platform: "INSTAGRAM", campaignId: BRAND_CAMPAIGN_ID },
          {
            linkId: "lk-fb",
            postId: "pp-fb",
            platform: "FACEBOOK",
            campaignId: BRAND_CAMPAIGN_ID,
            markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
          },
        ],
      }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 400 when a FACEBOOK flag lands UNDER the group lock (in-tx re-check covers FB)", async () => {
    // The incoming FACEBOOK post is clean at pre-check time; a concurrent
    // mark-irrelevant commits before the in-tx re-read — the add must abort.
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      incomingPost({ platform: "FACEBOOK" }),
    );
    mocks.txClient.platformPost.findMany.mockResolvedValue([{ id: "pp-fb" }]);
    const res = await POST(makeReq({ platformPostId: "pp-fb" }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
  });

  it("returns 409 when the post is claimed concurrently (in-tx re-check)", async () => {
    mocks.txClient.unifiedVideoLink.findUnique.mockResolvedValue({ id: "lk-x" });
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(409);
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
  });

  it("returns 409 when a concurrent link filled the platform slot (in-tx re-check)", async () => {
    mocks.txClient.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-ig", platformPost: { platform: "INSTAGRAM" } },
      { platformPostId: "pp-tt", platformPost: { platform: "TIKTOK" } },
      { platformPostId: "pp-yt2", platformPost: { platform: "YOUTUBE" } },
    ]);
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(409);
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
  });

  it("takes a FOR UPDATE row lock on the group BEFORE the in-tx re-checks", async () => {
    const order: string[] = [];
    mocks.txClient.$queryRaw.mockImplementation(async () => {
      order.push("lock");
      return [{ id: GROUP_ID }];
    });
    mocks.txClient.unifiedVideoLink.findMany.mockImplementation(async () => {
      order.push("recheck");
      return [
        { platformPostId: "pp-ig", platformPost: { platform: "INSTAGRAM" } },
        { platformPostId: "pp-tt", platformPost: { platform: "TIKTOK" } },
      ];
    });
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(201);
    // Call shape: a tagged-template $queryRaw whose SQL locks THIS group row.
    const [strings, ...values] = mocks.txClient.$queryRaw.mock.calls[0];
    const sql = (strings as readonly string[]).join("?");
    expect(sql).toContain('FROM "UnifiedVideo"');
    expect(sql).toContain("FOR UPDATE");
    expect(values).toContain(GROUP_ID);
    // ...and it runs BEFORE the invariant re-checks it serializes.
    expect(order[0]).toBe("lock");
  });

  it("returns 404 when the group dissolved before the lock was acquired", async () => {
    mocks.txClient.$queryRaw.mockResolvedValue([]);
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(404);
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
    expect(mocks.txClient.matchExclusion.deleteMany).not.toHaveBeenCalled();
  });

  it("maps a lost P2002 race on platformPostId to 409, never a 500", async () => {
    mocks.txClient.unifiedVideoLink.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("This post is already linked to a group");
  });

  it("rethrows non-P2002 transaction errors (no blanket 409)", async () => {
    mocks.txClient.unifiedVideoLink.create.mockRejectedValue(
      Object.assign(new Error("FK violation"), { code: "P2003" }),
    );
    await expect(
      POST(makeReq({ platformPostId: "pp-yt" }), params()),
    ).rejects.toThrow("FK violation");
  });
});

describe("POST .../matching/[groupId]/link — behaviour", () => {
  it("creates a manualOverride link in the group", async () => {
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(201);
    expect(mocks.txClient.unifiedVideoLink.create).toHaveBeenCalledWith({
      data: {
        unifiedVideoId: GROUP_ID,
        platformPostId: "pp-yt",
        manualOverride: true,
      },
    });
  });

  it("clears exclusions vs EVERY current member under the CREATOR's userId", async () => {
    const res = await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(res.status).toBe(201);
    const arg = mocks.txClient.matchExclusion.deleteMany.mock.calls[0][0];
    expect(arg.where.userId).toBe(CREATOR_ID);
    // Canonical sorted pairs: (pp-yt vs pp-ig) and (pp-yt vs pp-tt).
    expect(arg.where.OR).toContainEqual({
      platformPostIdA: "pp-ig",
      platformPostIdB: "pp-yt",
    });
    expect(arg.where.OR).toContainEqual({
      platformPostIdA: "pp-tt",
      platformPostIdB: "pp-yt",
    });
  });

  it("never deletes exclusions when the add is rejected", async () => {
    mocks.txClient.unifiedVideoLink.findUnique.mockResolvedValue({ id: "lk-x" });
    await POST(makeReq({ platformPostId: "pp-yt" }), params());
    expect(mocks.txClient.matchExclusion.deleteMany).not.toHaveBeenCalled();
  });
});
