/**
 * Tests for POST /api/unified-videos/[id]/link — adding a post to a group.
 *
 * REGRESSION: this route used to add a post with no platform check, so a
 * 2nd TikTok could be added to a group that already had one, breaking the
 * one-post-per-platform invariant. It must reject platform collisions and
 * never let a group exceed 4 posts (IG / TikTok / YouTube / Facebook).
 *
 * A deliberate manual add is NOT blocked by a prior manual-unmatch
 * MatchExclusion — the user explicitly changed their mind. Instead, the
 * link transaction DELETES any MatchExclusion rows between the added post
 * and the group's members, so the auto-matchers stop keeping them apart.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// All four Platform enum values are matchable — FACEBOOK joins groups like
// any other platform (see the dedicated tests below pinning the acceptance).
type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

interface UvRow {
  id: string;
  userId: string;
  linkPlatforms: Platform[];
  // Post ids of the group's links, parallel to linkPlatforms. Lets a test
  // assert MatchExclusion lookups against concrete member ids.
  linkPostIds?: string[];
  /** Deal of each link's account, parallel to linkPlatforms (default camp-1). */
  linkCampaigns?: (string | null)[];
}
interface PostRow {
  id: string;
  platform: Platform;
  userId: string;
  linked: boolean;
  /** "Mark Irrelevant" stamp (brand lens) — drives group-wide propagation. */
  markedIrrelevantAt?: Date | null;
  markedIrrelevantBy?: string | null;
  /** Manual payout override + its attribution — drives the brand-lock guard. */
  manualEarningsOverride?: number | null;
  overrideSource?: string | null;
  /** Brand adjustment note — distinguishes distinct brand decisions (F2). */
  overrideReason?: string | null;
  /** Creator "exclude from earnings" flag — a dirty-sibling lever. */
  excludeFromEarnings?: boolean;
  /** Deal of the post's account (default camp-1; null = no deal). */
  campaignId?: string | null;
}

const store = vi.hoisted(() => ({
  uvs: [] as UvRow[],
  posts: [] as PostRow[],
  sessionUserId: "user-1" as string | null,
  createdLinks: [] as { unifiedVideoId: string; platformPostId: string }[],
  // Canonical-sorted excluded pairs ("a:b"). A deliberate manual add CLEARS
  // any of these between the added post and the group's members, instead of
  // being blocked by them.
  exclusions: [] as { a: string; b: string }[],
  /** Captured irrelevant-flag propagation writes (tx platformPost.updateMany). */
  flagWrites: [] as { where: unknown; data: unknown }[],
  /** Simulates a concurrent unmatch dissolving the group before the lock. */
  dissolveAtLock: false,
  /** Fires when the group lock is taken — a concurrent add committing first. */
  onLock: null as (() => void) | null,
}));

const dealOf = (v: string | null | undefined) => (v === undefined ? "camp-1" : v);

function keyOf(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if (!store.sessionUserId) {
      return {
        session: null,
        userId: null,
        error: new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        }),
      };
    }
    return { session: {}, userId: store.sessionUserId, error: null };
  },
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    unifiedVideo: {
      findUnique: async ({ where }: any) => {
        const uv = store.uvs.find((u) => u.id === where.id);
        if (!uv) return null;
        return {
          id: uv.id,
          userId: uv.userId,
          links: uv.linkPlatforms.map((p, i) => ({
            id: `l-${uv.id}-${i}`,
            // The manual-link + exclusion checks read each link's
            // platformPostId — default to a stable synthetic id.
            platformPostId: uv.linkPostIds?.[i] ?? `member-${uv.id}-${i}`,
            // Audit P0-2: the manual-link route reads each link's deal from
            // its connectedAccount. Fixtures default to deal "camp-1".
            platformPost: {
              platform: p,
              connectedAccount: { campaignId: dealOf(uv.linkCampaigns?.[i]) },
            },
          })),
        };
      },
    },
    platformPost: {
      findUnique: async ({ where }: any) => {
        const p = store.posts.find((x) => x.id === where.id);
        return p
          ? {
              id: p.id,
              platform: p.platform,
              connectedAccount: {
                userId: p.userId,
                campaignId: dealOf(p.campaignId),
              },
            }
          : null;
      },
    },
    unifiedVideoLink: {
      findUnique: async ({ where }: any) => {
        const p = store.posts.find((x) => x.id === where.platformPostId);
        return p?.linked ? { id: `existing-${p.id}` } : null;
      },
      // The transactional re-check loads the group's CURRENT links.
      findMany: async ({ where }: any) => {
        const uv = store.uvs.find((u) => u.id === where.unifiedVideoId);
        if (!uv) return [];
        return uv.linkPlatforms.map((p, i) => ({
          platformPostId: uv.linkPostIds?.[i] ?? `member-${uv.id}-${i}`,
          platformPost: {
            platform: p,
            connectedAccount: { campaignId: dealOf(uv.linkCampaigns?.[i]) },
          },
        }));
      },
      create: async ({ data }: any) => {
        store.createdLinks.push({
          unifiedVideoId: data.unifiedVideoId,
          platformPostId: data.platformPostId,
        });
        return { id: "new-link", ...data };
      },
    },
    matchExclusion: {
      // The link transaction CLEARS exclusions between the added post and
      // the group's members — remove every stored exclusion whose canonical
      // pair matches one of the OR clauses.
      deleteMany: async ({ where }: any) => {
        const wanted = new Set(
          (where.OR ?? []).map((o: any) =>
            keyOf(o.platformPostIdA, o.platformPostIdB),
          ),
        );
        const before = store.exclusions.length;
        store.exclusions = store.exclusions.filter(
          (e) => !wanted.has(keyOf(e.a, e.b)),
        );
        return { count: before - store.exclusions.length };
      },
    },
  };
  // The route runs its final invariant re-check + link insert inside a
  // callback transaction. tx exposes the same surface the route touches.
  (prisma as any).$transaction = async (fn: any) =>
    fn({
      // The FOR UPDATE group lock — found unless the group vanished (or a
      // test simulates a concurrent dissolve via dissolveAtLock).
      $queryRaw: async (_s: TemplateStringsArray, gid: string) => {
        if (store.uvs.some((u) => u.id === gid)) store.onLock?.();
        return !store.dissolveAtLock && store.uvs.some((u) => u.id === gid)
          ? [{ id: gid }]
          : [];
      },
      unifiedVideoLink: {
        findMany: prisma.unifiedVideoLink.findMany,
        findUnique: prisma.unifiedVideoLink.findUnique,
        create: prisma.unifiedVideoLink.create,
      },
      matchExclusion: { deleteMany: prisma.matchExclusion.deleteMany },
      // The irrelevant-flag propagation reads the earliest stamp among the
      // group + newcomer, then stamps the still-clean rows.
      platformPost: {
        // Money-safety guard re-reads member pay flags UNDER the group lock.
        findMany: async ({ where }: any) =>
          store.posts
            .filter((x) => where.id.in.includes(x.id))
            .map((x) => ({
              manualEarningsOverride: x.manualEarningsOverride ?? null,
              overrideSource: x.overrideSource ?? null,
              overrideReason: x.overrideReason ?? null,
              markedIrrelevantAt: x.markedIrrelevantAt ?? null,
              excludeFromEarnings: x.excludeFromEarnings ?? false,
            })),
        findFirst: async ({ where }: any) => {
          const flagged = store.posts
            .filter(
              (x) =>
                where.id.in.includes(x.id) && x.markedIrrelevantAt != null,
            )
            .sort(
              (a, b) =>
                a.markedIrrelevantAt!.getTime() -
                b.markedIrrelevantAt!.getTime(),
            );
          return flagged.length > 0
            ? {
                markedIrrelevantAt: flagged[0].markedIrrelevantAt,
                markedIrrelevantBy: flagged[0].markedIrrelevantBy ?? null,
              }
            : null;
        },
        updateMany: async ({ where, data }: any) => {
          store.flagWrites.push({ where, data });
          return { count: where.id.in.length };
        },
      },
    });
  return { prisma };
});

import { POST } from "@/app/api/unified-videos/[id]/link/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/unified-videos/x/link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function resetStore() {
  store.uvs = [];
  store.posts = [];
  store.sessionUserId = "user-1";
  store.createdLinks = [];
  store.exclusions = [];
  store.flagWrites = [];
  store.dissolveAtLock = false;
  store.onLock = null;
}

beforeEach(resetStore);

describe("POST /api/unified-videos/[id]/link", () => {
  it("returns 401 with no session", async () => {
    store.sessionUserId = null;
    const res = await POST(makeReq({ platformPostId: "p1" }), ctx("uv1"));
    expect(res.status).toBe(401);
  });

  it("returns 404 when the group does not exist", async () => {
    const res = await POST(makeReq({ platformPostId: "p1" }), ctx("missing"));
    expect(res.status).toBe(404);
  });

  it("returns 404 when the group belongs to another user", async () => {
    store.uvs = [{ id: "uv1", userId: "user-2", linkPlatforms: ["INSTAGRAM"] }];
    store.posts = [{ id: "p1", platform: "TIKTOK", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "p1" }), ctx("uv1"));
    expect(res.status).toBe(404);
  });

  it("adds a YouTube post to an existing IG+TikTok group (3rd platform)", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK"] }];
    store.posts = [{ id: "yt", platform: "YOUTUBE", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "yt" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([{ unifiedVideoId: "uv1", platformPostId: "yt" }]);
  });

  it("returns 409 when the group already has a post from that platform", async () => {
    // Group already has a TikTok post; adding a 2nd TikTok must be rejected.
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK"] }];
    store.posts = [{ id: "tt2", platform: "TIKTOK", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "tt2" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("returns 409 when the group is already full (4 posts)", async () => {
    // A healthy full group spans all 4 matchable platforms, so any incoming
    // post trips the one-per-platform 409 first. Isolate the max-4 gate with
    // a (corrupt) duplicate-platform group whose 4 members leave YOUTUBE free.
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "INSTAGRAM", "TIKTOK", "FACEBOOK"] },
    ];
    store.posts = [{ id: "x", platform: "YOUTUBE", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "x" }), ctx("uv1"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("A unified video can hold at most 4 posts");
    expect(store.createdLinks).toHaveLength(0);
  });

  // INVERTED PIN: this used to assert "FACEBOOK → 400 not matchable".
  // Facebook is now a full matchable platform — the same add must SUCCEED.
  it("adds a FACEBOOK post to an existing IG+TikTok group (FB is matchable)", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK"] }];
    store.posts = [{ id: "fb", platform: "FACEBOOK", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "fb" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([{ unifiedVideoId: "uv1", platformPostId: "fb" }]);
  });

  it("adds a FACEBOOK post as the 4th platform of an IG+TikTok+YouTube group", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"] },
    ];
    store.posts = [{ id: "fb", platform: "FACEBOOK", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "fb" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([{ unifiedVideoId: "uv1", platformPostId: "fb" }]);
  });

  it("returns 409 for a 2nd FACEBOOK post (one per platform applies to FB too)", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "FACEBOOK"] },
    ];
    store.posts = [{ id: "fb2", platform: "FACEBOOK", userId: "user-1", linked: false }];
    const res = await POST(makeReq({ platformPostId: "fb2" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("returns 409 when the post is already linked elsewhere", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"] }];
    store.posts = [{ id: "tt", platform: "TIKTOK", userId: "user-1", linked: true }];
    const res = await POST(makeReq({ platformPostId: "tt" }), ctx("uv1"));
    expect(res.status).toBe(409);
  });

  it("returns 404 when the post belongs to another user", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"] }];
    store.posts = [{ id: "tt", platform: "TIKTOK", userId: "user-2", linked: false }];
    const res = await POST(makeReq({ platformPostId: "tt" }), ctx("uv1"));
    expect(res.status).toBe(404);
  });

  it("re-adds a post that was manually unmatched and clears the exclusions", async () => {
    // IG+TikTok group; member ids ig1/tt1. The user previously removed a
    // YouTube post yt1 from this group → MatchExclusion yt1↔ig1, yt1↔tt1.
    // Re-adding yt1 via the missing-platform picker is a deliberate action:
    // it must SUCCEED and DELETE both exclusions so the auto-matchers stop
    // keeping yt1 apart from this group.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM", "TIKTOK"],
        linkPostIds: ["ig1", "tt1"],
      },
    ];
    store.posts = [
      { id: "yt1", platform: "YOUTUBE", userId: "user-1", linked: false },
    ];
    // Canonically sorted: "ig1" < "yt1", "tt1" < "yt1".
    store.exclusions = [
      { a: "ig1", b: "yt1" },
      { a: "tt1", b: "yt1" },
    ];
    const res = await POST(makeReq({ platformPostId: "yt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([
      { unifiedVideoId: "uv1", platformPostId: "yt1" },
    ]);
    // Both yt1↔member exclusions are gone.
    expect(store.exclusions).toHaveLength(0);
  });

  it("does NOT clear exclusions when the add is rejected (platform collision)", async () => {
    // The group already has a TikTok post, so adding a 2nd TikTok is
    // rejected. The exclusion cleanup runs only AFTER the invariant
    // re-checks pass — a rejected add must leave every exclusion intact.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM", "TIKTOK"],
        linkPostIds: ["ig1", "tt1"],
      },
    ];
    store.posts = [
      { id: "tt2", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    store.exclusions = [
      { a: "ig1", b: "tt2" },
      { a: "tt1", b: "tt2" },
    ];
    const res = await POST(makeReq({ platformPostId: "tt2" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
    // No link was created — the exclusions must be untouched.
    expect(store.exclusions).toEqual([
      { a: "ig1", b: "tt2" },
      { a: "tt1", b: "tt2" },
    ]);
  });

  it("leaves an UNRELATED exclusion intact when adding a post", async () => {
    // Same group, but the only exclusion is against an UNRELATED post — it
    // does not involve the added post and a member, so it must survive.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM", "TIKTOK"],
        linkPostIds: ["ig1", "tt1"],
      },
    ];
    store.posts = [
      { id: "yt1", platform: "YOUTUBE", userId: "user-1", linked: false },
    ];
    store.exclusions = [{ a: "other1", b: "other2" }];
    const res = await POST(makeReq({ platformPostId: "yt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([
      { unifiedVideoId: "uv1", platformPostId: "yt1" },
    ]);
    // other1↔other2 was untouched.
    expect(store.exclusions).toEqual([{ a: "other1", b: "other2" }]);
  });
});

describe("POST /api/unified-videos/[id]/link — exact-bucket rule (lib/matching/deal-rule.ts)", () => {
  // One deal, or all no deal. A deal + no deal, or two deals, is refused.
  it("returns 409 for a NO-DEAL post into a deal group", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"] }];
    store.posts = [{ id: "tt", platform: "TIKTOK", userId: "user-1", linked: false, campaignId: null }];
    const res = await POST(makeReq({ platformPostId: "tt" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("returns 409 for a deal post into an all-no-deal group", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK"], linkCampaigns: [null, null] }];
    store.posts = [{ id: "yt", platform: "YOUTUBE", userId: "user-1", linked: false, campaignId: "camp-2" }];
    const res = await POST(makeReq({ platformPostId: "yt" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("adds a no-deal post into an all-no-deal group (201)", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK"], linkCampaigns: [null, null] }];
    store.posts = [{ id: "yt", platform: "YOUTUBE", userId: "user-1", linked: false, campaignId: null }];
    const res = await POST(makeReq({ platformPostId: "yt" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([{ unifiedVideoId: "uv1", platformPostId: "yt" }]);
  });

  it("returns 409 for a post on a DIFFERENT deal than the group", async () => {
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"] }];
    store.posts = [{ id: "tt", platform: "TIKTOK", userId: "user-1", linked: false, campaignId: "camp-2" }];
    const res = await POST(makeReq({ platformPostId: "tt" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("returns 409 when the group's FIRST link matches but a later one is another bucket", async () => {
    // The old check read only links[0]; every member counts now.
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM", "TIKTOK"], linkCampaigns: [null, "camp-1"] }];
    store.posts = [{ id: "yt", platform: "YOUTUBE", userId: "user-1", linked: false, campaignId: null }];
    const res = await POST(makeReq({ platformPostId: "yt" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("returns 409 when a concurrent add put ANOTHER bucket's post in the group before our lock", async () => {
    // Pre-read: an all-no-deal group, so a no-deal post looks fine. At the
    // lock a camp-1 post has joined — the under-lock re-check must refuse.
    store.uvs = [{ id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"], linkCampaigns: [null] }];
    store.posts = [{ id: "yt", platform: "YOUTUBE", userId: "user-1", linked: false, campaignId: null }];
    store.onLock = () => {
      store.uvs[0].linkPlatforms = ["INSTAGRAM", "TIKTOK"];
      store.uvs[0].linkCampaigns = [null, "camp-1"];
    };
    const res = await POST(makeReq({ platformPostId: "yt" }), ctx("uv1"));
    expect(res.status).toBe(409);
    expect(store.createdLinks).toHaveLength(0);
  });
});

describe("POST /api/unified-videos/[id]/link — dissolved group under the lock", () => {
  it("returns 404 (not 409) when the group vanished before the FOR UPDATE lock", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"], linkPostIds: ["ig1"] },
    ];
    store.posts = [
      { id: "ig1", platform: "INSTAGRAM", userId: "user-1", linked: true },
      { id: "tt1", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    // The pre-checks see the group; it dissolves before the in-tx lock.
    store.dissolveAtLock = true;
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(404);
    expect(store.createdLinks).toHaveLength(0);
  });
});

describe("POST /api/unified-videos/[id]/link — Mark Irrelevant propagation", () => {
  // The flag is GROUP-WIDE (brand lens). Creators can't see it, so the
  // creator route never blocks (unlike the brand matching routes' 400) —
  // joining propagates the earliest stamp so brand-scoped stats can never
  // see a mixed group.
  it("a clean post joining a group with a FLAGGED member inherits the flag (201, no block)", async () => {
    const at = new Date("2026-06-01T00:00:00Z");
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM"],
        linkPostIds: ["ig1"],
      },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        markedIrrelevantAt: at,
        markedIrrelevantBy: "brand-1",
      },
      { id: "tt1", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.flagWrites).toHaveLength(1);
    expect(store.flagWrites[0]).toMatchObject({
      where: { id: { in: ["tt1", "ig1"] }, markedIrrelevantAt: null },
      data: { markedIrrelevantAt: at, markedIrrelevantBy: "brand-1" },
    });
  });

  it("a FLAGGED post joining a clean group spreads its flag to the members", async () => {
    const at = new Date("2026-06-02T00:00:00Z");
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM"],
        linkPostIds: ["ig1"],
      },
    ];
    store.posts = [
      { id: "ig1", platform: "INSTAGRAM", userId: "user-1", linked: true },
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        markedIrrelevantAt: at,
        markedIrrelevantBy: "brand-1",
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.flagWrites).toHaveLength(1);
    expect(store.flagWrites[0]).toMatchObject({
      data: { markedIrrelevantAt: at, markedIrrelevantBy: "brand-1" },
    });
  });

  it("clean + clean → no flag writes", async () => {
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM"],
        linkPostIds: ["ig1"],
      },
    ];
    store.posts = [
      { id: "ig1", platform: "INSTAGRAM", userId: "user-1", linked: true },
      { id: "tt1", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.flagWrites).toHaveLength(0);
  });
});

describe("POST /api/unified-videos/[id]/link — brand-lock money-safety guard", () => {
  // Same `.some()` erase as the create route, via the LINK operation: adding a
  // dirty post to a brand-locked group (or a brand-locked post to a dirty
  // group) would zero/shadow the brand's payout through the spread. Refuse it.

  it("EXPLOIT: adding a marked-irrelevant post to a brand-locked group → 403, no link, no flag write", async () => {
    const at = new Date("2026-06-01T00:00:00Z");
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM"],
        linkPostIds: ["ig1"],
      },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
      },
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        markedIrrelevantAt: at,
        markedIrrelevantBy: "user-1",
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe(
      "Your brand set this payout amount. Ask them to change it.",
    );
    expect(store.createdLinks).toHaveLength(0);
    expect(store.flagWrites).toHaveLength(0);
  });

  it("blocks adding a brand-locked post to a group that holds a dirty (irrelevant) member → 403", async () => {
    const at = new Date("2026-06-01T00:00:00Z");
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM"],
        linkPostIds: ["ig1"],
      },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        markedIrrelevantAt: at,
        markedIrrelevantBy: "user-1",
      },
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(403);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("blocks adding a SELF-override post to a brand-locked group → 403", async () => {
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM"],
        linkPostIds: ["ig1"],
      },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
      },
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        manualEarningsOverride: 5,
        overrideSource: "SELF",
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(403);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("ALLOWS adding a CLEAN repost to a brand-locked group → 201", async () => {
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        linkPlatforms: ["INSTAGRAM"],
        linkPostIds: ["ig1"],
      },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
      },
      { id: "tt1", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([
      { unifiedVideoId: "uv1", platformPostId: "tt1" },
    ]);
    expect(store.flagWrites).toHaveLength(0);
  });

  // ── F2: two DISTINCT brand decisions must never merge into one group. ──

  it("F2: blocks grouping two BRAND posts with DIFFERENT amounts → 403, no link", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"], linkPostIds: ["ig1"] },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
        overrideReason: "deal A",
      },
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        manualEarningsOverride: 99, // a DIFFERENT brand decision
        overrideSource: "BRAND",
        overrideReason: "deal B",
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(403);
    expect(store.createdLinks).toHaveLength(0);
    expect(store.flagWrites).toHaveLength(0);
  });

  it("F2: blocks grouping two BRAND posts with the SAME amount but DIFFERENT reasons → 403", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"], linkPostIds: ["ig1"] },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
        overrideReason: "March promo",
      },
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
        overrideReason: "April promo", // same $ but a different decision
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(403);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("F2: ALLOWS grouping two BRAND replicas of ONE decision (identical amount + reason) → 201", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"], linkPostIds: ["ig1"] },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
        overrideReason: "same deal",
      },
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
        overrideReason: "same deal",
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([
      { unifiedVideoId: "uv1", platformPostId: "tt1" },
    ]);
  });

  // ── F3c: the incoming post is re-read FRESH under its OWN row lock, so a
  // concurrent creator exclude / mark that commits AFTER the clean pre-read (the
  // mock's pre-read findUnique surfaces no pay flags = clean) still blocks the
  // add. The pre-transaction snapshot is never trusted. ──

  it("F3c: 403s when the incoming post is EXCLUDED in the fresh in-tx re-read (clean at pre-read)", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"], linkPostIds: ["ig1"] },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
      },
      // The in-tx fresh re-read sees this exclude that a concurrent post-payment
      // committed in the pre-read gap; without the fresh re-read it looks clean.
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        excludeFromEarnings: true,
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(403);
    expect(store.createdLinks).toHaveLength(0);
    expect(store.flagWrites).toHaveLength(0);
  });

  it("F3c: 403s when the incoming post is MARKED-IRRELEVANT in the fresh in-tx re-read", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"], linkPostIds: ["ig1"] },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
      },
      {
        id: "tt1",
        platform: "TIKTOK",
        userId: "user-1",
        linked: false,
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
        markedIrrelevantBy: "user-1",
      },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(403);
    expect(store.createdLinks).toHaveLength(0);
  });

  it("F3c: no over-block — a CLEAN incoming post still links into a brand group → 201", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", linkPlatforms: ["INSTAGRAM"], linkPostIds: ["ig1"] },
    ];
    store.posts = [
      {
        id: "ig1",
        platform: "INSTAGRAM",
        userId: "user-1",
        linked: true,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
      },
      { id: "tt1", platform: "TIKTOK", userId: "user-1", linked: false },
    ];
    const res = await POST(makeReq({ platformPostId: "tt1" }), ctx("uv1"));
    expect(res.status).toBe(201);
    expect(store.createdLinks).toEqual([
      { unifiedVideoId: "uv1", platformPostId: "tt1" },
    ]);
  });
});
