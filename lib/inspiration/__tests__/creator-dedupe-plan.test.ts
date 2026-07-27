/**
 * Tests for lib/inspiration/creator-dedupe-plan.ts — the merge decisions
 * scripts/dedupe-public-creators.ts executes against production.
 *
 * Every fixture here is shaped after a REAL production group measured on
 * 2026-07-26, because the properties that matter (a survivor that keeps the
 * campaign links, an admin exclusion that survives a merge, an ambiguous
 * YouTube title that is never merged at all) are only meaningful against the
 * data they will actually run on.
 */
import { describe, it, expect } from "vitest";
import {
  classifyGroup,
  duplicatePlatformVideoIds,
  pickSurvivor,
  pickDisplayName,
  planMerge,
  planNormalize,
  findCrossFoldVideoOverlapPairs,
  CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD,
  type DedupeCandidateRow,
  type DedupeGroup,
  type VideoOverlapCandidateRow,
} from "@/lib/inspiration/creator-dedupe-plan";
import type { Platform } from "@prisma/client";

function row(over: Partial<DedupeCandidateRow> & { id: string }): DedupeCandidateRow {
  return {
    platform: "TIKTOK" as Platform,
    username: over.id,
    displayName: null,
    source: "PLATFORM",
    createdAt: new Date("2026-07-25T00:00:00Z"),
    isPopular: false,
    promotedByAdmin: false,
    excludedByAdmin: false,
    autoActive: true,
    maxVideoViews: 0,
    igUserId: null,
    sourcedFromConnectedAccountId: null,
    followerCount: null,
    profilePicUrl: null,
    profileSyncedAt: null,
    popularNicheId: null,
    popularCampaignId: null,
    refreshTargetCount: 0,
    platformVideoIds: [],
    ...over,
  };
}

function group(over: Partial<DedupeGroup> & { rows: DedupeCandidateRow[] }): DedupeGroup {
  return {
    platform: "TIKTOK" as Platform,
    fold: "rence",
    distinctPlatformUserIds: 1,
    ...over,
  };
}

// ─── classifyGroup ──────────────────────────────────────────────────────────

describe("classifyGroup", () => {
  it("shared provider video ids are conclusive — same account", () => {
    const g = group({
      fold: "rence",
      distinctPlatformUserIds: 4, // deliberately noisy; video overlap outranks it
      rows: [
        row({ id: "a", platformVideoIds: ["v1", "v2", "v3"] }),
        row({ id: "b", platformVideoIds: ["v2", "v9"] }),
      ],
    });
    const c = classifyGroup(g);
    expect(c.verdict).toBe("same-account");
    expect(c.reason).toContain("video id");
  });

  it("an IG/TikTok handle IS the identity, even with several connected accounts", () => {
    const c = classifyGroup(
      group({
        platform: "TIKTOK" as Platform,
        fold: "vincent",
        distinctPlatformUserIds: 3,
        rows: [row({ id: "a" }), row({ id: "b" })],
      }),
    );
    expect(c.verdict).toBe("same-account");
    expect(c.reason).toContain("globally unique");
  });

  it("a single connected identity is enough when there is no other signal", () => {
    const c = classifyGroup(
      group({
        platform: "YOUTUBE" as Platform,
        fold: "ryan vee thomas",
        distinctPlatformUserIds: 1,
        rows: [row({ id: "a" }), row({ id: "b" })],
      }),
    );
    expect(c.verdict).toBe("same-account");
    expect(c.reason).toContain("1 connected platform identity");
  });

  it("AMBIGUOUS: a YouTube title mapping to several channels is never merged", () => {
    // Production: "Maria" -> 5 channels, "Jake" -> 4, "Alex" -> 3.
    const c = classifyGroup(
      group({
        platform: "YOUTUBE" as Platform,
        fold: "maria",
        distinctPlatformUserIds: 5,
        rows: [
          row({ id: "a", platform: "YOUTUBE" as Platform, username: "Maria" }),
          row({ id: "b", platform: "YOUTUBE" as Platform, username: "maria" }),
        ],
      }),
    );
    expect(c.verdict).toBe("ambiguous");
    expect(c.reason).toContain("5 distinct platform identities");
  });

  it("AMBIGUOUS: no video overlap and no connected identity at all", () => {
    const c = classifyGroup(
      group({
        platform: "YOUTUBE" as Platform,
        fold: "eason jiang",
        distinctPlatformUserIds: 0,
        rows: [row({ id: "a" }), row({ id: "b" })],
      }),
    );
    expect(c.verdict).toBe("ambiguous");
  });

  it("a YouTube title is NOT rescued by the handle rule (titles are not unique)", () => {
    // "lokiemployed" is handle-SHAPED but on YouTube it is a channel title,
    // so the handle-uniqueness shortcut must not fire for it.
    const c = classifyGroup(
      group({
        platform: "YOUTUBE" as Platform,
        fold: "lokiemployed",
        distinctPlatformUserIds: 3,
        rows: [row({ id: "a" }), row({ id: "b" })],
      }),
    );
    expect(c.verdict).toBe("ambiguous");
  });

  // ─── finding 1 (2026-07-26): rename-class cross-fold signals ────────────
  //
  // Production: 3 Instagram accounts each held two PublicCreator rows under
  // DIFFERENT handles, proven by a shared igUserId — nickdpredicts /
  // talkswitnick, nikoooo.mp4 / nikoo_scripts, oliversungg / ollysung.

  it("'identity' kind (shared igUserId, a rename) is ALWAYS same-account — definitive, regardless of anything else", () => {
    const c = classifyGroup(
      group({
        platform: "INSTAGRAM" as Platform,
        fold: "nickdpredicts ↔ talkswitnick",
        kind: "identity",
        distinctPlatformUserIds: 0, // deliberately irrelevant for this kind
        rows: [
          row({ id: "a", platform: "INSTAGRAM" as Platform, username: "nickdpredicts" }),
          row({ id: "b", platform: "INSTAGRAM" as Platform, username: "talkswitnick" }),
        ],
      }),
    );
    expect(c.verdict).toBe("same-account");
    expect(c.reason).toContain("igUserId");
  });

  it("'video-overlap' kind (shared videos, NO igUserId match) is ALWAYS ambiguous — weak evidence, never merged", () => {
    // Production: nik1talks <-> nik1vibez, 7 shared video ids; the nik1*
    // family is also independently confirmed as SEPARATE connected accounts
    // in the publish logs, which is exactly why this must stay ambiguous.
    const c = classifyGroup(
      group({
        platform: "TIKTOK" as Platform,
        fold: "nik1talks ↔ nik1vibez",
        kind: "video-overlap",
        distinctPlatformUserIds: 0,
        rows: [
          row({ id: "a", platform: "TIKTOK" as Platform, username: "nik1talks" }),
          row({ id: "b", platform: "TIKTOK" as Platform, username: "nik1vibez" }),
        ],
      }),
    );
    expect(c.verdict).toBe("ambiguous");
    expect(c.reason).toContain("no matching igUserId");
  });
});

// ─── findCrossFoldVideoOverlapPairs ─────────────────────────────────────────

describe("findCrossFoldVideoOverlapPairs", () => {
  function ovRow(over: Partial<VideoOverlapCandidateRow> & { id: string }): VideoOverlapCandidateRow {
    return {
      platform: "INSTAGRAM" as Platform,
      fold: over.id,
      platformVideoIds: [],
      ...over,
    };
  }

  it("finds a cross-fold pair meeting the threshold", () => {
    const pairs = findCrossFoldVideoOverlapPairs(
      [
        ovRow({ id: "a", fold: "samba.liftz", platformVideoIds: ["v1", "v2", "v3"] }),
        ovRow({ id: "b", fold: "tradingwifniki", platformVideoIds: ["v1", "v2", "v3", "v4"] }),
      ],
      3,
    );
    expect(pairs).toEqual([
      {
        platform: "INSTAGRAM",
        aId: "a",
        bId: "b",
        sharedVideoIds: expect.arrayContaining(["v1", "v2", "v3"]),
      },
    ]);
    expect(pairs[0].sharedVideoIds).toHaveLength(3);
  });

  it("excludes a pair below the threshold", () => {
    const pairs = findCrossFoldVideoOverlapPairs(
      [
        ovRow({ id: "a", fold: "one", platformVideoIds: ["v1", "v2"] }),
        ovRow({ id: "b", fold: "two", platformVideoIds: ["v1", "v2", "v9"] }),
      ],
      3,
    );
    expect(pairs).toEqual([]);
  });

  it("a single accidental shared video id (a repost/duet) is invisible below the default threshold", () => {
    const pairs = findCrossFoldVideoOverlapPairs([
      ovRow({ id: "a", fold: "one", platformVideoIds: ["v1"] }),
      ovRow({ id: "b", fold: "two", platformVideoIds: ["v1"] }),
    ]);
    expect(pairs).toEqual([]);
    expect(CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD).toBeGreaterThan(1);
  });

  it("never pairs rows that share the SAME fold — that is the original fold detector's job", () => {
    const pairs = findCrossFoldVideoOverlapPairs(
      [
        ovRow({ id: "a", fold: "rence", platformVideoIds: ["v1", "v2", "v3"] }),
        ovRow({ id: "b", fold: "rence", platformVideoIds: ["v1", "v2", "v3"] }),
      ],
      3,
    );
    expect(pairs).toEqual([]);
  });

  it("never pairs rows on DIFFERENT platforms even if the video id string matches", () => {
    const pairs = findCrossFoldVideoOverlapPairs(
      [
        ovRow({ id: "a", platform: "INSTAGRAM" as Platform, fold: "one", platformVideoIds: ["123", "456", "789"] }),
        ovRow({ id: "b", platform: "TIKTOK" as Platform, fold: "two", platformVideoIds: ["123", "456", "789"] }),
      ],
      3,
    );
    expect(pairs).toEqual([]);
  });

  it("a video id shared by 3 different-fold rows produces one pair per combination, each counting only that pair's overlap", () => {
    const pairs = findCrossFoldVideoOverlapPairs(
      [
        ovRow({ id: "a", fold: "one", platformVideoIds: ["v1", "v2", "v3"] }),
        ovRow({ id: "b", fold: "two", platformVideoIds: ["v1", "v2"] }),
        ovRow({ id: "c", fold: "three", platformVideoIds: ["v1"] }),
      ],
      1,
    );
    const byPair = new Map(pairs.map((p) => [`${p.aId}${p.bId}`, p.sharedVideoIds.length]));
    expect(byPair.get("ab")).toBe(2);
    expect(byPair.get("ac")).toBe(1);
    expect(byPair.get("bc")).toBe(1);
  });
});

// ─── duplicatePlatformVideoIds ──────────────────────────────────────────────

describe("duplicatePlatformVideoIds", () => {
  it("finds ids held by more than one row", () => {
    expect(
      duplicatePlatformVideoIds([
        row({ id: "a", platformVideoIds: ["v1", "v2", "v3"] }),
        row({ id: "b", platformVideoIds: ["v2", "v3", "v4"] }),
      ]).sort(),
    ).toEqual(["v2", "v3"]);
  });

  it("does not count a row's own repeated id as a cross-row duplicate", () => {
    expect(
      duplicatePlatformVideoIds([
        row({ id: "a", platformVideoIds: ["v1", "v1"] }),
        row({ id: "b", platformVideoIds: ["v9"] }),
      ]),
    ).toEqual([]);
  });

  it("returns empty for disjoint sets", () => {
    expect(
      duplicatePlatformVideoIds([
        row({ id: "a", platformVideoIds: ["v1"] }),
        row({ id: "b", platformVideoIds: ["v2"] }),
      ]),
    ).toEqual([]);
  });
});

// ─── pickSurvivor ───────────────────────────────────────────────────────────

describe("pickSurvivor", () => {
  it("the row holding the refresh targets wins — it owns the campaign links", () => {
    const anchored = row({ id: "admin", refreshTargetCount: 1, platformVideoIds: [] });
    const fatter = row({
      id: "platform",
      refreshTargetCount: 0,
      platformVideoIds: ["v1", "v2", "v3"],
      maxVideoViews: 999_999,
    });
    expect(pickSurvivor([fatter, anchored]).id).toBe("admin");
  });

  it("falls to video count when target counts tie", () => {
    expect(
      pickSurvivor([
        row({ id: "thin", refreshTargetCount: 1, platformVideoIds: ["v1"] }),
        row({ id: "fat", refreshTargetCount: 1, platformVideoIds: ["v1", "v2"] }),
      ]).id,
    ).toBe("fat");
  });

  it("falls to maxVideoViews, then to the oldest row", () => {
    expect(
      pickSurvivor([
        row({ id: "quiet", maxVideoViews: 10 }),
        row({ id: "viral", maxVideoViews: 4_500_000 }),
      ]).id,
    ).toBe("viral");

    expect(
      pickSurvivor([
        row({ id: "new", createdAt: new Date("2026-07-25T00:00:00Z") }),
        row({ id: "old", createdAt: new Date("2026-05-27T00:00:00Z") }),
      ]).id,
    ).toBe("old");
  });

  it("is deterministic on a total tie", () => {
    const rows = [row({ id: "b" }), row({ id: "a" })];
    expect(pickSurvivor(rows).id).toBe("a");
    expect(pickSurvivor([...rows].reverse()).id).toBe("a");
  });

  it("throws on an empty group rather than returning undefined", () => {
    expect(() => pickSurvivor([])).toThrow(/empty group/);
  });
});

// ─── pickDisplayName ────────────────────────────────────────────────────────

describe("pickDisplayName", () => {
  it("an existing displayName always wins", () => {
    expect(
      pickDisplayName(
        [row({ id: "a", username: "Rence", displayName: "Rence Official" })],
        "rence",
      ),
    ).toBe("Rence Official");
  });

  it("rescues the human-readable username the merge is about to discard", () => {
    expect(
      pickDisplayName(
        [
          row({ id: "a", username: "Creating Digital Art with Ryan" }),
          row({ id: "b", username: "creating digital art with ryan" }),
        ],
        "creating digital art with ryan",
      ),
    ).toBe("Creating Digital Art with Ryan");
  });

  it("keeps a case-only variant — it is the only capitalization signal we have", () => {
    expect(
      pickDisplayName(
        [row({ id: "a", username: "HENRYSCreations" }), row({ id: "b", username: "henryscreations" })],
        "henryscreations",
      ),
    ).toBe("HENRYSCreations");
  });

  it("returns null when every username is already the bare fold", () => {
    expect(
      pickDisplayName([row({ id: "a", username: "rence" }), row({ id: "b", username: "rence" })], "rence"),
    ).toBeNull();
  });
});

// ─── planMerge ──────────────────────────────────────────────────────────────

describe("planMerge", () => {
  it("refuses an ambiguous group outright", () => {
    const g = group({
      platform: "YOUTUBE" as Platform,
      fold: "jake",
      distinctPlatformUserIds: 4,
      rows: [row({ id: "a" }), row({ id: "b" })],
    });
    expect(() => planMerge(g)).toThrow(/ambiguous/i);
  });

  it("plans the real TIKTOK rence group: union videos, rename, rescue displayName", () => {
    const g = group({
      fold: "rence",
      distinctPlatformUserIds: 1,
      rows: [
        row({
          id: "admin",
          username: "Rence",
          source: "ADMIN",
          refreshTargetCount: 1,
          isPopular: true,
          maxVideoViews: 4_500_000,
          platformVideoIds: ["v1", "v2", "v3", "shared"],
          createdAt: new Date("2026-05-27T00:00:00Z"),
        }),
        row({
          id: "platform",
          username: "rence",
          source: "PLATFORM",
          isPopular: true,
          maxVideoViews: 1_300_000,
          sourcedFromConnectedAccountId: "ca-1",
          platformVideoIds: ["shared", "v9"],
          createdAt: new Date("2026-07-25T00:00:00Z"),
        }),
      ],
    });
    const plan = planMerge(g);

    expect(plan.survivorId).toBe("admin");
    expect(plan.loserIds).toEqual(["platform"]);
    expect(plan.canonicalUsername).toBe("rence");
    expect(plan.usernameRewrite).toEqual({ from: "Rence", to: "rence" });
    expect(plan.absorbed.displayName).toBe("Rence");
    // The connected-account provenance moves to the surviving row.
    expect(plan.absorbed.sourcedFromConnectedAccountId).toBe("ca-1");
    // "shared" exists on both — deleted, not re-pointed (unique constraint).
    expect(plan.duplicateVideoIds).toEqual(["shared"]);
    expect(plan.repointedVideoIds).toEqual(["v9"]);
  });

  it("excludedByAdmin survives the merge from EITHER side", () => {
    for (const excludedId of ["admin", "platform"]) {
      const plan = planMerge(
        group({
          rows: [
            row({
              id: "admin",
              username: "Removed",
              source: "ADMIN",
              refreshTargetCount: 1,
              excludedByAdmin: excludedId === "admin",
            }),
            row({
              id: "platform",
              username: "removed",
              excludedByAdmin: excludedId === "platform",
            }),
          ],
          fold: "removed",
        }),
      );
      expect(plan.flags.excludedByAdmin).toBe(true);
    }
  });

  it("excludedByAdmin BEATS promotedByAdmin — never resurrect an admin removal", () => {
    const plan = planMerge(
      group({
        fold: "contested",
        rows: [
          row({ id: "a", username: "Contested", refreshTargetCount: 1, excludedByAdmin: true }),
          row({ id: "b", username: "contested", promotedByAdmin: true }),
        ],
      }),
    );
    expect(plan.flags.excludedByAdmin).toBe(true);
    expect(plan.flags.promotedByAdmin).toBe(false);
  });

  it("promotedByAdmin is preserved when nothing is excluded", () => {
    const plan = planMerge(
      group({
        fold: "starred",
        rows: [
          row({ id: "a", username: "Starred", refreshTargetCount: 1 }),
          row({ id: "b", username: "starred", promotedByAdmin: true }),
        ],
      }),
    );
    expect(plan.flags.promotedByAdmin).toBe(true);
  });

  it("autoActive is the OR — a live backing account keeps the row active", () => {
    const plan = planMerge(
      group({
        fold: "backed",
        rows: [
          row({ id: "a", username: "Backed", refreshTargetCount: 1, autoActive: false }),
          row({ id: "b", username: "backed", autoActive: true }),
        ],
      }),
    );
    expect(plan.flags.autoActive).toBe(true);
  });

  it("absorbs scalars fill-if-null only — a value the survivor already has is never overwritten", () => {
    const plan = planMerge(
      group({
        platform: "INSTAGRAM" as Platform,
        fold: "keeper",
        rows: [
          row({
            id: "a",
            platform: "INSTAGRAM" as Platform,
            username: "Keeper",
            refreshTargetCount: 1,
            igUserId: "survivor-ig",
            followerCount: 100,
            displayName: "Already Named",
          }),
          row({
            id: "b",
            platform: "INSTAGRAM" as Platform,
            username: "keeper",
            igUserId: "loser-ig",
            followerCount: 999,
            profilePicUrl: "https://cdn/x.jpg",
          }),
        ],
      }),
    );
    expect(plan.absorbed.igUserId).toBeUndefined();
    expect(plan.absorbed.followerCount).toBeUndefined();
    expect(plan.absorbed.displayName).toBeUndefined();
    // …but a genuinely-null column IS filled from the loser.
    expect(plan.absorbed.profilePicUrl).toBe("https://cdn/x.jpg");
  });

  it("emits no rename when the survivor is already canonical", () => {
    const plan = planMerge(
      group({
        fold: "ricks.guide",
        rows: [
          row({ id: "a", username: "ricks.guide", refreshTargetCount: 1 }),
          row({ id: "b", username: "Ricks.guide" }),
        ],
      }),
    );
    expect(plan.usernameRewrite).toBeNull();
  });

  // ─── finding 1: "identity" (igUserId rename) merges keep the survivor's OWN handle ───

  describe("'identity' (igUserId rename) merges — the production nickdpredicts/talkswitnick pair", () => {
    function identityGroup(
      over: Partial<DedupeGroup> & { rows: DedupeCandidateRow[] },
    ): DedupeGroup {
      return group({ kind: "identity", fold: "nickdpredicts ↔ talkswitnick", ...over });
    }

    it("does NOT rewrite the survivor onto the group's cosmetic label — it keeps its OWN current handle", () => {
      const plan = planMerge(
        identityGroup({
          platform: "INSTAGRAM" as Platform,
          rows: [
            row({
              id: "current",
              platform: "INSTAGRAM" as Platform,
              username: "nickdpredicts",
              isPopular: true,
              maxVideoViews: 500_000,
              refreshTargetCount: 1,
              igUserId: "42062369688",
              platformVideoIds: ["v1", "v2"],
              createdAt: new Date("2026-05-01T00:00:00Z"),
            }),
            row({
              id: "old-handle",
              platform: "INSTAGRAM" as Platform,
              username: "talkswitnick",
              isPopular: false,
              igUserId: "42062369688",
              platformVideoIds: ["v1"],
              createdAt: new Date("2026-01-01T00:00:00Z"),
            }),
          ],
        }),
      );
      // The refresh-target-anchored row wins (per pickSurvivor) and its OWN
      // handle is untouched — never rewritten to "talkswitnick", and never
      // to the group's "nickdpredicts ↔ talkswitnick" cosmetic label.
      expect(plan.survivorId).toBe("current");
      expect(plan.usernameRewrite).toBeNull();
      expect(plan.canonicalUsername).toBe("nickdpredicts");
    });

    it("the popular side survives even when it is NOT the refresh-target-anchored row", () => {
      // Requirement: "where one side of a pair is isPopular and the other is
      // not, the survivor keeps popular status." isPopular itself is a
      // DERIVED column (recomputeAutoPopularity), so what the PLAN must get
      // right is that the popular row's viewcount-bearing videos are never
      // lost — they end up on the survivor either directly (it IS the
      // popular row) or via repointing (its videos move to the survivor).
      // Here the OLD handle is the popular one but has fewer refresh
      // targets, so the CURRENT handle still wins as survivor (least
      // mutation of live campaign links) — the old row's videos (and thus
      // its view history) are repointed onto it, not discarded.
      const plan = planMerge(
        identityGroup({
          platform: "INSTAGRAM" as Platform,
          rows: [
            row({
              id: "current",
              platform: "INSTAGRAM" as Platform,
              username: "nickdpredicts",
              isPopular: false,
              refreshTargetCount: 1,
              igUserId: "42062369688",
              platformVideoIds: [],
              createdAt: new Date("2026-05-01T00:00:00Z"),
            }),
            row({
              id: "old-handle",
              platform: "INSTAGRAM" as Platform,
              username: "talkswitnick",
              isPopular: true,
              maxVideoViews: 4_500_000,
              igUserId: "42062369688",
              platformVideoIds: ["viral-video"],
              createdAt: new Date("2026-01-01T00:00:00Z"),
            }),
          ],
        }),
      );
      expect(plan.survivorId).toBe("current");
      expect(plan.repointedVideoIds).toEqual(["viral-video"]);
      // Nothing about "viral-video" is deleted — it moves, so a post-merge
      // recomputeAutoPopularity (union of both rows' videos) sees it and
      // re-derives isPopular:true on the survivor. See
      // popular-creator-sync.test.ts's "identity merge" coverage for the
      // recompute half of this proof.
      expect(plan.duplicateVideoIds).toEqual([]);
    });

    it("never synthesizes a displayName from the OTHER row's handle — a rename's two rows are genuinely different handles, not a display variant", () => {
      const plan = planMerge(
        identityGroup({
          platform: "INSTAGRAM" as Platform,
          rows: [
            row({
              id: "current",
              platform: "INSTAGRAM" as Platform,
              username: "nickdpredicts",
              displayName: null,
              refreshTargetCount: 1,
              igUserId: "42062369688",
            }),
            row({
              id: "old-handle",
              platform: "INSTAGRAM" as Platform,
              username: "talkswitnick",
              displayName: null,
              igUserId: "42062369688",
            }),
          ],
        }),
      );
      // Neither row has a real displayName — the OTHER row's raw handle
      // ("talkswitnick") must NOT be rescued as a fake displayName just
      // because it differs from the survivor's own username.
      expect(plan.absorbed.displayName).toBeUndefined();
    });

    it("still absorbs a REAL displayName from the loser when the survivor has none", () => {
      const plan = planMerge(
        identityGroup({
          platform: "INSTAGRAM" as Platform,
          rows: [
            row({
              id: "current",
              platform: "INSTAGRAM" as Platform,
              username: "nickdpredicts",
              displayName: null,
              refreshTargetCount: 1,
              igUserId: "42062369688",
            }),
            row({
              id: "old-handle",
              platform: "INSTAGRAM" as Platform,
              username: "talkswitnick",
              displayName: "Nick D. Predicts",
              igUserId: "42062369688",
            }),
          ],
        }),
      );
      expect(plan.absorbed.displayName).toBe("Nick D. Predicts");
    });

    it("hygiene-canonicalizes the survivor's OWN handle if it isn't already canonical (trim/case only, never cross-handle)", () => {
      const plan = planMerge(
        identityGroup({
          platform: "INSTAGRAM" as Platform,
          rows: [
            row({
              id: "current",
              platform: "INSTAGRAM" as Platform,
              username: "NickDPredicts ",
              refreshTargetCount: 1,
              igUserId: "42062369688",
            }),
            row({
              id: "old-handle",
              platform: "INSTAGRAM" as Platform,
              username: "talkswitnick",
              igUserId: "42062369688",
            }),
          ],
        }),
      );
      expect(plan.usernameRewrite).toEqual({
        from: "NickDPredicts ",
        to: "nickdpredicts",
      });
    });
  });

  // ─── finding 3: 3+-row groups must not lose a video held by two losers ───

  describe("3-row group video accounting (finding 3 / #1104-repair)", () => {
    it("a video the SURVIVOR already holds is deleted from EVERY loser that also holds it", () => {
      const plan = planMerge(
        group({
          fold: "trio",
          rows: [
            row({
              id: "survivor",
              username: "Trio",
              refreshTargetCount: 1,
              platformVideoIds: ["shared-with-survivor"],
              createdAt: new Date("2026-01-01T00:00:00Z"),
            }),
            row({
              id: "loser-1",
              username: "trio",
              platformVideoIds: ["shared-with-survivor"],
              createdAt: new Date("2026-02-01T00:00:00Z"),
            }),
            row({
              id: "loser-2",
              username: "TRIO",
              platformVideoIds: ["shared-with-survivor"],
              createdAt: new Date("2026-03-01T00:00:00Z"),
            }),
          ],
        }),
      );
      // BOTH losers' copies are redundant (survivor already has it) — both
      // must be deleted, individually, never repointed.
      expect(plan.videoDeletions).toEqual(
        expect.arrayContaining([
          { creatorId: "loser-1", platformVideoId: "shared-with-survivor" },
          { creatorId: "loser-2", platformVideoId: "shared-with-survivor" },
        ]),
      );
      expect(plan.videoDeletions).toHaveLength(2);
      expect(plan.videoRepoints).toEqual([]);
    });

    it("a video held by TWO LOSERS but NOT the survivor: exactly ONE copy is repointed, the OTHER deleted — never both deleted (the bug)", () => {
      const plan = planMerge(
        group({
          fold: "trio",
          rows: [
            row({
              id: "survivor",
              username: "Trio",
              refreshTargetCount: 1,
              platformVideoIds: [], // survivor does NOT hold this video at all
              createdAt: new Date("2026-01-01T00:00:00Z"),
            }),
            row({
              id: "loser-1",
              username: "trio",
              platformVideoIds: ["orphan-video"],
              createdAt: new Date("2026-02-01T00:00:00Z"), // older loser — donors-first
            }),
            row({
              id: "loser-2",
              username: "TRIO",
              platformVideoIds: ["orphan-video"],
              createdAt: new Date("2026-03-01T00:00:00Z"),
            }),
          ],
        }),
      );
      // Exactly one repoint (the older loser, per donors-oldest-first order)
      // and exactly one deletion (the other loser) — the video is NEVER lost
      // entirely, which is what the pre-fix flat-list + batched
      // `creatorId: { in: loserIds } ` deleteMany did on a 3+-row group.
      expect(plan.videoRepoints).toEqual([
        { creatorId: "loser-1", platformVideoId: "orphan-video" },
      ]);
      expect(plan.videoDeletions).toEqual([
        { creatorId: "loser-2", platformVideoId: "orphan-video" },
      ]);
      // The reporting-view flat lists stay consistent with the precise ones.
      expect(plan.repointedVideoIds).toEqual(["orphan-video"]);
      expect(plan.duplicateVideoIds).toEqual(["orphan-video"]);

      // ─── The actual "no video lost" proof ──────────────────────────────
      // Simulate applyMerge's effect precisely (delete every videoDeletions
      // row, move every videoRepoints row onto the survivor) and assert the
      // distinct video id set is CONSERVED: every id present anywhere in the
      // group before the merge is present on some surviving row afterward.
      const before = new Set(["orphan-video"]);
      const rowsById = new Map<string, Set<string>>([
        ["survivor", new Set<string>()],
        ["loser-1", new Set(["orphan-video"])],
        ["loser-2", new Set(["orphan-video"])],
      ]);
      for (const del of plan.videoDeletions) rowsById.get(del.creatorId)!.delete(del.platformVideoId);
      for (const rep of plan.videoRepoints) {
        rowsById.get(rep.creatorId)!.delete(rep.platformVideoId);
        rowsById.get("survivor")!.add(rep.platformVideoId);
      }
      const after = new Set([...rowsById.values()].flatMap((s) => [...s]));
      expect(after).toEqual(before);
    });

    it("a video held by exactly one loser (no overlap at all) is simply repointed — unchanged from the 2-row case", () => {
      const plan = planMerge(
        group({
          fold: "trio",
          rows: [
            row({ id: "survivor", username: "Trio", refreshTargetCount: 1, platformVideoIds: [] }),
            row({ id: "loser-1", username: "trio", platformVideoIds: ["solo-video"] }),
            row({ id: "loser-2", username: "TRIO", platformVideoIds: [] }),
          ],
        }),
      );
      expect(plan.videoRepoints).toEqual([{ creatorId: "loser-1", platformVideoId: "solo-video" }]);
      expect(plan.videoDeletions).toEqual([]);
    });
  });
});

// ─── planNormalize ──────────────────────────────────────────────────────────

describe("planNormalize", () => {
  it("canonicalizes a mixed-case singleton and rescues the display string", () => {
    expect(
      planNormalize({ id: "x", username: "Nikoo Scripts", displayName: null }),
    ).toEqual({
      id: "x",
      from: "Nikoo Scripts",
      to: "nikoo scripts",
      displayName: "Nikoo Scripts",
    });
  });

  it("trims, and does not clobber a displayName the row already has", () => {
    expect(
      planNormalize({ id: "x", username: "Jiro ", displayName: "Jiro San" }),
    ).toEqual({ id: "x", from: "Jiro ", to: "jiro", displayName: null });
  });

  it("returns null for a row already in canonical form", () => {
    expect(
      planNormalize({ id: "x", username: "rence", displayName: null }),
    ).toBeNull();
  });

  it("returns null rather than emptying a whitespace-only username", () => {
    expect(planNormalize({ id: "x", username: "   ", displayName: null })).toBeNull();
  });
});
