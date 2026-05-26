/**
 * Tests for lib/planner/orphan-filter.ts — hides ScheduledPost rows left
 * behind by the pre-hotfix-#27 optimistic-draft path.
 */
import { describe, it, expect } from "vitest";
import { isOrphanDraft } from "@/lib/planner/orphan-filter";
import type { PlannerPost } from "@/lib/planner/grouping";

function makePost(overrides: Partial<PlannerPost> = {}): PlannerPost {
  return {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "",
    scheduledAt: "2026-05-26T09:00:00.000Z",
    campaignId: null,
    video: null,
    targets: [],
    ...overrides,
  };
}

describe("isOrphanDraft", () => {
  it("hides a row with empty description + no video + no targets + NOT_STARTED", () => {
    expect(isOrphanDraft(makePost())).toBe(true);
  });

  it("hides a row with null description (same as empty)", () => {
    expect(isOrphanDraft(makePost({ description: null }))).toBe(true);
  });

  it("hides a row with whitespace-only description", () => {
    expect(isOrphanDraft(makePost({ description: "   \n  " }))).toBe(true);
  });

  it("keeps a row with a real description", () => {
    expect(
      isOrphanDraft(makePost({ description: "Real copy here" })),
    ).toBe(false);
  });

  it("keeps a row that has a video attached", () => {
    expect(
      isOrphanDraft(
        makePost({ video: { id: "v-1", thumbnailUrl: null } }),
      ),
    ).toBe(false);
  });

  it("keeps a row that has at least one platform target", () => {
    expect(
      isOrphanDraft(
        makePost({
          targets: [
            { viewCount: null, connectedAccount: { platform: "tiktok" } },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("keeps a row that has moved past NOT_STARTED, even if otherwise empty", () => {
    expect(
      isOrphanDraft(makePost({ creativePhase: "FILMING" })),
    ).toBe(false);
    expect(
      isOrphanDraft(makePost({ creativePhase: "EDITING" })),
    ).toBe(false);
    expect(
      isOrphanDraft(makePost({ creativePhase: "FEEDBACK" })),
    ).toBe(false);
    expect(
      isOrphanDraft(makePost({ creativePhase: "POSTED" })),
    ).toBe(false);
  });

  it("treats missing targets array same as empty", () => {
    const post = makePost();
    delete (post as { targets?: unknown }).targets;
    expect(isOrphanDraft(post)).toBe(true);
  });

  it("treats missing creativePhase as NOT orphan (defensive — avoid hiding unknown shapes)", () => {
    const post = makePost();
    delete (post as { creativePhase?: unknown }).creativePhase;
    expect(isOrphanDraft(post)).toBe(false);
  });
});
