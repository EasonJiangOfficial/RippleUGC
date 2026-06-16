/**
 * Tests for POST /api/brand/creators/[id]/matching/create — brand-side manual
 * group creation (mirror of POST /api/unified-videos/create with BRAND authz).
 *
 * Authz focus:
 *  - 401 unauthenticated; 403 a signed-in user with no brand affiliation;
 *  - 403 a COMMUNITY org (metrics-only — must never mutate creator matches);
 *  - 404 when the target creator is NOT a member of the caller's brand (a
 *    brand can never touch another brand's creator);
 *  - 404 when a post belongs to a different creator, or lives on a campaign
 *    that is NOT the brand's campaign (e.g. the creator's own creator-only
 *    campaign) — rejected exactly like a nonexistent post (no existence leak).
 *
 * Behaviour focus (must mirror the creator route):
 *  - 2-4 posts, one per platform (IG / TikTok / YouTube / Facebook), none
 *    already linked, 409 on concurrent claims caught by the in-transaction
 *    re-check;
 *  - the created UnifiedVideo is owned by the CREATOR (userId = creator id),
 *    links are manualOverride=true;
 *  - MatchExclusion rows between the grouped posts are DELETED under the
 *    CREATOR's userId (the id the per-creator auto-matcher honors); unrelated
 *    exclusions survive.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// All four Platform enum values are matchable — FACEBOOK joins groups like
// any other platform (see the dedicated tests below pinning the acceptance).
type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

interface PostRow {
  id: string;
  platform: Platform;
  userId: string;
  campaignId: string | null;
  linked: boolean;
  /** "Mark Irrelevant" flag — a flagged post can't join a NEW manual match. */
  markedIrrelevantAt?: Date | null;
}

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const BRAND_CAMPAIGN_ID = "brand-camp-1";

const store = vi.hoisted(() => ({
  posts: [] as {
    id: string;
    platform: string;
    userId: string;
    campaignId: string | null;
    linked: boolean;
    markedIrrelevantAt?: Date | null;
  }[],
  // null → unauthenticated; role "BRAND" → owner; otherwise the
  // BrandTeamMember findMany lookup decides (teamRows).
  sessionUser: null as { id: string; role: string } | null,
  teamRows: [] as { brandId: string; role: string }[],
  // The org sub-type the guard re-reads from the DB (COMMUNITY → 403).
  orgType: "BRAND" as string,
  isMember: true,
  rateAllowed: true,
  // Ids whose irrelevant flag lands ONLY at transaction time — simulates a
  // concurrent mark-irrelevant committing between the pre-check and the
  // in-tx FOR UPDATE re-read (Bugbot race fix).
  flagAtTxIds: [] as string[],
  // Exclusion rows: userId-scoped canonical pairs.
  exclusions: [] as { userId: string; a: string; b: string }[],
  txClaimedPostIds: [] as string[],
  // When true, the in-tx group create trips the platformPostId unique
  // constraint (P2002) — a claim race lost AFTER the in-tx re-check.
  txCreateThrowsP2002: false,
  createdGroups: [] as {
    userId: string;
    postIds: string[];
    manualOverride: boolean[];
  }[],
  seq: 0,
}));

vi.mock("next-auth", () => ({
  getServerSession: async () =>
    store.sessionUser ? { user: store.sessionUser } : null,
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: store.rateAllowed }),
}));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: async () => ({ id: BRAND_CAMPAIGN_ID }),
}));

function keyOf(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * The campaign relation the route now reads (`connectedAccount.campaign.
 * brandId`), derived from the fixture's campaignId. The brand campaign belongs
 * to BRAND_ID; any other non-null campaign is a FOREIGN brand's (rejected with
 * a 404 like a nonexistent post); a null campaign has no relation row (also a
 * 404 — `campaign?.brandId` is undefined, never equal to the brand id).
 */
function campaignFor(campaignId: string | null) {
  if (campaignId === null) return null;
  if (campaignId === BRAND_CAMPAIGN_ID) return { brandId: BRAND_ID };
  return { brandId: "brand-2" };
}

vi.mock("@/lib/prisma", () => {
  const prisma = {
    // requireBrandSession's team-member fallback (deterministic findMany).
    brandTeamMember: {
      findMany: async () =>
        store.teamRows.map((r) => ({ ...r, brand: { orgType: "BRAND" } })),
    },
    // The guard's brand-only re-verification of the org sub-type.
    user: {
      findUnique: async () => ({ orgType: store.orgType }),
    },
    brandMembership: {
      findUnique: async () => (store.isMember ? { id: "m-1" } : null),
    },
    platformPost: {
      findMany: async ({ where }: any) =>
        store.posts
          .filter((p) => where.id.in.includes(p.id))
          .map((p) => ({
            id: p.id,
            platform: p.platform,
            markedIrrelevantAt: p.markedIrrelevantAt ?? null,
            connectedAccount: {
              userId: p.userId,
              campaignId: p.campaignId,
              campaign: campaignFor(p.campaignId),
            },
            unifiedVideoLink: p.linked ? { id: `link-${p.id}` } : null,
          })),
    },
    $transaction: async (fn: any) => {
      const tx = {
        // The FOR UPDATE candidate-row lock + in-tx flag re-check (Bugbot
        // race fix): serve the locked read from the same store so a flag
        // set between the pre-check and the transaction is visible.
        $queryRaw: async (_strings: TemplateStringsArray, ids: string[]) =>
          store.posts
            .filter((p) => ids.includes(p.id))
            .map((p) => ({
              id: p.id,
              markedIrrelevantAt: store.flagAtTxIds.includes(p.id)
                ? new Date("2026-06-10T00:00:00Z")
                : (p.markedIrrelevantAt ?? null),
            })),
        unifiedVideoLink: {
          findMany: async ({ where }: any) =>
            store.txClaimedPostIds
              .filter((id) => where.platformPostId.in.includes(id))
              .map((id) => ({ id: `claimed-${id}` })),
        },
        matchExclusion: {
          deleteMany: async ({ where }: any) => {
            const wanted = new Set(
              (where.OR ?? []).map((o: any) =>
                keyOf(o.platformPostIdA, o.platformPostIdB),
              ),
            );
            const before = store.exclusions.length;
            store.exclusions = store.exclusions.filter(
              (e) => e.userId !== where.userId || !wanted.has(keyOf(e.a, e.b)),
            );
            return { count: before - store.exclusions.length };
          },
        },
        unifiedVideo: {
          create: async ({ data }: any) => {
            if (store.txCreateThrowsP2002) {
              throw Object.assign(new Error("Unique constraint failed"), {
                code: "P2002",
              });
            }
            const id = `uv-${++store.seq}`;
            store.createdGroups.push({
              userId: data.userId,
              postIds: data.links.create.map((l: any) => l.platformPostId),
              manualOverride: data.links.create.map(
                (l: any) => !!l.manualOverride,
              ),
            });
            return { id, links: data.links.create };
          },
        },
      };
      return fn(tx);
    },
  };
  return { prisma };
});

import { POST } from "@/app/api/brand/creators/[id]/matching/create/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/brand/creators/${CREATOR_ID}/matching/create`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}

/** A creator post on the brand's campaign (the happy-path shape). */
function brandPost(id: string, platform: Platform, over: Partial<PostRow> = {}) {
  return {
    id,
    platform,
    userId: CREATOR_ID,
    campaignId: BRAND_CAMPAIGN_ID,
    linked: false,
    ...over,
  };
}

beforeEach(() => {
  store.posts = [];
  store.sessionUser = { id: BRAND_ID, role: "BRAND" };
  store.teamRows = [];
  store.orgType = "BRAND";
  store.isMember = true;
  store.rateAllowed = true;
  store.exclusions = [];
  store.flagAtTxIds = [];
  store.txClaimedPostIds = [];
  store.txCreateThrowsP2002 = false;
  store.createdGroups = [];
  store.seq = 0;
});

describe("POST /api/brand/creators/[id]/matching/create — authz", () => {
  it("returns 401 when unauthenticated", async () => {
    store.sessionUser = null;
    const res = await POST(makeReq({ platformPostIds: ["a", "b"] }), params());
    expect(res.status).toBe(401);
  });

  it("returns 403 for a signed-in user with no brand affiliation", async () => {
    store.sessionUser = { id: "random-user", role: "CREATOR" };
    store.teamRows = [];
    const res = await POST(makeReq({ platformPostIds: ["a", "b"] }), params());
    expect(res.status).toBe(403);
  });

  it("returns 403 for a COMMUNITY org (metrics-only — no match mutations)", async () => {
    store.orgType = "COMMUNITY";
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(403);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 404 when the creator is not a member of the caller's brand", async () => {
    store.isMember = false;
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(404);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("allows a brand TEAM MANAGER (not just the owner)", async () => {
    store.sessionUser = { id: "manager-1", role: "CREATOR" };
    store.teamRows = [{ brandId: BRAND_ID, role: "MANAGER" }];
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(201);
  });

  it("returns 429 when rate-limited", async () => {
    store.rateAllowed = false;
    const res = await POST(makeReq({ platformPostIds: ["a", "b"] }), params());
    expect(res.status).toBe(429);
  });

  it("returns 404 when a post belongs to a DIFFERENT creator", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK", { userId: "creator-2" }),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(404);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 404 when a post is on the creator's own NON-brand campaign", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK", { campaignId: "creator-own-campaign" }),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(404);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 404 when a post has a NULL campaign (unattached account)", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK", { campaignId: null }),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(404);
  });
});

describe("POST /api/brand/creators/[id]/matching/create — validation", () => {
  it("rejects a single post (min 2 required)", async () => {
    const res = await POST(makeReq({ platformPostIds: ["ig"] }), params());
    expect(res.status).toBe(400);
  });

  it("rejects 5 posts (max 4 — one per platform)", async () => {
    const res = await POST(
      makeReq({ platformPostIds: ["a", "b", "c", "d", "e"] }),
      params(),
    );
    expect(res.status).toBe(400);
  });

  it("rejects duplicate post ids", async () => {
    const res = await POST(makeReq({ platformPostIds: ["ig", "ig"] }), params());
    expect(res.status).toBe(400);
  });

  it("returns 404 when a requested post does not exist", async () => {
    store.posts = [brandPost("ig", "INSTAGRAM")];
    const res = await POST(
      makeReq({ platformPostIds: ["ig", "missing"] }),
      params(),
    );
    expect(res.status).toBe(404);
  });

  it("returns 400 when two posts share a platform", async () => {
    store.posts = [
      brandPost("tt1", "TIKTOK"),
      brandPost("tt2", "TIKTOK"),
    ];
    const res = await POST(
      makeReq({ platformPostIds: ["tt1", "tt2"] }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(store.createdGroups).toHaveLength(0);
  });

  // INVERTED PIN: this used to assert "FACEBOOK → 400 not matchable".
  // Facebook is now a full matchable platform — the same request SUCCEEDS.
  it("accepts a FACEBOOK post in a brand-created group (FB is matchable)", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("fb", "FACEBOOK"),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "fb"] }), params());
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["fb", "ig"]);
  });

  it("creates a 4-post group spanning all four platforms", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
      brandPost("yt", "YOUTUBE"),
      brandPost("fb", "FACEBOOK"),
    ];
    const res = await POST(
      makeReq({ platformPostIds: ["ig", "tt", "yt", "fb"] }),
      params(),
    );
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    expect(store.createdGroups[0].userId).toBe(CREATOR_ID);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["fb", "ig", "tt", "yt"]);
    expect(store.createdGroups[0].manualOverride).toEqual([true, true, true, true]);
  });

  it("returns 400 when a request holds two FACEBOOK posts (one per platform)", async () => {
    store.posts = [
      brandPost("fb1", "FACEBOOK"),
      brandPost("fb2", "FACEBOOK"),
    ];
    const res = await POST(
      makeReq({ platformPostIds: ["fb1", "fb2"] }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 409 when a post is already linked to a group", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM", { linked: true }),
      brandPost("tt", "TIKTOK"),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 400 when a requested post is marked irrelevant (flag ≠ unmatch)", async () => {
    // A brand-disowned ("Mark Irrelevant") post can't be pulled into a NEW
    // manual match — undo the flag first. Existing groups keep their links.
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK", {
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
      }),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 400 when the flag lands UNDER the lock (concurrent mark race)", async () => {
    // Pre-checks see clean posts; the in-tx FOR UPDATE re-read sees the flag
    // a concurrent mark-irrelevant just committed — the create must abort.
    store.posts = [brandPost("ig", "INSTAGRAM"), brandPost("tt", "TIKTOK")];
    store.flagAtTxIds = ["tt"];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 400 when a FACEBOOK post is marked irrelevant (gating covers FB)", async () => {
    // Facebook is matchable now, so the irrelevant gate must hold for FB
    // members exactly like the other platforms.
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("fb", "FACEBOOK", {
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
      }),
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "fb"] }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(store.createdGroups).toHaveLength(0);
  });

  it("returns 400 when a FACEBOOK flag lands UNDER the lock (in-tx re-check covers FB)", async () => {
    store.posts = [brandPost("ig", "INSTAGRAM"), brandPost("fb", "FACEBOOK")];
    store.flagAtTxIds = ["fb"];
    const res = await POST(makeReq({ platformPostIds: ["ig", "fb"] }), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("irrelevant");
    expect(store.createdGroups).toHaveLength(0);
  });
});

describe("POST /api/brand/creators/[id]/matching/create — behaviour", () => {
  it("creates a CREATOR-owned group with manualOverride links", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
      brandPost("yt", "YOUTUBE"),
    ];
    const res = await POST(
      makeReq({ platformPostIds: ["ig", "tt", "yt"] }),
      params(),
    );
    expect(res.status).toBe(201);
    expect(store.createdGroups).toHaveLength(1);
    // The group belongs to the CREATOR — never the brand.
    expect(store.createdGroups[0].userId).toBe(CREATOR_ID);
    expect(store.createdGroups[0].postIds.sort()).toEqual(["ig", "tt", "yt"]);
    expect(store.createdGroups[0].manualOverride).toEqual([true, true, true]);
  });

  it("clears prior unmatch exclusions under the CREATOR's userId", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
    ];
    // The creator (or brand) once unmatched this pair — exclusion under the
    // creator's id, which is what the per-creator auto-matcher honors.
    store.exclusions = [{ userId: CREATOR_ID, a: "ig", b: "tt" }];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(201);
    expect(store.exclusions).toHaveLength(0);
  });

  it("leaves unrelated and foreign-user exclusions intact", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
    ];
    store.exclusions = [
      // Same pair but a DIFFERENT user's exclusion — untouched.
      { userId: "creator-2", a: "ig", b: "tt" },
      // Same creator but a pair not fully inside the request — untouched.
      { userId: CREATOR_ID, a: "ig", b: "other-post" },
    ];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(201);
    expect(store.exclusions).toEqual([
      { userId: "creator-2", a: "ig", b: "tt" },
      { userId: CREATOR_ID, a: "ig", b: "other-post" },
    ]);
  });

  it("returns 409 when a post is claimed concurrently (in-tx re-check)", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
    ];
    store.txClaimedPostIds = ["tt"];
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(409);
    expect(store.createdGroups).toHaveLength(0);
  });

  it("maps a lost P2002 race on platformPostId to 409, never a 500", async () => {
    store.posts = [
      brandPost("ig", "INSTAGRAM"),
      brandPost("tt", "TIKTOK"),
    ];
    // The in-tx re-check sees nothing, but a concurrent claim commits between
    // the re-check and the insert — the unique constraint is the final arbiter.
    store.txCreateThrowsP2002 = true;
    const res = await POST(makeReq({ platformPostIds: ["ig", "tt"] }), params());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("One or more posts are already linked to a group");
    expect(store.createdGroups).toHaveLength(0);
  });
});
