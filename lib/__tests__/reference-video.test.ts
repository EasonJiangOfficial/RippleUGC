/**
 * Tests for the reference-video link/unlink helpers — ownership checks,
 * snapshot construction, missing-row errors, and the unlink path.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ReferenceVideoType } from "@prisma/client";

interface PostRow {
  id: string;
  userId: string;
  referenceVideoType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoId: string | null;
  referenceVideoSnapshot: unknown;
  description?: string;
  script?: string | null;
}
interface TrendVideoRow {
  id: string;
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  postUrl: string | null;
  platform: string;
  createdAt: Date;
  transcript?: string | null;
}
interface PublicCreatorVideoRow {
  id: string;
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  postUrl: string | null;
  createdAt: Date;
  transcript?: string | null;
  creator: { platform: string };
}

const store = vi.hoisted(() => ({
  posts: new Map<string, PostRow>(),
  trendVideos: new Map<string, TrendVideoRow>(),
  pcVideos: new Map<string, PublicCreatorVideoRow>(),
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    scheduledPost: {
      findFirst: async ({ where }: { where: { id: string; userId: string } }) => {
        const row = store.posts.get(where.id);
        if (!row) return null;
        if (row.userId !== where.userId) return null;
        return { id: row.id };
      },
      // Mirrors prisma.updateMany — returns { count } and only writes
      // when the WHERE ownership predicate matches. This is what the
      // helper now relies on for atomic ownership-checked updates.
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id: string;
          userId: string;
          // The auto-fill guards the helper uses — honored here so the
          // "don't clobber a user's existing caption/script" behavior is
          // actually exercised, not silently ignored.
          description?: string;
          OR?: Array<{ script: string | null }>;
        };
        data: Partial<PostRow>;
      }) => {
        const row = store.posts.get(where.id);
        if (!row || row.userId !== where.userId) return { count: 0 };
        // `description: ""` predicate → only fill when the description is empty.
        if (
          where.description !== undefined &&
          (row.description ?? "") !== where.description
        ) {
          return { count: 0 };
        }
        // `OR: [{script:null},{script:""}]` → only fill when the script is empty.
        if (where.OR && !(row.script == null || row.script === "")) {
          return { count: 0 };
        }
        const next: PostRow = { ...row, ...data };
        if (data.referenceVideoSnapshot === undefined) {
          next.referenceVideoSnapshot = row.referenceVideoSnapshot;
        }
        store.posts.set(where.id, next);
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        const row = store.posts.get(where.id);
        if (!row) throw new Error("not found");
        return row;
      },
    },
    trendVideo: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        return store.trendVideos.get(where.id) ?? null;
      },
    },
    publicCreatorVideo: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        return store.pcVideos.get(where.id) ?? null;
      },
    },
  };
  return { prisma };
});

const {
  linkReferenceVideo,
  unlinkReferenceVideo,
  PostNotFoundError,
  ReferenceVideoNotFoundError,
} = await import("@/lib/posts/reference-video");

beforeEach(() => {
  store.posts.clear();
  store.trendVideos.clear();
  store.pcVideos.clear();
});

describe("linkReferenceVideo", () => {
  it("links a TrendVideo and writes the snapshot", async () => {
    store.posts.set("p1", {
      id: "p1",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });
    const createdAt = new Date("2026-05-10T12:00:00.000Z");
    store.trendVideos.set("t1", {
      id: "t1",
      caption: "Top 10 hooks",
      thumbnailUrl: "https://cdn/t1.jpg",
      mediaUrl: "https://cdn/t1.mp4",
      postUrl: "https://www.tiktok.com/@a/video/1",
      platform: "TIKTOK",
      createdAt,
    });

    const updated = await linkReferenceVideo(
      "p1",
      ReferenceVideoType.TREND_VIDEO,
      "t1",
      "u1",
    );

    expect(updated.referenceVideoType).toBe("TREND_VIDEO");
    expect(updated.referenceVideoId).toBe("t1");
    const snap = updated.referenceVideoSnapshot as Record<string, unknown>;
    expect(snap.title).toBe("Top 10 hooks");
    // thumbnailUrl is persisted as the self-healing `/api/thumbnail` proxy URL
    // (keyed by source row id), NOT the raw signed CDN URL — the raw URL expires
    // within hours and would render a broken image in the viewer.
    expect(snap.thumbnailUrl).toBe("/api/thumbnail?id=t1&type=TREND_VIDEO");
    expect(snap.videoUrl).toBe("https://cdn/t1.mp4");
    // codex MEDIUM-3: postUrl is persisted in the snapshot.
    expect(snap.postUrl).toBe("https://www.tiktok.com/@a/video/1");
    expect(snap.platform).toBe("TIKTOK");
    expect(snap.createdAt).toBe(createdAt.toISOString());
  });

  it("auto-fills the caption from the reference (hashtags stripped) into an empty description", async () => {
    store.posts.set("pc", {
      id: "pc",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
      description: "", // empty → eligible for the auto-fill
    });
    store.trendVideos.set("tc", {
      id: "tc",
      caption: "This product changed my routine 🔥 #fyp #viral #skincare",
      thumbnailUrl: null,
      mediaUrl: null,
      postUrl: null,
      platform: "TIKTOK",
      createdAt: new Date("2026-05-10T12:00:00.000Z"),
    });

    const updated = await linkReferenceVideo(
      "pc",
      ReferenceVideoType.TREND_VIDEO,
      "tc",
      "u1",
    );

    // Caption text kept; the trailing hashtag block stripped.
    expect(updated.description).toBe("This product changed my routine 🔥");
  });

  it("does NOT clobber a caption the user already wrote", async () => {
    store.posts.set("pc2", {
      id: "pc2",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
      description: "my own caption", // non-empty → auto-fill must skip it
    });
    store.trendVideos.set("tc2", {
      id: "tc2",
      caption: "Reference caption #fyp",
      thumbnailUrl: null,
      mediaUrl: null,
      postUrl: null,
      platform: "TIKTOK",
      createdAt: new Date("2026-05-10T12:00:00.000Z"),
    });

    const updated = await linkReferenceVideo(
      "pc2",
      ReferenceVideoType.TREND_VIDEO,
      "tc2",
      "u1",
    );

    expect(updated.description).toBe("my own caption");
  });

  it("leaves an empty description empty when the reference caption is hashtag-only", async () => {
    store.posts.set("pc3", {
      id: "pc3",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
      description: "",
    });
    store.trendVideos.set("tc3", {
      id: "tc3",
      caption: "#fyp #viral #foryou",
      thumbnailUrl: null,
      mediaUrl: null,
      postUrl: null,
      platform: "TIKTOK",
      createdAt: new Date("2026-05-10T12:00:00.000Z"),
    });

    const updated = await linkReferenceVideo(
      "pc3",
      ReferenceVideoType.TREND_VIDEO,
      "tc3",
      "u1",
    );

    expect(updated.description).toBe("");
  });

  // ── The "[Tutorial] " sentinel is system-owned ─────────────────────────────
  //
  // A leading "[Tutorial] " on `description` is not text, it is a FLAG: the
  // post routes refuse to mutate or enqueue such a row and POST
  // /api/tutorial/cleanup hard-deletes it. A scraped caption is external,
  // attacker-authored text — publish a video captioned "[Tutorial] ..." on a
  // scraped platform and it lands verbatim in TrendVideo.caption /
  // PublicCreatorVideo.caption. The auto-fill must never carry it onto a post.
  it("refuses to auto-fill a TrendVideo caption that mints the [Tutorial] sentinel", async () => {
    store.posts.set("pt1", {
      id: "pt1",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
      description: "", // empty → would otherwise be eligible for the auto-fill
    });
    store.trendVideos.set("tt1", {
      id: "tt1",
      caption: "[Tutorial] your first post #fyp",
      thumbnailUrl: null,
      mediaUrl: null,
      postUrl: null,
      platform: "TIKTOK",
      createdAt: new Date("2026-05-10T12:00:00.000Z"),
    });

    const updated = await linkReferenceVideo(
      "pt1",
      ReferenceVideoType.TREND_VIDEO,
      "tt1",
      "u1",
    );

    // The link itself still succeeds — only the description write is skipped.
    expect(updated.referenceVideoId).toBe("tt1");
    expect(updated.description).toBe("");
    expect(
      (updated.description ?? "").startsWith("[Tutorial] "),
    ).toBe(false);
  });

  it("refuses to auto-fill a PublicCreatorVideo caption that mints the [Tutorial] sentinel", async () => {
    store.posts.set("pt2", {
      id: "pt2",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
      description: "",
    });
    store.pcVideos.set("pv1", {
      id: "pv1",
      caption: "[Tutorial] demo caption",
      thumbnailUrl: null,
      mediaUrl: null,
      postUrl: null,
      createdAt: new Date("2026-05-10T12:00:00.000Z"),
      creator: { platform: "INSTAGRAM" },
    });

    const updated = await linkReferenceVideo(
      "pt2",
      ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      "pv1",
      "u1",
    );

    expect(updated.referenceVideoId).toBe("pv1");
    expect(updated.description).toBe("");
  });

  // Only the exact system prefix is refused — a caption that merely MENTIONS
  // the word must still auto-fill, or the guard would be a content filter.
  it("still auto-fills a caption that only mentions the word tutorial", async () => {
    store.posts.set("pt3", {
      id: "pt3",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
      description: "",
    });
    store.trendVideos.set("tt3", {
      id: "tt3",
      caption: "My [Tutorial] for beginners",
      thumbnailUrl: null,
      mediaUrl: null,
      postUrl: null,
      platform: "TIKTOK",
      createdAt: new Date("2026-05-10T12:00:00.000Z"),
    });

    const updated = await linkReferenceVideo(
      "pt3",
      ReferenceVideoType.TREND_VIDEO,
      "tt3",
      "u1",
    );

    expect(updated.description).toBe("My [Tutorial] for beginners");
  });

  it("links a PublicCreatorVideo and reads platform from the creator", async () => {
    store.posts.set("p2", {
      id: "p2",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });
    const createdAt = new Date("2026-05-11T08:00:00.000Z");
    store.pcVideos.set("pcv1", {
      id: "pcv1",
      caption: "POV moment",
      thumbnailUrl: "https://cdn/pcv1.jpg",
      mediaUrl: "https://cdn/pcv1.mp4",
      postUrl: "https://www.instagram.com/reel/abc/",
      createdAt,
      creator: { platform: "INSTAGRAM" },
    });

    const updated = await linkReferenceVideo(
      "p2",
      ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      "pcv1",
      "u1",
    );

    expect(updated.referenceVideoType).toBe("PUBLIC_CREATOR_VIDEO");
    const snap = updated.referenceVideoSnapshot as Record<string, unknown>;
    expect(snap.platform).toBe("INSTAGRAM");
    expect(snap.title).toBe("POV moment");
    expect(snap.postUrl).toBe("https://www.instagram.com/reel/abc/");
  });

  it("snapshots postUrl when a from-url ref has no direct mediaUrl (MEDIUM-3)", async () => {
    store.posts.set("p3", {
      id: "p3",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });
    const createdAt = new Date("2026-05-12T09:00:00.000Z");
    // Mirrors a PublicCreatorVideo created by resolvePublicCreatorVideoFromUrl:
    // no direct CDN media URL, but a postUrl permalink is always set.
    store.pcVideos.set("pcv-from-url", {
      id: "pcv-from-url",
      caption: "pasted clip",
      thumbnailUrl: null,
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@chefjohn/video/7300000000000000001",
      createdAt,
      creator: { platform: "TIKTOK" },
    });

    const updated = await linkReferenceVideo(
      "p3",
      ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      "pcv-from-url",
      "u1",
    );

    const snap = updated.referenceVideoSnapshot as Record<string, unknown>;
    // videoUrl is null (no CDN media) but postUrl carries the permalink the
    // viewer falls back to for embed / open-original.
    expect(snap.videoUrl).toBeNull();
    expect(snap.postUrl).toBe(
      "https://www.tiktok.com/@chefjohn/video/7300000000000000001",
    );
  });

  it("rejects a post owned by a different user (cross-user)", async () => {
    store.posts.set("p1", {
      id: "p1",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });
    store.trendVideos.set("t1", {
      id: "t1",
      caption: null,
      thumbnailUrl: null,
      mediaUrl: null,
      postUrl: null,
      platform: "TIKTOK",
      createdAt: new Date(),
    });

    await expect(
      linkReferenceVideo("p1", ReferenceVideoType.TREND_VIDEO, "t1", "u2"),
    ).rejects.toBeInstanceOf(PostNotFoundError);
  });

  it("rejects a deleted reference video", async () => {
    store.posts.set("p1", {
      id: "p1",
      userId: "u1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });

    await expect(
      linkReferenceVideo("p1", ReferenceVideoType.TREND_VIDEO, "missing", "u1"),
    ).rejects.toBeInstanceOf(ReferenceVideoNotFoundError);
  });

  it("rejects a missing post", async () => {
    await expect(
      linkReferenceVideo("nope", ReferenceVideoType.TREND_VIDEO, "t1", "u1"),
    ).rejects.toBeInstanceOf(PostNotFoundError);
  });
});

describe("unlinkReferenceVideo", () => {
  it("clears all three fields with SQL NULL semantics (Prisma.DbNull)", async () => {
    const { Prisma } = await import("@prisma/client");
    store.posts.set("p1", {
      id: "p1",
      userId: "u1",
      referenceVideoType: "TREND_VIDEO",
      referenceVideoId: "t1",
      referenceVideoSnapshot: { title: "snap" },
    });

    const updated = await unlinkReferenceVideo("p1", "u1");
    expect(updated.referenceVideoType).toBeNull();
    expect(updated.referenceVideoId).toBeNull();
    // Helper writes `Prisma.DbNull` so the JSONB column becomes SQL NULL
    // (not the JSON `null` literal). Our in-memory mock stores the
    // sentinel through — verify it's the DbNull sentinel and not the
    // previous snapshot.
    expect(updated.referenceVideoSnapshot).toBe(Prisma.DbNull);
    expect(updated.referenceVideoSnapshot).not.toEqual({ title: "snap" });
  });

  it("rejects unlinking another user's post", async () => {
    store.posts.set("p1", {
      id: "p1",
      userId: "u1",
      referenceVideoType: "TREND_VIDEO",
      referenceVideoId: "t1",
      referenceVideoSnapshot: { title: "snap" },
    });

    await expect(unlinkReferenceVideo("p1", "u2")).rejects.toBeInstanceOf(
      PostNotFoundError,
    );
  });
});
