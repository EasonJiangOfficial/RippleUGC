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

vi.mock("@/lib/prisma", () => {
  const prisma = {
    unifiedVideo: {
      findUnique: async ({ where }: any) => {
        const uv = store.uvs.find((u) => u.id === where.id);
        return uv ? { ...uv, links: uv.links.map((l) => ({ ...l })) } : null;
      },
      delete: async ({ where }: any) => {
        store.deletedGroups.push(where.id);
        store.uvs = store.uvs.filter((u) => u.id !== where.id);
        return {};
      },
    },
    unifiedVideoLink: {
      delete: async ({ where }: any) => {
        store.deletedLinks.push(where.id);
        // Mirror a real DB: remove the link row so a follow-up DELETE in
        // the same group (the UI dissolves a 3-post group with 3 calls)
        // sees the updated link set.
        for (const uv of store.uvs) {
          uv.links = uv.links.filter((l) => l.id !== where.id);
        }
        return {};
      },
    },
    matchExclusion: {
      upsert: async ({ create }: any) => {
        store.exclusions.push({ a: create.platformPostIdA, b: create.platformPostIdB });
        return {};
      },
    },
    // Route uses prisma.$transaction([...]) with an array of promises;
    // our mocked methods already executed eagerly, so just await them.
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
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
