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

const h = vi.hoisted(() => {
  const store: { videos: VideoRow[]; posts: PostRow[] } = {
    videos: [],
    posts: [],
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

  /** prisma/schema.prisma — `ScheduledPost.video` is `onDelete: Cascade`. */
  function deleteVideos(ids: string[]) {
    store.videos = store.videos.filter((v) => !ids.includes(v.id));
    store.posts = store.posts.filter(
      (p) => p.videoId === null || !ids.includes(p.videoId),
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
vi.mock("@/lib/storage", () => ({ deleteStorageObject }));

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

beforeEach(() => {
  h.store.videos = [];
  h.store.posts = [];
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

  it("still deletes a video whose posts never went out", async () => {
    h.store.videos = [video("v1")];
    h.store.posts = [
      post("p1", "SCHEDULED", "v1"),
      post("p2", "FAILED", "v1"),
    ];

    const res = await videosDelete(delReq("v1"));

    expect(res.status).toBe(200);
    expect(h.store.videos).toHaveLength(0);
    expect(h.store.posts).toHaveLength(0); // cascade, as designed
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
