/**
 * Tests for the RESTRICTED planner projection (lib/planner/viewer-projection.ts).
 *
 * This is the money-/account-safety chokepoint for the editor + VA planners, so
 * the assertions are deliberately NEGATIVE: they FAIL loudly if a future change
 * widens the select or the mapped row to leak hashtags, connected accounts /
 * tokens, or pay.
 *
 * Pinned:
 *  - VIEWER_POST_SELECT never selects hashtags / firstComment / targets /
 *    connectedAccount / any pay column.
 *  - projectViewerPost SHOWS caption + script + reference; carries NO leaky key.
 *  - includeVideoUrl gates the raw video url (editor yes / VA no) — thumbnail
 *    always.
 *  - buildViewerPlanner derives campaigns from the rows and de-dupes them.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

import {
  VIEWER_POST_SELECT,
  projectViewerPost,
  buildViewerPlanner,
  type ProjectableScheduledPost,
} from "@/lib/planner/viewer-projection";

function row(over: Partial<ProjectableScheduledPost> = {}): ProjectableScheduledPost {
  return {
    id: "post-1",
    userId: "creator-a",
    status: "SCHEDULED",
    creativePhase: "EDITING",
    description: "Caption text here",
    script: "Hook, then payoff",
    scheduledAt: new Date("2026-07-03T09:00:00.000Z"),
    campaignId: "camp-1",
    sortOrder: 42,
    editorState: "IN_PROGRESS",
    editNetMs: 0,
    editBreakCount: 0,
    referenceVideoType: "TREND_VIDEO",
    referenceVideoId: "ref-1",
    referenceVideoSnapshot: { title: "Ref", thumbnailUrl: null },
    video: {
      id: "vid-1",
      filename: "clip.mp4",
      durationSec: 30,
      storagePath: "videos/vid-1.mp4",
      thumbnailPath: "thumbs/vid-1.jpg",
    },
    campaign: {
      id: "camp-1",
      name: "Summer",
      color: "#ff0000",
      brandId: "brand-1",
      brand: { id: "brand-1", brandName: "Acme" },
    },
    ...over,
  };
}

describe("VIEWER_POST_SELECT", () => {
  it("does NOT select hashtags, firstComment, targets, or any account field", () => {
    const keys = Object.keys(VIEWER_POST_SELECT);
    expect(keys).not.toContain("hashtags");
    expect(keys).not.toContain("firstComment");
    expect(keys).not.toContain("targets");
    expect(keys).not.toContain("connectedAccount");
    // No pay column requested.
    for (const k of keys) {
      expect(k.toLowerCase()).not.toMatch(/pay|earn|payout|amount|price|revenue|token/);
    }
  });

  it("still selects the fields the editor legitimately needs", () => {
    const keys = Object.keys(VIEWER_POST_SELECT);
    expect(keys).toEqual(
      expect.arrayContaining([
        "description",
        "script",
        "referenceVideoType",
        "referenceVideoId",
        "referenceVideoSnapshot",
        "video",
        "campaign",
      ]),
    );
  });
});

describe("projectViewerPost", () => {
  it("SHOWS caption, script, and reference video (read fields present)", () => {
    const out = projectViewerPost(row(), true);
    expect(out.description).toBe("Caption text here");
    expect(out.script).toBe("Hook, then payoff");
    expect(out.referenceVideoType).toBe("TREND_VIDEO");
    expect(out.referenceVideoId).toBe("ref-1");
    expect(out.referenceVideoSnapshot).toEqual({ title: "Ref", thumbnailUrl: null });
  });

  it("carries NO hashtags / accounts / tokens / pay key (money-safe)", () => {
    const out = projectViewerPost(row(), true);
    const keys = Object.keys(out).join(" ").toLowerCase();
    expect(keys).not.toMatch(
      /hashtag|firstcomment|target|connectedaccount|token|pay|earn|payout|amount|price|revenue|username|handle/,
    );
    // Belt-and-braces: a leaked field smuggled onto the input row must NOT be
    // copied through by a blind spread.
    const smuggled = projectViewerPost(
      { ...row(), hashtags: "#leak", targets: [{ id: "t1" }] } as unknown as ProjectableScheduledPost,
      true,
    );
    expect((smuggled as unknown as Record<string, unknown>).hashtags).toBeUndefined();
    expect((smuggled as unknown as Record<string, unknown>).targets).toBeUndefined();
  });

  it("editors get the raw video url; the thumbnail is always present", () => {
    const out = projectViewerPost(row(), true);
    expect(out.video?.url).toBe("https://cdn.example.com/videos/vid-1.mp4");
    expect(out.video?.thumbnailUrl).toBe("https://cdn.example.com/thumbs/vid-1.jpg");
  });

  it("VAs never receive the raw video url (thumbnail only)", () => {
    const out = projectViewerPost(row(), false);
    expect(out.video?.url).toBeNull();
    expect(out.video?.thumbnailUrl).toBe("https://cdn.example.com/thumbs/vid-1.jpg");
  });

  it("coerces an unknown editorState to NOT_STARTED", () => {
    const out = projectViewerPost(row({ editorState: "GARBAGE" }), true);
    expect(out.editorState).toBe("NOT_STARTED");
  });
});

describe("buildViewerPlanner", () => {
  it("derives campaigns from the rows and de-dupes by campaign id", () => {
    const rows = [
      row({ id: "p1", campaign: { id: "c1", name: "A", color: "#111", brandId: null, brand: null } }),
      row({ id: "p2", campaign: { id: "c1", name: "A", color: "#111", brandId: null, brand: null } }),
      row({ id: "p3", campaign: { id: "c2", name: "B", color: "#222", brandId: null, brand: null } }),
    ];
    const planner = buildViewerPlanner(rows, true);
    expect(planner.posts).toHaveLength(3);
    expect(planner.campaigns.map((c) => c.id).sort()).toEqual(["c1", "c2"]);
  });

  it("the whole payload is free of leaky keys", () => {
    const planner = buildViewerPlanner([row()], false);
    const json = JSON.stringify(planner).toLowerCase();
    expect(json).not.toMatch(/hashtag|firstcomment|"targets"|connectedaccount|"token"|payout|"pay"/);
  });
});
