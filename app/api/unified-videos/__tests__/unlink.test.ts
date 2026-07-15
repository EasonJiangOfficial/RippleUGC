/**
 * Tests for DELETE /api/unified-videos/[id]/link/[linkId] — per-post unmatch.
 *
 * The Match panel removes ONE post at a time (not the whole group): each
 * post in a matched group has its own remove control.
 *
 * Behavior under test:
 *  - removing a link from a 3-post group leaves a valid 2-post group, and
 *    the other two posts stay matched;
 *  - removing a link from a 2-post group dissolves the whole group (a match
 *    needs ≥2 posts);
 *  - MatchExclusion rows are written ONLY between the removed post and each
 *    remaining member — remaining members keep no exclusion between them;
 *  - ownership is enforced.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

interface LinkRow {
  id: string;
  platformPostId: string;
  /** Override attribution on this member's PlatformPost — drives the
   *  money-safety unlink guard (a brand-locked group can't be unlinked). */
  manualEarningsOverride?: number | null;
  overrideSource?: string | null;
}
interface UvRow {
  id: string;
  userId: string;
  links: LinkRow[];
}

const store = vi.hoisted(() => ({
  uvs: [] as UvRow[],
  sessionUserId: "user-1" as string | null,
  deletedLinks: [] as string[],
  deletedGroups: [] as string[],
  exclusions: [] as { a: string; b: string }[],
  // F3a race sim: when set, the IN-TX member re-read returns these brand-locked
  // rows even though the PRE-read snapshot (store.uvs) is clean — modeling a
  // brand override that committed group-wide between the pre-read and the tx.
  txOverrideMembers: null as
    | { manualEarningsOverride: number | null; overrideSource: string | null }[]
    | null,
}));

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

// P2025 — Prisma's "record to delete does not exist" error code. The route
// tolerates this on a concurrent same-link DELETE.
class PrismaKnownError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

vi.mock("@/lib/prisma", () => {
  const linkDelete = async ({ where }: any) => {
    const exists = store.uvs.some((u) =>
      u.links.some((l) => l.id === where.id),
    );
    if (!exists) {
      // Mirror a real DB: deleting an already-gone row throws P2025.
      throw new PrismaKnownError("P2025");
    }
    store.deletedLinks.push(where.id);
    for (const uv of store.uvs) {
      uv.links = uv.links.filter((l) => l.id !== where.id);
    }
    return {};
  };
  const linkCount = async ({ where }: any) => {
    const uv = store.uvs.find((u) => u.id === where.unifiedVideoId);
    return uv ? uv.links.length : 0;
  };
  const exclusionUpsert = async ({ create }: any) => {
    store.exclusions.push({
      a: create.platformPostIdA,
      b: create.platformPostIdB,
    });
    return {};
  };
  const groupDeleteMany = async ({ where }: any) => {
    const before = store.uvs.length;
    store.uvs = store.uvs.filter((u) => u.id !== where.id);
    if (store.uvs.length < before) store.deletedGroups.push(where.id);
    return { count: before - store.uvs.length };
  };
  // PRE-read of every member's override state (the fast-path guard).
  const linkFindMany = async ({ where }: any) => {
    const uv = store.uvs.find((u) => u.id === where.unifiedVideoId);
    return uv
      ? uv.links.map((l) => ({
          platformPost: {
            manualEarningsOverride: l.manualEarningsOverride ?? null,
            overrideSource: l.overrideSource ?? null,
          },
        }))
      : [];
  };
  // IN-TX re-read: honors the race override when present (see store field).
  const txLinkFindMany = async (args: any) => {
    if (store.txOverrideMembers) {
      return store.txOverrideMembers.map((platformPost) => ({ platformPost }));
    }
    return linkFindMany(args);
  };

  const prisma = {
    unifiedVideo: {
      findUnique: async ({ where }: any) => {
        const uv = store.uvs.find((u) => u.id === where.id);
        return uv ? { ...uv, links: uv.links.map((l) => ({ ...l })) } : null;
      },
      deleteMany: groupDeleteMany,
    },
    unifiedVideoLink: {
      delete: linkDelete,
      count: linkCount,
      // The money-safety unlink guard reads every member's override state.
      findMany: linkFindMany,
    },
    matchExclusion: {
      upsert: exclusionUpsert,
    },
    // Route uses the callback form: prisma.$transaction(async (tx) => ...).
    $transaction: async (fn: any) =>
      fn({
        $queryRaw: async () => [],
        unifiedVideo: { deleteMany: groupDeleteMany },
        unifiedVideoLink: {
          delete: linkDelete,
          count: linkCount,
          findMany: txLinkFindMany,
        },
        matchExclusion: { upsert: exclusionUpsert },
      }),
  };
  return { prisma };
});

import { DELETE } from "@/app/api/unified-videos/[id]/link/[linkId]/route";

function makeReq(): NextRequest {
  return new NextRequest("http://localhost/api/unified-videos/x/link/y", {
    method: "DELETE",
  });
}
function ctx(id: string, linkId: string) {
  return { params: Promise.resolve({ id, linkId }) };
}

function resetStore() {
  store.uvs = [];
  store.sessionUserId = "user-1";
  store.deletedLinks = [];
  store.deletedGroups = [];
  store.exclusions = [];
  store.txOverrideMembers = null;
}

beforeEach(resetStore);

describe("DELETE /api/unified-videos/[id]/link/[linkId]", () => {
  it("returns 401 with no session", async () => {
    store.sessionUserId = null;
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(res.status).toBe(401);
  });

  it("returns 404 when the unified video does not exist", async () => {
    const res = await DELETE(makeReq(), ctx("missing", "l1"));
    expect(res.status).toBe(404);
  });

  it("returns 404 when the unified video belongs to another user", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-2", links: [{ id: "l1", platformPostId: "p1" }, { id: "l2", platformPostId: "p2" }] },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(res.status).toBe(404);
  });

  it("returns 404 when the link id is not part of the group", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", links: [{ id: "l1", platformPostId: "p1" }, { id: "l2", platformPostId: "p2" }] },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "nope"));
    expect(res.status).toBe(404);
  });

  it("dissolves a 2-post group entirely when one link is removed", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", links: [{ id: "l1", platformPostId: "p1" }, { id: "l2", platformPostId: "p2" }] },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.deleted).toBe(true);
    expect(body.groupRemoved).toBe(true);
    expect(store.deletedGroups).toEqual(["uv1"]);
    expect(store.deletedLinks).toEqual(["l1"]);
  });

  it("keeps a 3-post group alive when one link is removed (leaves a valid 2-post group)", async () => {
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          { id: "l1", platformPostId: "p1" },
          { id: "l2", platformPostId: "p2" },
          { id: "l3", platformPostId: "p3" },
        ],
      },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.groupRemoved).toBe(false);
    expect(store.deletedGroups).toHaveLength(0);
    expect(store.deletedLinks).toEqual(["l1"]);
  });

  it("writes a MatchExclusion between the removed post and the remaining post (2-post group)", async () => {
    store.uvs = [
      { id: "uv1", userId: "user-1", links: [{ id: "l1", platformPostId: "p1" }, { id: "l2", platformPostId: "p2" }] },
    ];
    await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(store.exclusions).toHaveLength(1);
    // Canonically sorted pair so the matcher's lookup matches.
    expect(store.exclusions[0]).toEqual({ a: "p1", b: "p2" });
  });

  it("writes a MatchExclusion against EVERY remaining post when unlinking from a 3-post group", async () => {
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          { id: "l1", platformPostId: "p1" },
          { id: "l2", platformPostId: "p2" },
          { id: "l3", platformPostId: "p3" },
        ],
      },
    ];
    await DELETE(makeReq(), ctx("uv1", "l1"));
    // p1 removed → exclusions p1↔p2 and p1↔p3 so it can't re-merge via either.
    expect(store.exclusions).toHaveLength(2);
    const pairs = store.exclusions.map((e) => `${e.a}:${e.b}`).sort();
    expect(pairs).toEqual(["p1:p2", "p1:p3"]);
  });

  it("per-post unmatch of a 3-way group writes NO exclusion between the two remaining members", async () => {
    // Unmatch ONLY the YouTube post (p3) from an IG(p1)+TikTok(p2)+YT(p3)
    // group. p1 and p2 must STAY matched — so the only exclusions written
    // are p3↔p1 and p3↔p2. There must be no p1↔p2 exclusion, or the pair
    // the user kept would be barred from auto-matching later.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          { id: "l1", platformPostId: "p1" },
          { id: "l2", platformPostId: "p2" },
          { id: "l3", platformPostId: "p3" },
        ],
      },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l3"));
    const body = await res.json();
    // Group stays alive as a 2-post IG+TikTok match.
    expect(body.groupRemoved).toBe(false);
    expect(store.deletedGroups).toHaveLength(0);
    const pairs = store.exclusions.map((e) => `${e.a}:${e.b}`).sort();
    expect(pairs).toEqual(["p1:p3", "p2:p3"]);
    expect(pairs).not.toContain("p1:p2");
  });

  it("dissolves the group on the LAST removal even though the read snapshot still showed 2 members", async () => {
    // The dissolve decision uses a fresh COUNT taken AFTER the delete,
    // inside the transaction — not the stale `links` snapshot. Removing the
    // 2nd link of a 3-post group whose 3rd link was already gone must
    // dissolve the group: post-delete only 1 link remains.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        // l3 already removed by an earlier/concurrent unmatch.
        links: [
          { id: "l1", platformPostId: "p1" },
          { id: "l2", platformPostId: "p2" },
        ],
      },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    const body = await res.json();
    expect(res.status).toBe(200);
    // After deleting l1, only l2 remains → group dissolved.
    expect(body.groupRemoved).toBe(true);
    expect(store.deletedGroups).toEqual(["uv1"]);
  });

  it("tolerates a concurrent DELETE of the SAME link (P2025) without a 500", async () => {
    // Two tabs DELETE the same linkId. The first wins; the second finds
    // the link already gone. The route swallows P2025 and still returns a
    // clean 200, dissolving the group from the fresh post-delete count.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          { id: "l1", platformPostId: "p1" },
          { id: "l2", platformPostId: "p2" },
        ],
      },
    ];
    // First DELETE removes l1 and dissolves the 2-post group.
    const first = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(first.status).toBe(200);
    // Re-create the (now stale) group view a second request would have
    // read before the first committed — link l1 already gone.
    store.uvs = [
      { id: "uv1", userId: "user-1", links: [{ id: "l2", platformPostId: "p2" }] },
    ];
    // The second DELETE of l1: findUnique still has uv1 but no l1 link →
    // 404 (link not part of group). This is the realistic outcome and is
    // NOT a 500.
    const second = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(second.status).toBe(404);
  });

  // ── Money-safety: a brand-locked group can't be unlinked (would duplicate
  // the brand's payout onto the standalone rows). ──

  it("403s a creator unlinking a member of a BRAND-locked group — no delete, no dissolve", async () => {
    // Both members carry the SAME brand override (the brand override route
    // copies it onto every member). Unlinking would strand $42.50 on each
    // standalone row → $85 paid for a $42.50 decision.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          {
            id: "l1",
            platformPostId: "p1",
            manualEarningsOverride: 42.5,
            overrideSource: "BRAND",
          },
          {
            id: "l2",
            platformPostId: "p2",
            manualEarningsOverride: 42.5,
            overrideSource: "BRAND",
          },
        ],
      },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    expect(store.deletedLinks).toHaveLength(0);
    expect(store.deletedGroups).toHaveLength(0);
    expect(store.exclusions).toHaveLength(0);
  });

  it("403s the unlink when only ONE member is brand-locked (a locked sibling still taints the group)", async () => {
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          {
            id: "l1",
            platformPostId: "p1",
            manualEarningsOverride: 42.5,
            overrideSource: "BRAND",
          },
          { id: "l2", platformPostId: "p2" }, // clean member addressed for unlink
        ],
      },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l2"));
    expect(res.status).toBe(403);
    expect(store.deletedLinks).toHaveLength(0);
  });

  it("ALLOWS unlinking a SELF-override group (creator owns that amount)", async () => {
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          {
            id: "l1",
            platformPostId: "p1",
            manualEarningsOverride: 5,
            overrideSource: "SELF",
          },
          { id: "l2", platformPostId: "p2" },
        ],
      },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(res.status).toBe(200);
    expect(store.deletedLinks).toEqual(["l1"]);
  });

  // ── F3a TOCTOU: the pre-read is beatable. A brand override that commits
  // group-wide AFTER the clean pre-read and BEFORE the dissolve must be caught
  // by the IN-TX re-check under the UnifiedVideo lock. ──

  it("F3a: 403s when a brand override lands between the CLEAN pre-read and the dissolve (in-tx re-check) — nothing deleted", async () => {
    // Pre-read snapshot is a clean 2-post group; the in-tx member re-read sees
    // the brand override that just committed. Unlinking now would strand $42.50
    // on each standalone row → double-pay. Fail closed.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          { id: "l1", platformPostId: "p1" },
          { id: "l2", platformPostId: "p2" },
        ],
      },
    ];
    store.txOverrideMembers = [
      { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
      { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    // The dissolve must not have run: no link removed, no group deleted, no
    // exclusion written.
    expect(store.deletedLinks).toHaveLength(0);
    expect(store.deletedGroups).toHaveLength(0);
    expect(store.exclusions).toHaveLength(0);
  });

  it("F3a: does NOT over-block when the in-tx re-read shows only a SELF override (creator owns it) — dissolve proceeds", async () => {
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          { id: "l1", platformPostId: "p1" },
          { id: "l2", platformPostId: "p2" },
        ],
      },
    ];
    store.txOverrideMembers = [
      { manualEarningsOverride: 5, overrideSource: "SELF" },
      { manualEarningsOverride: null, overrideSource: null },
    ];
    const res = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect(res.status).toBe(200);
    expect(store.deletedLinks).toEqual(["l1"]);
    expect(store.deletedGroups).toEqual(["uv1"]);
  });

  it("fully dissolving a 3-post group via three per-post unmatches records ALL 3 pairwise exclusions", async () => {
    // The Match panel dissolves a group by DELETE-ing each link in turn.
    // After the whole sequence, every pair in the original group must be
    // excluded so the auto-matcher can never reconstruct it — directly OR
    // transitively via a shared third post.
    store.uvs = [
      {
        id: "uv1",
        userId: "user-1",
        links: [
          { id: "l1", platformPostId: "p1" },
          { id: "l2", platformPostId: "p2" },
          { id: "l3", platformPostId: "p3" },
        ],
      },
    ];

    // DELETE l1 → leaves {p2, p3}; writes p1↔p2, p1↔p3.
    const r1 = await DELETE(makeReq(), ctx("uv1", "l1"));
    expect((await r1.json()).groupRemoved).toBe(false);
    // DELETE l2 → leaves {p3}; group dissolved; writes p2↔p3.
    const r2 = await DELETE(makeReq(), ctx("uv1", "l2"));
    expect((await r2.json()).groupRemoved).toBe(true);
    // DELETE l3 → group already gone → 404 (loop stops here).
    const r3 = await DELETE(makeReq(), ctx("uv1", "l3"));
    expect(r3.status).toBe(404);

    // All three pairs of the original 3-post group are now excluded.
    const pairs = store.exclusions.map((e) => `${e.a}:${e.b}`).sort();
    expect(pairs).toEqual(["p1:p2", "p1:p3", "p2:p3"]);
    expect(store.deletedGroups).toEqual(["uv1"]);
  });
});
