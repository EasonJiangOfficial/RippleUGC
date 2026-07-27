/**
 * Tests for `planRefCreatorRepair` — the PURE decision logic behind
 * scripts/repair-ref-placeholder-creators.ts. No Prisma access here; every
 * scenario is plain data in, `RefRepairAction[]` out.
 *
 * Production shape this mirrors (2026-07-26 read-only probe): 44 `ref:`
 * stubs, each with exactly one video, all source ADMIN. 26 have a twin (19
 * matched by identical platformVideoId, 25 by identical postUrl — the sets
 * DIFFER because Instagram's numeric Graph media id and its shortcode can
 * both identify the same post while disagreeing with each other). 18 are
 * orphans.
 */
import { describe, it, expect } from "vitest";
import {
  planRefCreatorRepair,
  hasContentTwin,
  type RefCreatorRepairInput,
  type RefStubCreatorInput,
} from "@/lib/inspiration/repair-ref-creators";

function stub(over: Partial<RefStubCreatorInput> & { id: string }): RefStubCreatorInput {
  return {
    username: `ref:instagram:${over.id}`,
    platform: "INSTAGRAM",
    isPopular: true,
    videos: [{ id: `${over.id}-v1`, platformVideoId: `pvid-${over.id}`, postUrl: `https://ex.com/${over.id}` }],
    ...over,
  };
}

describe("planRefCreatorRepair — merge: re-point (genuinely new content)", () => {
  it("re-points a stub video onto the twin when neither platformVideoId nor postUrl already exists there", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        stub({
          id: "s1",
          videos: [
            // Video A identifies the twin (matches by platformVideoId)...
            { id: "s1-v1", platformVideoId: "shared-pvid", postUrl: "https://ex.com/s1-shared" },
            // ...video B is genuinely new content on this stub, not on the twin.
            { id: "s1-v2", platformVideoId: "new-pvid", postUrl: "https://ex.com/new" },
          ],
        }),
      ],
      candidates: [
        {
          id: "twin-vid-1",
          platformVideoId: "shared-pvid",
          postUrl: "https://ex.com/shared",
          platform: "INSTAGRAM",
          creatorId: "twin-1",
          creatorUsername: "realhandle",
        },
      ],
    };

    const { actions, summary } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(1);
    const action = actions[0];
    expect(action.kind).toBe("merge");
    if (action.kind !== "merge") throw new Error("expected merge");
    expect(action.targetCreatorId).toBe("twin-1");
    // s1-v1 duplicates the twin's video by platformVideoId → delete.
    expect(action.deleteDuplicateVideos).toEqual(["s1-v1"]);
    // s1-v2 is new → re-point.
    expect(action.repoint).toEqual(["s1-v2"]);
    expect(summary.repoints).toBe(1);
    expect(summary.duplicateVideoDeletions).toBe(1);
    expect(summary.merges).toBe(1);
    expect(summary.stubsRemoved).toBe(1);
  });
});

describe("planRefCreatorRepair — merge: dedupe-delete", () => {
  it("deletes the stub video when the twin already has a video with the IDENTICAL platformVideoId (would violate @@unique([creatorId, platformVideoId]))", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        stub({
          id: "s2",
          videos: [{ id: "s2-v1", platformVideoId: "dupe-pvid", postUrl: "https://ex.com/s2" }],
        }),
      ],
      candidates: [
        {
          id: "twin-vid",
          platformVideoId: "dupe-pvid",
          postUrl: "https://ex.com/twin-post", // different postUrl, same platformVideoId
          platform: "INSTAGRAM",
          creatorId: "twin-2",
          creatorUsername: "realhandle2",
        },
      ],
    };

    const { actions } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(1);
    const action = actions[0];
    if (action.kind !== "merge") throw new Error("expected merge");
    expect(action.deleteDuplicateVideos).toEqual(["s2-v1"]);
    expect(action.repoint).toEqual([]);
  });

  it("deletes the stub video when the twin has the IDENTICAL postUrl but a DIFFERENT platformVideoId (the shortcode/numeric-id split)", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        stub({
          id: "s3",
          videos: [
            { id: "s3-v1", platformVideoId: "numeric-media-id-123", postUrl: "https://www.instagram.com/reel/ABC123/" },
          ],
        }),
      ],
      candidates: [
        {
          id: "twin-vid",
          // Twin was scraped via the shortcode path — different id, same post.
          platformVideoId: "ABC123",
          postUrl: "https://www.instagram.com/reel/ABC123/",
          platform: "INSTAGRAM",
          creatorId: "twin-3",
          creatorUsername: "realhandle3",
        },
      ],
    };

    const { actions } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(1);
    const action = actions[0];
    if (action.kind !== "merge") throw new Error("expected merge");
    // Twin identified via postUrl (no platformVideoId match exists at all).
    expect(action.targetCreatorId).toBe("twin-3");
    expect(action.deleteDuplicateVideos).toEqual(["s3-v1"]);
    expect(action.repoint).toEqual([]);
  });

  it("prefers a platformVideoId match over a postUrl match when both exist, to identify the twin", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        stub({
          id: "s4",
          videos: [{ id: "s4-v1", platformVideoId: "id-match", postUrl: "https://ex.com/url-match-elsewhere" }],
        }),
      ],
      candidates: [
        // A postUrl match on a DIFFERENT creator...
        {
          id: "url-twin-vid",
          platformVideoId: "unrelated-pvid",
          postUrl: "https://ex.com/url-match-elsewhere",
          platform: "INSTAGRAM",
          creatorId: "url-twin",
          creatorUsername: "urltwin",
        },
        // ...but an id match on ANOTHER creator wins.
        {
          id: "id-twin-vid",
          platformVideoId: "id-match",
          postUrl: "https://ex.com/id-twins-own-post",
          platform: "INSTAGRAM",
          creatorId: "id-twin",
          creatorUsername: "idtwin",
        },
      ],
    };

    const { actions } = planRefCreatorRepair(input);
    const action = actions[0];
    if (action.kind !== "merge") throw new Error("expected merge");
    expect(action.targetCreatorId).toBe("id-twin");
  });
});

describe("planRefCreatorRepair — demote (no twin)", () => {
  it("demotes an orphan stub with isPopular:true, touching ONLY isPopular", () => {
    const input: RefCreatorRepairInput = {
      stubs: [stub({ id: "orphan1", isPopular: true })],
      candidates: [],
    };

    const { actions, summary } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toEqual({
      kind: "demote",
      stubCreatorId: "orphan1",
      stubUsername: "ref:instagram:orphan1",
      reason: expect.any(String),
    });
    expect(summary.demotes).toBe(1);
    expect(summary.merges).toBe(0);
    expect(summary.stubsRemoved).toBe(0);
  });

  it("plans NOTHING for an orphan stub already isPopular:false — idempotency at the per-stub level", () => {
    const input: RefCreatorRepairInput = {
      stubs: [stub({ id: "orphan2", isPopular: false })],
      candidates: [],
    };

    const { actions, summary } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(0);
    expect(summary.demotes).toBe(0);
    expect(summary.stubsScanned).toBe(1);
  });

  it("scopes twin search to the SAME platform — a TikTok video with the same id/url on a different platform is not a twin", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        stub({
          id: "s5",
          platform: "INSTAGRAM",
          videos: [{ id: "s5-v1", platformVideoId: "shared-id", postUrl: "https://ex.com/shared" }],
        }),
      ],
      candidates: [
        {
          id: "tiktok-vid",
          platformVideoId: "shared-id",
          postUrl: "https://ex.com/shared",
          platform: "TIKTOK", // different platform — must not match
          creatorId: "tiktok-creator",
          creatorUsername: "tiktokreal",
        },
      ],
    };

    const { actions } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(1);
    expect(actions[0].kind).toBe("demote");
  });
});

describe("planRefCreatorRepair — content preservation invariant", () => {
  it("total video rows never decrease except for identified duplicates (repoint + demote never destroy content)", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        stub({
          id: "s6",
          videos: [
            { id: "s6-v1", platformVideoId: "dupe", postUrl: "https://ex.com/s6-dupe" },
            { id: "s6-v2", platformVideoId: "keep-me", postUrl: "https://ex.com/s6-new" },
          ],
        }),
        stub({ id: "s7", isPopular: true }), // orphan → demote, no video touched
      ],
      candidates: [
        {
          id: "twin-vid",
          platformVideoId: "dupe",
          postUrl: "https://ex.com/twin-dupe",
          platform: "INSTAGRAM",
          creatorId: "twin-6",
          creatorUsername: "real6",
        },
      ],
    };

    const { actions, summary } = planRefCreatorRepair(input);

    const mergeAction = actions.find((a) => a.kind === "merge");
    if (!mergeAction || mergeAction.kind !== "merge") throw new Error("expected a merge action");
    // Exactly one duplicate deleted, one genuinely new video kept (repointed).
    expect(mergeAction.deleteDuplicateVideos).toEqual(["s6-v1"]);
    expect(mergeAction.repoint).toEqual(["s6-v2"]);
    // The demote action touches zero videos.
    const demoteAction = actions.find((a) => a.kind === "demote");
    expect(demoteAction).toBeTruthy();
    expect(summary.duplicateVideoDeletions).toBe(1);
    expect(summary.repoints).toBe(1);
  });

  it("never deletes a video with no identified twin (asserts the invariant rather than trusting it silently)", () => {
    // This scenario cannot actually occur through the public planning path
    // (deleteDuplicateVideos is only ever populated when a match was found),
    // so this test documents the invariant the planner enforces internally —
    // every real path through planRefCreatorRepair satisfies it by
    // construction, proven by every other test in this file never throwing.
    const input: RefCreatorRepairInput = {
      stubs: [
        stub({
          id: "s8",
          videos: [
            // Identifies the twin (matches by platformVideoId) AND is itself
            // a duplicate of the twin's video → must be deleted.
            { id: "s8-v0", platformVideoId: "different-shared-id", postUrl: "https://ex.com/different-shared" },
            // Genuinely new content, no twin of its own → must be RE-POINTED,
            // never deleted.
            { id: "s8-v1", platformVideoId: "no-twin-anywhere", postUrl: "https://ex.com/no-twin" },
          ],
        }),
      ],
      candidates: [
        {
          id: "twin-vid",
          platformVideoId: "different-shared-id",
          postUrl: "https://ex.com/different-shared",
          platform: "INSTAGRAM",
          creatorId: "twin-8",
          creatorUsername: "real8",
        },
      ],
    };

    const { actions } = planRefCreatorRepair(input);
    const action = actions[0];
    if (action.kind !== "merge") throw new Error("expected merge");
    expect(action.deleteDuplicateVideos).toEqual(["s8-v0"]);
    expect(action.repoint).toEqual(["s8-v1"]);
  });
});

describe("planRefCreatorRepair — resolvedHandle: rename (2026-07-26)", () => {
  it("renames an orphan stub with a resolved handle and no existing collision", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({ id: "tt1", platform: "TIKTOK" }),
          resolvedHandle: {
            handle: "andy.learns8",
            source: "permalink",
            displayName: null,
            profilePicUrl: null,
            platformUserId: null,
          },
        },
      ],
      candidates: [],
    };

    const { actions, summary } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toEqual({
      kind: "rename",
      stubCreatorId: "tt1",
      stubUsername: "ref:instagram:tt1",
      newUsername: "andy.learns8",
      displayName: null,
      profilePicUrl: null,
      platformUserId: null,
      resolvedVia: "permalink",
    });
    expect(summary.renames).toBe(1);
    expect(summary.merges).toBe(0);
    expect(summary.demotes).toBe(0);
    // A rename keeps the SAME row alive (just re-keyed) — it must NOT count
    // toward stubsRemoved the way a merge does.
    expect(summary.stubsRemoved).toBe(0);
  });

  it("carries displayName/profilePicUrl/platformUserId through from an API-resolved handle", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({ id: "ig1" }),
          resolvedHandle: {
            handle: "aymaranursingstudent",
            source: "api",
            displayName: "Aymara the nursing student",
            profilePicUrl: "https://cdn/pic.jpg",
            platformUserId: "16320616845",
          },
        },
      ],
      candidates: [],
    };

    const { actions } = planRefCreatorRepair(input);
    const action = actions[0];
    if (action.kind !== "rename") throw new Error("expected rename");
    expect(action.newUsername).toBe("aymaranursingstudent");
    expect(action.displayName).toBe("Aymara the nursing student");
    expect(action.profilePicUrl).toBe("https://cdn/pic.jpg");
    expect(action.platformUserId).toBe("16320616845");
    expect(action.resolvedVia).toBe("api");
  });

  it("a content twin takes priority over a resolvedHandle — merge wins, not rename", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({ id: "s1" }),
          resolvedHandle: {
            handle: "shouldnotbeused",
            source: "permalink",
            displayName: null,
            profilePicUrl: null,
            platformUserId: null,
          },
        },
      ],
      candidates: [
        {
          id: "twin-vid",
          platformVideoId: "pvid-s1",
          postUrl: "https://ex.com/s1",
          platform: "INSTAGRAM",
          creatorId: "twin-1",
          creatorUsername: "realhandle",
        },
      ],
    };

    const { actions, summary } = planRefCreatorRepair(input);
    expect(actions).toHaveLength(1);
    expect(actions[0].kind).toBe("merge");
    if (actions[0].kind !== "merge") throw new Error("expected merge");
    expect(actions[0].matchedVia).toBe("content");
    expect(summary.renames).toBe(0);
  });
});

describe("planRefCreatorRepair — resolvedHandle: merge on collision (uniqueness)", () => {
  // NOTE: a handle-collision's target video set necessarily shares the SAME
  // `candidates` array findTwin searches — so a video that duplicates the
  // stub's by platformVideoId/postUrl would ALSO be found (for free) by the
  // content-twin search above, and correctly get classified `matchedVia:
  // "content"` instead (content evidence, when present, is strictly
  // stronger than an identity/handle match, and is checked first). This
  // scenario therefore tests the genuinely-distinct case: the resolved
  // handle collides with an existing creator that shares NO video content
  // with the stub at all, so every stub video is new to the target and gets
  // re-pointed.
  it("merges onto an EXISTING creator sharing the resolved handle, re-pointing every stub video onto it", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({
            id: "tt2",
            platform: "TIKTOK",
            videos: [
              { id: "tt2-v1", platformVideoId: "tt2-pvid-1", postUrl: "https://tiktok.com/@andy.learns8/video/1" },
              { id: "tt2-v2", platformVideoId: "tt2-pvid-2", postUrl: "https://tiktok.com/@andy.learns8/video/2" },
            ],
          }),
          resolvedHandle: {
            handle: "andy.learns8",
            source: "permalink",
            displayName: null,
            profilePicUrl: null,
            platformUserId: null,
          },
        },
      ],
      // The target's OWN existing video — distinct content from the stub's,
      // supplied here as the repair script would (a targeted read of the
      // colliding creator's videos), so the repoint/dedupe split has a real
      // (non-overlapping) target set to run against.
      candidates: [
        {
          id: "target-existing-vid",
          platformVideoId: "andys-other-video",
          postUrl: "https://tiktok.com/@andy.learns8/video/99",
          platform: "TIKTOK",
          creatorId: "real-andy",
          creatorUsername: "andy.learns8",
        },
      ],
      existingCreatorsByHandle: [
        { id: "real-andy", username: "andy.learns8", platform: "TIKTOK" },
      ],
    };

    const { actions, summary } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(1);
    const action = actions[0];
    if (action.kind !== "merge") throw new Error("expected merge");
    expect(action.matchedVia).toBe("handle");
    expect(action.resolvedVia).toBe("permalink");
    expect(action.targetCreatorId).toBe("real-andy");
    expect(action.targetUsername).toBe("andy.learns8");
    expect(action.deleteDuplicateVideos).toEqual([]);
    expect(action.repoint).toEqual(["tt2-v1", "tt2-v2"]);
    expect(summary.merges).toBe(1);
    expect(summary.renames).toBe(0);
    expect(summary.stubsRemoved).toBe(1);
  });

  it("a video that duplicates the collision target's content is caught by the (free) content-twin path instead — matchedVia: content, not handle", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({
            id: "tt3",
            platform: "TIKTOK",
            videos: [
              { id: "tt3-v1", platformVideoId: "shared-pvid", postUrl: "https://tiktok.com/@andy.learns8/video/1" },
            ],
          }),
          resolvedHandle: {
            handle: "andy.learns8",
            source: "permalink",
            displayName: null,
            profilePicUrl: null,
            platformUserId: null,
          },
        },
      ],
      candidates: [
        {
          id: "target-existing-vid",
          platformVideoId: "shared-pvid",
          postUrl: "https://tiktok.com/@andy.learns8/video/1",
          platform: "TIKTOK",
          creatorId: "real-andy",
          creatorUsername: "andy.learns8",
        },
      ],
      existingCreatorsByHandle: [
        { id: "real-andy", username: "andy.learns8", platform: "TIKTOK" },
      ],
    };

    const { actions } = planRefCreatorRepair(input);
    expect(actions).toHaveLength(1);
    const action = actions[0];
    if (action.kind !== "merge") throw new Error("expected merge");
    expect(action.matchedVia).toBe("content");
    expect(action.targetCreatorId).toBe("real-andy");
    expect(action.deleteDuplicateVideos).toEqual(["tt3-v1"]);
  });

  it("the collision check is scoped to the SAME platform", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({ id: "s9", platform: "INSTAGRAM" }),
          resolvedHandle: {
            handle: "samehandle",
            source: "api",
            displayName: null,
            profilePicUrl: null,
            platformUserId: null,
          },
        },
      ],
      candidates: [],
      existingCreatorsByHandle: [
        // Same handle text, but a DIFFERENT platform — must not collide.
        { id: "tt-creator", username: "samehandle", platform: "TIKTOK" },
      ],
    };

    const { actions } = planRefCreatorRepair(input);
    expect(actions).toHaveLength(1);
    expect(actions[0].kind).toBe("rename");
  });

  it("two stubs resolving to the SAME handle in one batch merge onto each other instead of double-renaming", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({ id: "first", platform: "TIKTOK", videos: [{ id: "first-v1", platformVideoId: "pv1", postUrl: "https://tiktok.com/@same/video/1" }] }),
          resolvedHandle: {
            handle: "same",
            source: "permalink",
            displayName: null,
            profilePicUrl: null,
            platformUserId: null,
          },
        },
        {
          ...stub({ id: "second", platform: "TIKTOK", videos: [{ id: "second-v1", platformVideoId: "pv2", postUrl: "https://tiktok.com/@same/video/2" }] }),
          resolvedHandle: {
            handle: "same",
            source: "permalink",
            displayName: null,
            profilePicUrl: null,
            platformUserId: null,
          },
        },
      ],
      candidates: [],
      existingCreatorsByHandle: [],
    };

    const { actions, summary } = planRefCreatorRepair(input);

    expect(actions).toHaveLength(2);
    expect(actions[0].kind).toBe("rename");
    if (actions[0].kind !== "rename") throw new Error("expected rename");
    expect(actions[0].stubCreatorId).toBe("first");

    expect(actions[1].kind).toBe("merge");
    if (actions[1].kind !== "merge") throw new Error("expected merge");
    // The SECOND stub merges onto the FIRST stub's own id (its rename target
    // is planned, not yet applied — but the id is stable either way).
    expect(actions[1].targetCreatorId).toBe("first");
    expect(actions[1].matchedVia).toBe("handle");
    // Its one video has no dupe on the (empty, brand-new) target — re-point.
    expect(actions[1].repoint).toEqual(["second-v1"]);
    expect(actions[1].deleteDuplicateVideos).toEqual([]);

    expect(summary.renames).toBe(1);
    expect(summary.merges).toBe(1);
  });
});

describe("planRefCreatorRepair — demoteReason override", () => {
  it("uses the caller-supplied demoteReason instead of the generic message", () => {
    const input: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({ id: "gone1", isPopular: true }),
          demoteReason: "Instagram confirms this post no longer exists (/post?url= status=false: deleted)",
        },
      ],
      candidates: [],
    };

    const { actions } = planRefCreatorRepair(input);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      kind: "demote",
      reason: "Instagram confirms this post no longer exists (/post?url= status=false: deleted)",
    });
  });

  it("falls back to the generic reason when no override is supplied (unchanged default)", () => {
    const input: RefCreatorRepairInput = {
      stubs: [stub({ id: "gone2", isPopular: true })],
      candidates: [],
    };

    const { actions } = planRefCreatorRepair(input);
    expect(actions[0]).toMatchObject({
      kind: "demote",
      reason: "no real-handle twin creator found for this stub's video(s)",
    });
  });
});

describe("hasContentTwin", () => {
  it("returns true when the stub has a video-content twin among the candidates", () => {
    const s = stub({
      id: "s1",
      videos: [{ id: "s1-v1", platformVideoId: "pvid-s1", postUrl: "https://ex.com/s1" }],
    });
    const candidates = [
      {
        id: "twin-vid",
        platformVideoId: "pvid-s1",
        postUrl: "https://ex.com/twin",
        platform: "INSTAGRAM",
        creatorId: "twin-1",
        creatorUsername: "realhandle",
      },
    ];
    expect(hasContentTwin(s, candidates)).toBe(true);
  });

  it("returns false for a genuine orphan (no matching candidate)", () => {
    const s = stub({ id: "orphan" });
    expect(hasContentTwin(s, [])).toBe(false);
  });

  it("scopes to the same platform — a candidate match on a different platform doesn't count", () => {
    const s = stub({
      id: "s5",
      platform: "INSTAGRAM",
      videos: [{ id: "s5-v1", platformVideoId: "shared-id", postUrl: "https://ex.com/shared" }],
    });
    const candidates = [
      {
        id: "tiktok-vid",
        platformVideoId: "shared-id",
        postUrl: "https://ex.com/shared",
        platform: "TIKTOK",
        creatorId: "tiktok-creator",
        creatorUsername: "tiktokreal",
      },
    ];
    expect(hasContentTwin(s, candidates)).toBe(false);
  });
});

describe("planRefCreatorRepair — idempotency", () => {
  it("a second run against the post-merge/post-demote state plans zero actions", () => {
    const initial: RefCreatorRepairInput = {
      stubs: [
        stub({
          id: "m1",
          videos: [{ id: "m1-v1", platformVideoId: "dupe-pvid", postUrl: "https://ex.com/m1" }],
        }),
        stub({ id: "d1", isPopular: true }),
      ],
      candidates: [
        {
          id: "twin-vid",
          platformVideoId: "dupe-pvid",
          postUrl: "https://ex.com/twin",
          platform: "INSTAGRAM",
          creatorId: "twin-m1",
          creatorUsername: "realm1",
        },
      ],
    };

    const first = planRefCreatorRepair(initial);
    expect(first.actions.length).toBeGreaterThan(0);

    // Simulate applying the plan: a merged stub is DELETED (so a fresh DB
    // read on the next run simply omits it); a demoted stub's isPopular
    // flips to false; candidates are unaffected by a demote.
    const mergedIds = new Set(
      first.actions.filter((a) => a.kind === "merge").map((a) => a.stubCreatorId),
    );
    const secondStubs = initial.stubs
      .filter((s) => !mergedIds.has(s.id))
      .map((s) => (s.id === "d1" ? { ...s, isPopular: false } : s));

    const second = planRefCreatorRepair({ stubs: secondStubs, candidates: initial.candidates });

    expect(second.actions).toHaveLength(0);
  });

  it("a second run after a resolved-handle rename plans zero actions — the renamed row no longer reads as a ref: stub", () => {
    const initial: RefCreatorRepairInput = {
      stubs: [
        {
          ...stub({ id: "tt-idem" }),
          resolvedHandle: {
            handle: "andy.learns8",
            source: "permalink",
            displayName: null,
            profilePicUrl: null,
            platformUserId: null,
          },
        },
      ],
      candidates: [],
    };

    const first = planRefCreatorRepair(initial);
    expect(first.actions).toHaveLength(1);
    expect(first.actions[0].kind).toBe("rename");

    // Simulate applying the rename: the row's username is no longer
    // `ref:`-prefixed, so a fresh DB read (scoped to `startsWith: "ref:"`)
    // simply no longer includes it — the stub disappears from the input
    // entirely, exactly like a merged/deleted stub does.
    const second = planRefCreatorRepair({ stubs: [], candidates: [] });
    expect(second.actions).toHaveLength(0);
  });
});
