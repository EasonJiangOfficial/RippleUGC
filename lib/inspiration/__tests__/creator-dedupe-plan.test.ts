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
  type DedupeCandidateRow,
  type DedupeGroup,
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
