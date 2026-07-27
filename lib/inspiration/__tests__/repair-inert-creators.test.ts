import { describe, it, expect } from "vitest";
import {
  classifyInertCohort,
  collisionsResolvedBy,
  inertKeepReasons,
  isRepairableInertUsername,
  planInertCreatorRepair,
  type InertCandidateRow,
} from "@/lib/inspiration/repair-inert-creators";

function row(over: Partial<InertCandidateRow> = {}): InertCandidateRow {
  return {
    id: over.id ?? "c1",
    platform: over.platform ?? "YOUTUBE",
    username: over.username ?? "maria",
    displayName: over.displayName ?? null,
    source: over.source ?? "PLATFORM",
    isPopular: over.isPopular ?? false,
    promotedByAdmin: over.promotedByAdmin ?? false,
    excludedByAdmin: over.excludedByAdmin ?? false,
    popularCampaignId: over.popularCampaignId ?? null,
    videoCount: over.videoCount ?? 0,
    refreshTargetCount: over.refreshTargetCount ?? 0,
    campaignLinkCount: over.campaignLinkCount ?? 0,
    plannerReferenceCount: over.plannerReferenceCount ?? 0,
  };
}

describe("isRepairableInertUsername", () => {
  it("excludes ref: placeholder stubs — PR #1124's script owns and RECOVERS those", () => {
    expect(isRepairableInertUsername("ref:instagram:3917425314200894411")).toBe(
      false,
    );
    expect(isRepairableInertUsername("REF:instagram:123")).toBe(false);
  });

  it("allows every other username", () => {
    expect(isRepairableInertUsername("maria")).toBe(true);
    expect(isRepairableInertUsername("https://www.instagram.com/reels/x/")).toBe(
      true,
    );
  });
});

describe("classifyInertCohort", () => {
  it("classifies a YouTube PLATFORM row even when its username LOOKS like a handle", () => {
    // The whole point: 7 of the 9 unmergeable production fold pairs are
    // one-word channel titles that pass every shape test ("maria", "jake").
    expect(
      classifyInertCohort({
        platform: "YOUTUBE",
        source: "PLATFORM",
        username: "maria",
      }),
    ).toBe("youtube-channel-title");
  });

  it("does NOT touch an ADMIN-curated YouTube row", () => {
    expect(
      classifyInertCohort({
        platform: "YOUTUBE",
        source: "ADMIN",
        username: "beschylifts",
      }),
    ).toBeNull();
  });

  it("classifies a non-handle IG/TikTok username", () => {
    expect(
      classifyInertCohort({
        platform: "INSTAGRAM",
        source: "ADMIN",
        username: "https://www.instagram.com/reels/dysiwk2sotk/",
      }),
    ).toBe("non-handle-username");
    expect(
      classifyInertCohort({
        platform: "TIKTOK",
        source: "ADMIN",
        username: "loki | fitness and health",
      }),
    ).toBe("non-handle-username");
    expect(
      classifyInertCohort({
        platform: "TIKTOK",
        source: "ADMIN",
        username: "maria :)",
      }),
    ).toBe("non-handle-username");
  });

  it("leaves a real IG/TikTok handle alone", () => {
    expect(
      classifyInertCohort({
        platform: "INSTAGRAM",
        source: "ADMIN",
        username: "baio.peter",
      }),
    ).toBeNull();
  });

  it("never classifies a ref: stub, on any platform", () => {
    expect(
      classifyInertCohort({
        platform: "INSTAGRAM",
        source: "ADMIN",
        username: "ref:instagram:3917425314200894411",
      }),
    ).toBeNull();
    expect(
      classifyInertCohort({
        platform: "YOUTUBE",
        source: "PLATFORM",
        username: "ref:youtube:abc",
      }),
    ).toBeNull();
  });
});

describe("inertKeepReasons", () => {
  it("is empty for a provably inert row", () => {
    expect(inertKeepReasons(row())).toEqual([]);
  });

  it.each([
    ["videoCount", { videoCount: 3 }, "videos=3"],
    ["refreshTargetCount", { refreshTargetCount: 1 }, "refreshTargets=1"],
    ["campaignLinkCount", { campaignLinkCount: 2 }, "campaignLinks=2"],
    ["plannerReferenceCount", { plannerReferenceCount: 1 }, "plannerRefs=1"],
    ["isPopular", { isPopular: true }, "isPopular"],
    ["promotedByAdmin", { promotedByAdmin: true }, "promotedByAdmin"],
    ["excludedByAdmin", { excludedByAdmin: true }, "excludedByAdmin"],
    ["popularCampaignId", { popularCampaignId: "camp1" }, "popularCampaignId"],
  ])("spares a row on %s", (_label, over, expected) => {
    expect(inertKeepReasons(row(over as Partial<InertCandidateRow>))).toContain(
      expected,
    );
  });

  it("spares an excludedByAdmin row that is otherwise dead weight", () => {
    // The flag is a deliberate admin tombstone; deleting the row would let the
    // same junk handle be re-added with a clean slate. Same rule as
    // scripts/dedupe-public-creators.ts's safety gate (d).
    expect(inertKeepReasons(row({ excludedByAdmin: true }))).toEqual([
      "excludedByAdmin",
    ]);
  });

  it("reports EVERY reason, not just the first", () => {
    expect(
      inertKeepReasons(row({ videoCount: 2, isPopular: true, campaignLinkCount: 1 })),
    ).toEqual(["videos=2", "campaignLinks=1", "isPopular"]);
  });
});

describe("planInertCreatorRepair", () => {
  it("deletes the inert YouTube PLATFORM shell and keeps its referenced ADMIN twin", () => {
    // This is the exact production shape of all 9 unmergeable fold pairs.
    const admin = row({
      id: "admin",
      platform: "YOUTUBE",
      source: "ADMIN",
      username: "Maria",
      refreshTargetCount: 1,
      campaignLinkCount: 1,
    });
    const platform = row({
      id: "platform",
      platform: "YOUTUBE",
      source: "PLATFORM",
      username: "maria",
    });

    const plan = planInertCreatorRepair([admin, platform]);
    expect(plan.deletes.map((d) => d.row.id)).toEqual(["platform"]);
    // The ADMIN row is a real handle-shaped... no: it's title-shaped, but it
    // is source=ADMIN so it is not this repair's business at all.
    expect(plan.kept).toEqual([]);
  });

  it("reports — never deletes — a non-handle row that a campaign links to", () => {
    const plan = planInertCreatorRepair([
      row({
        id: "linked",
        platform: "TIKTOK",
        source: "ADMIN",
        username: "study hacks w mohammed",
        refreshTargetCount: 1,
        campaignLinkCount: 1,
      }),
    ]);
    expect(plan.deletes).toEqual([]);
    expect(plan.kept).toHaveLength(1);
    expect(plan.kept[0]!.reasons).toEqual(["refreshTargets=1", "campaignLinks=1"]);
    expect(plan.kept[0]!.cohort).toBe("non-handle-username");
  });

  it("ignores healthy rows entirely — neither deleted nor reported", () => {
    const plan = planInertCreatorRepair([
      row({ id: "ok", platform: "INSTAGRAM", source: "ADMIN", username: "natgeo" }),
      row({
        id: "stub",
        platform: "INSTAGRAM",
        source: "ADMIN",
        username: "ref:instagram:123",
      }),
    ]);
    expect(plan.deletes).toEqual([]);
    expect(plan.kept).toEqual([]);
  });

  it("is deterministic — same input, same output", () => {
    const rows = [
      row({ id: "a", username: "alex" }),
      row({ id: "b", username: "jake" }),
      row({ id: "c", username: "maria :)", platform: "TIKTOK", source: "ADMIN" }),
    ];
    expect(planInertCreatorRepair(rows)).toEqual(planInertCreatorRepair(rows));
  });
});

describe("collisionsResolvedBy", () => {
  it("reports a 2-row fold collapsing to 1", () => {
    const rows = [
      { id: "admin", platform: "YOUTUBE", username: "Maria" },
      { id: "platform", platform: "YOUTUBE", username: "maria" },
    ];
    expect(collisionsResolvedBy(rows, new Set(["platform"]))).toEqual([
      { platform: "YOUTUBE", fold: "maria", before: 2, after: 1 },
    ]);
  });

  it("folds on lower(btrim(...)) — the same expression as the DB index", () => {
    const rows = [
      { id: "a", platform: "YOUTUBE", username: "Jiro " },
      { id: "b", platform: "YOUTUBE", username: "jiro" },
    ];
    expect(collisionsResolvedBy(rows, new Set(["a"]))).toEqual([
      { platform: "YOUTUBE", fold: "jiro", before: 2, after: 1 },
    ]);
  });

  it("omits folds the plan does not touch", () => {
    const rows = [
      { id: "a", platform: "YOUTUBE", username: "Jake" },
      { id: "b", platform: "YOUTUBE", username: "jake" },
    ];
    expect(collisionsResolvedBy(rows, new Set())).toEqual([]);
  });

  it("does not treat different platforms as one fold", () => {
    const rows = [
      { id: "a", platform: "YOUTUBE", username: "maria" },
      { id: "b", platform: "TIKTOK", username: "maria" },
    ];
    expect(collisionsResolvedBy(rows, new Set(["a"]))).toEqual([]);
  });
});
