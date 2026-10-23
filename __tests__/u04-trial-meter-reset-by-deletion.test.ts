/**
 * U04 — THE TRIAL METER MUST NOT BE RESETTABLE BY A SELF-SERVICE DELETE.
 *
 * The trial's 5-post allowance is a LIVE COUNT of settled `ScheduledPost` rows
 * (`countTrialPostsPublished`, lib/trial-posts.ts) — there is no counter column
 * to protect. So any route that can destroy a PUBLISHED / PARTIALLY_PUBLISHED
 * row hands the creator an infinite trial, and silently destroys the pay-cycle
 * basis (lib/pay-cycle-service.ts selects the same two statuses).
 *
 * `DELETE /api/posts/[id]` already refuses this with a 409. Two other
 * self-service routes did not:
 *
 *   1. `DELETE /api/videos?id=…` — never looked at the attached post at all.
 *      `ScheduledPost.video` is `onDelete: Cascade` (prisma/schema.prisma),
 *      so deleting the video took the settled post row with it.
 *   2. `POST /api/tutorial/cleanup` — a legacy janitor that `deleteMany`s on a
 *      USER-CONTROLLED string prefix (`description` / `filename` starting with
 *      "[Tutorial] ") with no status filter whatsoever.
 *
 * The fake Prisma below models the FK cascade explicitly, so these tests prove
 * the row survives — not merely that a status code came back.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PostStatus } from "@prisma/client";

type PostRow = {
  id: string;
  userId: string;
  videoId: string | null;
  description: string;
  status: PostStatus;
};
type VideoRow = {
  id: string;
  userId: string;
  filename: string;
  storagePath: string;
  thumbnailPath: string | null;
};
/**
 * A per-platform child of a ScheduledPost. Modelled because the parent's status
 * LAGS its targets: the parent sits at PUBLISHING for the whole fan-out while
 * individual targets go live one at a time. That gap is the exploit window.
 */
type TargetRow = {
  id: string;
  scheduledPostId: string;
  status: PostStatus;
};

const h = vi.hoisted(() => {
  const store: { videos: VideoRow[]; posts: PostRow[]; targets: TargetRow[] } = {
    videos: [],
    posts: [],
    targets: [],
  };

  function matchField(value: unknown, cond: unknown): boolean {
    if (cond === null || typeof cond !== "object") return value === cond;
    const c = cond as Record<string, unknown>;
    if ("in" in c) return (c.in as unknown[]).includes(value);
    if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
    if ("startsWith" in c)
      return typeof value === "string" && value.startsWith(c.startsWith as string);
    // Deliberately loud: a filter shape this fake does not model (e.g. a Prisma
    // relation filter) must FAIL the test rather than silently match nothing.
    throw new Error(`fake prisma: unsupported condition ${JSON.stringify(cond)}`);
  }

  function matchWhere(
    row: Record<string, unknown>,
    where: Record<string, unknown> = {},
  ): boolean {
    return Object.entries(where).every(([k, v]) => {
      if (k === "OR")
        return (v as Record<string, unknown>[]).some((w) => matchWhere(row, w));
      if (k === "AND")
        return (v as Record<string, unknown>[]).every((w) => matchWhere(row, w));
      return matchField(row[k], v);
    });
  }

  /**
   * prisma/schema.prisma — `ScheduledPost.video` is `onDelete: Cascade`, and
   * `PostTarget.scheduledPost` is `onDelete: Cascade` in turn. So one video
   * delete takes the posts AND every target under them.
   */
  function deleteVideos(ids: string[]) {
    const doomedPosts = new Set(
      store.posts
        .filter((p) => p.videoId !== null && ids.includes(p.videoId))
        .map((p) => p.id),
    );
    store.videos = store.videos.filter((v) => !ids.includes(v.id));
    store.posts = store.posts.filter((p) => !doomedPosts.has(p.id));
    store.targets = store.targets.filter(
      (t) => !doomedPosts.has(t.scheduledPostId),
    );
  }

  type Args = { where?: Record<string, unknown> };

  const prismaFake = {
    video: {
      findFirst: async ({ where }: Args) =>
        store.videos.find((v) => matchWhere(v, where)) ?? null,
      findMany: async ({ where }: Args) =>
        store.videos.filter((v) => matchWhere(v, where)),
      delete: async ({ where }: Args) => {
        const id = (where as { id: string }).id;
        deleteVideos([id]);
        return { id };
      },
      deleteMany: async ({ where }: Args) => {
        const hit = store.videos.filter((v) => matchWhere(v, where));
        deleteVideos(hit.map((v) => v.id));
        return { count: hit.length };
      },
    },
    scheduledPost: {
      count: async ({ where }: Args) =>
        store.posts.filter((p) => matchWhere(p, where)).length,
      findMany: async ({ where }: Args) =>
        store.posts.filter((p) => matchWhere(p, where)),
      deleteMany: async ({ where }: Args) => {
        const hit = new Set(
          store.posts.filter((p) => matchWhere(p, where)).map((p) => p.id),
        );
        store.posts = store.posts.filter((p) => !hit.has(p.id));
        return { count: hit.size };
      },
    },
    postTarget: {
      /**
       * Supports exactly the one shape the video-delete guard sends:
       * `{ scheduledPost: { videoId }, status }`. The relation filter is
       * resolved by hand because `matchWhere` is deliberately loud about
       * shapes it does not model, and a silently-matching relation filter is
       * how a guard test passes while the guard does nothing.
       */
      count: async ({ where }: Args) => {
        const w = (where ?? {}) as Record<string, unknown>;
        const rel = (w.scheduledPost ?? {}) as Record<string, unknown>;
        return store.targets.filter((t) => {
          const parent = store.posts.find((p) => p.id === t.scheduledPostId);
          if (!parent) return false;
          if (!matchWhere(parent as unknown as Record<string, unknown>, rel)) {
            return false;
          }
          const { scheduledPost: _rel, ...rest } = w;
          return matchWhere(t as unknown as Record<string, unknown>, rest);
        }).length;
      },
      /**
       * `POST /api/tutorial/cleanup` asks the same question by id instead of
       * through the relation (it already holds the candidate post ids), so no
       * relation resolution is needed here.
       */
      findMany: async ({ where }: Args) =>
        store.targets.filter((t) =>
          matchWhere(t as unknown as Record<string, unknown>, where),
        ),
    },
    connectedAccount: {
      findMany: async () => [],
      deleteMany: async () => ({ count: 0 }),
    },
    platformPost: { deleteMany: async () => ({ count: 0 }) },
    // Read by `premiumPostChargeState` (lib/scheduling/hooks.ts), which the
    // "[Tutorial] " refund-before-delete fix (2026-08-14) now calls before
    // every tutorial-post delete. No test post here ever carries a real
    // charge, so `null` on both reads is the correct fake: no CreditAccount
    // row means nothing was ever charged, and the fail-closed "no User row"
    // branch resolves straight to `paid: false` without evaluating the plan
    // — see the docblock above `premiumPostChargeState`'s return statement.
    creditAccount: { findUnique: async () => null },
    user: { update: async () => ({}), findUnique: async () => null },
  };

  return { store, prismaFake };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prismaFake }));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    session: {},
    userId: "creator-1",
    error: null,
  })),
}));

const deleteStorageObject = vi.hoisted(() => vi.fn(async () => {}));
// `listStorageObjects` / `deleteStorageObjects`: the DELETE handler sweeps the
// whole `covers/<user>/<video>` prefix, because a cover is several objects now
// (the published bytes, the uncropped `.src` original, one per rendered crop).
// Empty by default so nothing in this file changes behaviour.
const listStorageObjects = vi.hoisted(() => vi.fn(async () => [] as { key: string }[]));
const deleteStorageObjects = vi.hoisted(() =>
  vi.fn(async () => ({ deleted: 0, errors: [] })),
);
vi.mock("@/lib/storage", () => ({
  deleteStorageObject,
  // The Video's own object now goes through `deleteVideoObject` (the original
  // PLUS the derived Instagram-compat sibling that no column stores). Routed
  // to the SAME spy, so every assertion below still sees the original's key.
  deleteVideoObject: deleteStorageObject,
  listStorageObjects,
  deleteStorageObjects,
}));

const revokeReviewLinksForVideo = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/review-link/token", () => ({ revokeReviewLinksForVideo }));

import { DELETE as videosDelete } from "@/app/api/videos/route";
import { POST as tutorialCleanup } from "@/app/api/tutorial/cleanup/route";
import { countTrialPostsPublished } from "@/lib/trial-posts";

const USER = "creator-1";

function video(id: string, filename = `${id}.mp4`): VideoRow {
  return {
    id,
    userId: USER,
    filename,
    storagePath: `videos/${id}.mp4`,
    thumbnailPath: null,
  };
}
function post(
  id: string,
  status: PostStatus,
  videoId: string | null,
  description = "my caption",
): PostRow {
  return { id, userId: USER, videoId, description, status };
}

function delReq(id: string) {
  return new NextRequest(`http://localhost/api/videos?id=${id}`, {
    method: "DELETE",
  });
}

function target(
  id: string,
  scheduledPostId: string,
  status: PostStatus,
): TargetRow {
  return { id, scheduledPostId, status };
}

beforeEach(() => {
  h.store.videos = [];
  h.store.posts = [];
  h.store.targets = [];
  deleteStorageObject.mockClear();
  revokeReviewLinksForVideo.mockClear();
});

describe("defect 1 — DELETE /api/videos cannot cascade away a settled post", () => {
  it("refuses to delete a video whose post is PUBLISHED, and the row survives", async () => {
    h.store.videos = [1, 2, 3, 4, 5].map((n) => video(`v${n}`));
    h.store.posts = [1, 2, 3, 4, 5].map((n) =>
      post(`p${n}`, "PUBLISHED", `v${n}`),
    );
    expect(await countTrialPostsPublished(USER)).toBe(5);

    for (const n of [1, 2, 3, 4, 5]) {
      const res = await videosDelete(delReq(`v${n}`));
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain(
        "Published posts cannot be deleted",
      );
    }

    // The rows themselves — not the status code — are what the meter counts.
    expect(h.store.posts.map((p) => p.id).sort()).toEqual([
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
    ]);
    expect(await countTrialPostsPublished(USER)).toBe(5);
    expect(h.store.videos).toHaveLength(5);
  });

  it("refuses mid-flight: parent still PUBLISHING, one target already live", async () => {
    // ⚠️ THE HOLE THE SETTLED-STATUS CHECK COULD NOT SEE. The parent stays
    // PUBLISHING for the whole fan-out (minutes to hours), so `countTrialPosts
    // Published` reads 0 the entire time — yet target t1 is on TikTok right
    // now. Deleting here cascaded the post away and handed the slot back.
    h.store.videos = [video("v1")];
    h.store.posts = [post("p1", "PUBLISHING", "v1")];
    h.store.targets = [
      target("t1", "p1", "PUBLISHED"), // live on a platform
      target("t2", "p1", "PUBLISHING"), // still awaiting confirmation
    ];
    expect(await countTrialPostsPublished(USER)).toBe(0); // the meter is blind

    const res = await videosDelete(delReq("v1"));

    expect(res.status).toBe(409);
    expect(h.store.posts).toHaveLength(1);
    expect(h.store.videos).toHaveLength(1);
    // Nothing destructive ran on a refusal.
    expect(deleteStorageObject).not.toHaveBeenCalled();
    expect(revokeReviewLinksForVideo).not.toHaveBeenCalled();
  });

  it("refuses mid-flight even when nothing has reached a platform yet", async () => {
    // ⛳ MOVED TO THE NEW RULING (publishing-08), NOT WEAKENED. This was the
    // control for "the check is keyed on a LIVE TARGET, not on the parent",
    // and it asserted a 200 that cascaded the PUBLISHING post away. The
    // reasoning behind it — "a refusal on any PUBLISHING parent would strand
    // every failed publish as undeletable" — does not hold: a failed publish
    // is FAILED, not PUBLISHING, and it is deletable through
    // `DELETE /api/posts/[id]`, which removes the video with it.
    //
    // The video door now refuses for ANY post the creator still holds, so the
    // cascade cannot destroy a row here whatever the parent's summary says —
    // and both halves of the refusal are live: PUBLISHING is in
    // `LIVE_PARENT_POST_STATUSES` and in `LIVE_POST_TARGET_STATUSES`, and the
    // post is attached besides.
    h.store.videos = [video("v1")];
    h.store.posts = [post("p1", "PUBLISHING", "v1")];
    h.store.targets = [target("t1", "p1", "PUBLISHING")];

    const res = await videosDelete(delReq("v1"));

    expect(res.status).toBe(409);
    expect(h.store.videos).toHaveLength(1);
    expect(h.store.posts).toHaveLength(1);
    expect(h.store.targets).toHaveLength(1);
    expect(deleteStorageObject).not.toHaveBeenCalled();
    expect(revokeReviewLinksForVideo).not.toHaveBeenCalled();
  });

  it("refuses PARTIALLY_PUBLISHED too — it counts against the trial as well", async () => {
    h.store.videos = [video("v1")];
    h.store.posts = [post("p1", "PARTIALLY_PUBLISHED", "v1")];

    const res = await videosDelete(delReq("v1"));

    expect(res.status).toBe(409);
    expect(await countTrialPostsPublished(USER)).toBe(1);
  });

  it("guards BEFORE the destructive steps — no storage delete, no link revoke", async () => {
    h.store.videos = [video("v1")];
    h.store.posts = [post("p1", "PUBLISHED", "v1")];

    await videosDelete(delReq("v1"));

    expect(deleteStorageObject).not.toHaveBeenCalled();
    expect(revokeReviewLinksForVideo).not.toHaveBeenCalled();
  });

  it("refuses a video whose posts never went out — they are still the creator's", async () => {
    // ⛳ MOVED TO THE NEW RULING (publishing-08), NOT WEAKENED. This asserted
    // a 200 and `posts` emptied "cascade, as designed" — which is the launch
    // blocker itself, seen from the side that only cared about the trial
    // meter. A SCHEDULED post has a delayed BullMQ publish job in Redis; a
    // FAILED one is retryable. Destroying either silently, on a request that
    // named neither, is the defect. The meter question this file exists for is
    // unchanged and still pinned by every other case here.
    h.store.videos = [video("v1")];
    h.store.posts = [
      post("p1", "SCHEDULED", "v1"),
      post("p2", "FAILED", "v1"),
    ];

    const res = await videosDelete(delReq("v1"));

    expect(res.status).toBe(409);
    expect((await res.json()).attachedPosts).toBe(2);
    expect(h.store.videos).toHaveLength(1);
    expect(h.store.posts).toHaveLength(2);
    expect(deleteStorageObject).not.toHaveBeenCalled();
  });

  it("still deletes a video no post holds — and one only DISMISSED posts hold", async () => {
    // The control the ruling actually needs: the guard must not make every
    // video permanently undeletable. CANCELLED / REJECTED rows the creator
    // already dismissed do not hold the video.
    h.store.videos = [video("v1")];
    h.store.posts = [
      post("p1", "CANCELLED", "v1"),
      post("p2", "REJECTED", "v1"),
    ];

    const res = await videosDelete(delReq("v1"));

    expect(res.status).toBe(200);
    expect(h.store.videos).toHaveLength(0);
    expect(deleteStorageObject).toHaveBeenCalledWith("videos/v1.mp4");
  });
});

describe("defect 2 — POST /api/tutorial/cleanup cannot delete settled posts", () => {
  it("leaves '[Tutorial] '-captioned PUBLISHED posts alone", async () => {
    h.store.videos = [1, 2, 3, 4, 5].map((n) => video(`v${n}`));
    h.store.posts = [1, 2, 3, 4, 5].map((n) =>
      post(`p${n}`, "PUBLISHED", `v${n}`, "[Tutorial] my real caption"),
    );
    expect(await countTrialPostsPublished(USER)).toBe(5);

    const res = await tutorialCleanup(
      new NextRequest("http://localhost/api/tutorial/cleanup", {
        method: "POST",
      }),
    );

    expect(res.status).toBe(200);
    expect(h.store.posts.map((p) => p.id).sort()).toEqual([
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
    ]);
    expect(await countTrialPostsPublished(USER)).toBe(5);
  });

  it("does not reach a settled post through the Video cascade back door", async () => {
    // `filename` is user-supplied at upload, so the video arm of the janitor is
    // the same escape hatch one level down.
    h.store.videos = [video("v1", "[Tutorial] clip.mp4")];
    h.store.posts = [post("p1", "PUBLISHED", "v1", "a normal caption")];

    await tutorialCleanup(
      new NextRequest("http://localhost/api/tutorial/cleanup", {
        method: "POST",
      }),
    );

    expect(h.store.posts.map((p) => p.id)).toEqual(["p1"]);
    expect(h.store.videos.map((v) => v.id)).toEqual(["v1"]);
    expect(await countTrialPostsPublished(USER)).toBe(1);
  });

  it("still purges the unsettled demo rows it exists to purge", async () => {
    h.store.videos = [video("v9", "[Tutorial] demo.mp4")];
    h.store.posts = [
      post("p9", "PENDING_APPROVAL", "v9", "[Tutorial] your first post"),
    ];

    const res = await tutorialCleanup(
      new NextRequest("http://localhost/api/tutorial/cleanup", {
        method: "POST",
      }),
    );

    expect(res.status).toBe(200);
    expect(h.store.posts).toHaveLength(0);
    expect(h.store.videos).toHaveLength(0);
  });
});
