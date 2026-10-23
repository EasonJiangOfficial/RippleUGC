/**
 * `POST /api/tutorial/cleanup` — AN IN-FLIGHT PUBLICATION IS NOT DELETABLE
 * THROUGH A CREATOR-CHOSEN "[Tutorial] " PREFIX.
 *
 * ═══ THE ATTACK ═════════════════════════════════════════════════════════════
 * Every string this legacy janitor matches on is chosen by the creator:
 *   · `ScheduledPost.description` — the caption.
 *   · `Video.filename` — `POST /api/videos/presign` takes a bare
 *     `z.string().min(1)` and stores it verbatim. NO route guards the
 *     "[Tutorial] " prefix on a filename (four doors guard it on `description`;
 *     none guard it here).
 * The route needs no admin, no second tenant and no leaked id — just a session
 * — has no rate limit, and is documented idempotent (`/onboarding` fires it
 * fire-and-forget on every finish).
 *
 * So: upload `"[Tutorial] clip.mp4"`, schedule an ORDINARY post on it, and at
 * the scheduled minute poll this route while the worker holds the row at
 * `PUBLISHING` and uploads to the platform. Pre-fix the janitor excluded only
 * `TRIAL_COUNTED_POST_STATUSES` (PUBLISHED / PARTIALLY_PUBLISHED) — `PUBLISHING`
 * is deliberately NOT in that set, because it is shared with the trial meter
 * and `lib/pay-cycle-service.ts` where an in-flight post must not burn a slot.
 * The video was hard-deleted, `ScheduledPost.video` is `onDelete: Cascade`, and
 * the post plus every PostTarget went with it — mid-publish. The platform post
 * still went live, with no ScheduledPost, no PostTarget and no PlatformPost to
 * record it. Because the 5-post trial allowance is a LIVE COUNT of rows
 * (lib/trial-posts.ts), the publish is also free. Repeat forever.
 *
 * ═══ THE FIX ════════════════════════════════════════════════════════════════
 * Both arms now ask the DELETE question, not the meter question, using the
 * predicate `DELETE /api/posts/[id]`'s locked cancel gate already 409s on:
 * parent in {PUBLISHING, PUBLISHED, PARTIALLY_PUBLISHED}, or ANY PostTarget in
 * {PUBLISHING, PUBLISHED} (`lib/posts/live-publication.ts`).
 *
 * The fake below models the FK cascade explicitly, so each test proves the ROW
 * SURVIVED — not merely that a 200 came back (this route always returns 200).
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
type VideoRow = { id: string; userId: string; filename: string };
type TargetRow = { id: string; scheduledPostId: string; status: PostStatus };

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
    // Deliberately loud: a filter shape this fake does not model must FAIL the
    // test rather than silently match nothing — a silently-empty guard query is
    // exactly how a guard test passes while the guard does nothing.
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

  /** `ScheduledPost.video` and `PostTarget.scheduledPost` are both Cascade. */
  function deleteVideos(ids: string[]) {
    const doomed = new Set(
      store.posts
        .filter((p) => p.videoId !== null && ids.includes(p.videoId))
        .map((p) => p.id),
    );
    store.videos = store.videos.filter((v) => !ids.includes(v.id));
    store.posts = store.posts.filter((p) => !doomed.has(p.id));
    store.targets = store.targets.filter((t) => !doomed.has(t.scheduledPostId));
  }

  type Args = { where?: Record<string, unknown> };

  const prismaFake = {
    video: {
      findMany: async ({ where }: Args) =>
        store.videos.filter((v) => matchWhere(v, where)),
      deleteMany: async ({ where }: Args) => {
        const hit = store.videos.filter((v) => matchWhere(v, where));
        deleteVideos(hit.map((v) => v.id));
        return { count: hit.length };
      },
    },
    scheduledPost: {
      findMany: async ({ where }: Args) =>
        store.posts.filter((p) => matchWhere(p, where)),
      deleteMany: async ({ where }: Args) => {
        const hit = new Set(
          store.posts.filter((p) => matchWhere(p, where)).map((p) => p.id),
        );
        store.posts = store.posts.filter((p) => !hit.has(p.id));
        store.targets = store.targets.filter(
          (t) => !hit.has(t.scheduledPostId),
        );
        return { count: hit.size };
      },
    },
    postTarget: {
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
    // `premiumPostChargeState` fails closed to `paid: false` with no User row,
    // so no test row here carries a charge and no refund is ever attempted.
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

import { POST as tutorialCleanup } from "@/app/api/tutorial/cleanup/route";

const USER = "creator-1";
const TUTORIAL_FILENAME = "[Tutorial] clip.mp4";

const video = (id: string, filename: string): VideoRow => ({
  id,
  userId: USER,
  filename,
});
const post = (
  id: string,
  status: PostStatus,
  videoId: string | null,
  description = "a perfectly ordinary caption",
): PostRow => ({ id, userId: USER, videoId, description, status });
const target = (
  id: string,
  scheduledPostId: string,
  status: PostStatus,
): TargetRow => ({ id, scheduledPostId, status });

const cleanup = () =>
  tutorialCleanup(
    new NextRequest("http://localhost/api/tutorial/cleanup", { method: "POST" }),
  );

beforeEach(() => {
  h.store.videos = [];
  h.store.posts = [];
  h.store.targets = [];
});

describe("the video arm: a creator-named '[Tutorial] ' file cannot cascade away a live publish", () => {
  it("RED pre-fix — a PUBLISHING post survives, mid-upload, with no target live yet", async () => {
    // ⛳ THE EXPLOIT WINDOW. The worker has claimed the row and flipped it to
    // PUBLISHING (worker/index.ts) and is inside the platform upload. NOTHING
    // has reported back yet, so every settled-status check reads clean — and
    // the upload still lands seconds later.
    h.store.videos = [video("v1", TUTORIAL_FILENAME)];
    h.store.posts = [post("p1", "PUBLISHING", "v1")];
    h.store.targets = [target("t1", "p1", "PUBLISHING")];

    const res = await cleanup();

    expect(res.status).toBe(200);
    expect(h.store.videos.map((v) => v.id)).toEqual(["v1"]);
    expect(h.store.posts.map((p) => p.id)).toEqual(["p1"]);
    expect(h.store.targets.map((t) => t.id)).toEqual(["t1"]);
    expect((await res.json()).deleted).toMatchObject({ videos: 0, posts: 0 });
  });

  it("RED pre-fix — a target already LIVE under a non-settled parent survives", async () => {
    // The retry-target path flips ONE target to PUBLISHING/PUBLISHED while the
    // parent still reads FAILED, so the parent's status alone is not enough.
    h.store.videos = [video("v1", TUTORIAL_FILENAME)];
    h.store.posts = [post("p1", "FAILED", "v1")];
    h.store.targets = [
      target("t1", "p1", "PUBLISHED"),
      target("t2", "p1", "FAILED"),
    ];

    await cleanup();

    expect(h.store.videos).toHaveLength(1);
    expect(h.store.posts).toHaveLength(1);
  });

  it("protects the video when ANY post on it is in flight, not just the newest", async () => {
    h.store.videos = [video("v1", TUTORIAL_FILENAME)];
    h.store.posts = [
      post("p-live", "PUBLISHING", "v1"),
      post("p-draft", "PENDING_APPROVAL", "v1", "[Tutorial] your first post"),
    ];

    await cleanup();

    // The video stays (the cascade would take p-live with it); the unsettled
    // sibling is still purged, which is the janitor's actual job.
    expect(h.store.videos.map((v) => v.id)).toEqual(["v1"]);
    expect(h.store.posts.map((p) => p.id)).toEqual(["p-live"]);
  });
});

describe("the description arm: the same guard, one level up", () => {
  it("RED pre-fix — a '[Tutorial] '-captioned PUBLISHING post survives", async () => {
    h.store.videos = [video("v1", "holiday-clip.mp4")];
    h.store.posts = [
      post("p1", "PUBLISHING", "v1", "[Tutorial] going out right now"),
    ];
    h.store.targets = [target("t1", "p1", "PUBLISHING")];

    await cleanup();

    expect(h.store.posts.map((p) => p.id)).toEqual(["p1"]);
    expect(h.store.targets).toHaveLength(1);
  });

  it("RED pre-fix — a live target under a FAILED '[Tutorial] ' caption survives", async () => {
    h.store.videos = [video("v1", "holiday-clip.mp4")];
    h.store.posts = [post("p1", "FAILED", "v1", "[Tutorial] retrying")];
    h.store.targets = [target("t1", "p1", "PUBLISHING")];

    await cleanup();

    expect(h.store.posts.map((p) => p.id)).toEqual(["p1"]);
  });
});

describe("the janitor still does its job", () => {
  it("purges the unsettled demo rows it exists for", async () => {
    h.store.videos = [video("v9", "[Tutorial] demo.mp4")];
    h.store.posts = [
      post("p9", "PENDING_APPROVAL", "v9", "[Tutorial] your first post"),
      post("p8", "SCHEDULED", null, "[Tutorial] a queued demo"),
      post("p7", "FAILED", null, "[Tutorial] a demo that never went out"),
      post("p6", "CANCELLED", null, "[Tutorial] a withdrawn demo"),
    ];
    h.store.targets = [target("t9", "p9", "SCHEDULED")];

    const res = await cleanup();

    expect(res.status).toBe(200);
    expect(h.store.posts).toHaveLength(0);
    expect(h.store.videos).toHaveLength(0);
    expect(h.store.targets).toHaveLength(0);
    expect((await res.json()).deleted).toMatchObject({ videos: 1, posts: 4 });
  });

  it("leaves a creator's unrelated rows completely alone", async () => {
    h.store.videos = [video("v1", "my-real-clip.mp4")];
    h.store.posts = [post("p1", "SCHEDULED", "v1", "my real caption")];

    await cleanup();

    expect(h.store.videos).toHaveLength(1);
    expect(h.store.posts).toHaveLength(1);
  });
});
