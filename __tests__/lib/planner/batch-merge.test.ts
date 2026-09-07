/**
 * THE MERGED BATCH FLOW — one batch answer, and material is OPTIONAL.
 *
 * Owner, 2026-08-23:
 *   *"for batching flow dont make the person uplaod a videos or a video same
 *    with the single video planning flow make the step optional, add auto
 *    editing step too with a toggle thats on by defualt, for batching combine
 *    those 2 options of having vids vs not"*
 *
 * The Plan count screen used to carry THREE answers, and two of them were the
 * same job wearing different words:
 *
 *   "Many at once"          sorted RAW CLIPS into videos and REQUIRED a clip in
 *                           every video before it would continue.
 *   "Videos I already have" took FINISHED videos and made planner rows with no
 *                           caption and no accounts.
 *
 * The distinction only ever existed because uploading was MANDATORY. Once the
 * material step is optional, "I have the footage" and "I do not have it yet"
 * are one flow with one step skipped, which is what the owner asked for.
 *
 * This file pins the two PURE rules that made the merge possible. The screen
 * wiring is pinned in
 * `components/posts/composer/__tests__/batch-entry-and-organiser.test.tsx`.
 */
import { describe, it, expect } from "vitest";

import {
  evaluateBatchHandoff,
  type BatchHandoffGate,
} from "@/lib/planner/batch-handoff";
import {
  canAdvance,
  batchRelaxesPlatforms,
  type ComposerState,
} from "@/lib/planner/composer-steps";
import type { MaterialVideo, StagedMaterial } from "@/lib/planner/material-groups";

const OPEN: BatchHandoffGate = { allowed: true, remainingPostsToday: null };

const material = (n: number): StagedMaterial[] =>
  Array.from({ length: n }, (_, i) => ({
    storagePath: `file-${i}`,
    filename: `clip-${i}.mp4`,
    kind: "VIDEO" as const,
    sizeBytes: 1_000,
  }));

const state = (over: Partial<ComposerState> = {}): ComposerState => ({
  campaignId: "camp-1",
  videoId: null,
  caption: "",
  accountIds: [],
  scheduledAt: "",
  autoEdit: false,
  assetCount: 0,
  settingsGaps: [],
  ...over,
});

// ═══════════════════════════════════════════════════════════════════════════
describe("an empty video is a planned row, not a refusal", () => {
  /**
   * ⛳ THE GATE THAT MADE THE OWNER ASK FOR A FEATURE TO BE DELETED.
   *
   * `VIDEO_WITHOUT_MATERIAL` refused the whole batch with *"2 of these videos
   * have no clips in them. Put a clip in each, or take them off the board."*
   * A creator planning next week has not filmed next week yet, so the batch
   * flow was unusable for the exact job the PLAN path exists to do. Removing
   * it is what lets one card serve both "I have the footage" and "I do not".
   */
  it("a board of empty videos is allowed through", () => {
    const videos: MaterialVideo[] = [
      { id: "video-1", materialPaths: [] },
      { id: "video-2", materialPaths: [] },
      { id: "video-3", materialPaths: [] },
    ];
    const offer = evaluateBatchHandoff(OPEN, videos, []);
    expect(offer.offered).toBe(true);
    expect(offer.offered && offer.blocked).toBeNull();
    expect(offer.offered && offer.videoCount).toBe(3);
  });

  it("a MIXED board — some videos with clips, some without — is allowed through", () => {
    const staged = material(2);
    const videos: MaterialVideo[] = [
      { id: "video-1", materialPaths: [staged[0]!.storagePath] },
      { id: "video-2", materialPaths: [] },
      { id: "video-3", materialPaths: [staged[1]!.storagePath] },
    ];
    const offer = evaluateBatchHandoff(OPEN, videos, staged);
    expect(offer.offered && offer.blocked).toBeNull();
  });

  /**
   * ⚠️ REMOVING ONE GATE MUST NOT REMOVE THE OTHERS. The quantitative rules
   * still refuse a batch as ONE thing before anything is created, and the
   * "one clip in two videos" assembly rule still holds — that one is a real
   * corruption, not a creator who has not filmed yet.
   */
  it("still refuses one clip filed under two videos", () => {
    const staged = material(1);
    const videos: MaterialVideo[] = [
      { id: "video-1", materialPaths: [staged[0]!.storagePath] },
      { id: "video-2", materialPaths: [staged[0]!.storagePath] },
    ];
    const offer = evaluateBatchHandoff(OPEN, videos, staged);
    expect(offer.offered && offer.blocked?.reason).toBe("MATERIAL_IN_TWO_VIDEOS");
  });

  it("still refuses a batch with no editor to send it to", () => {
    const offer = evaluateBatchHandoff(
      { allowed: false, remainingPostsToday: null },
      [{ id: "video-1", materialPaths: [] }],
      [],
    );
    expect(offer.offered).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a batch may be planned before its accounts are chosen", () => {
  /**
   * ⛳ THIS IS HOW THE #1430 CAPABILITY SURVIVES THE MERGE.
   *
   * "Videos I already have" never rode the step machine, so it never met the
   * platforms gate: it created rows with NO accounts and NO caption, and the
   * creator picked the accounts on the row later. Folding it into the batch
   * flow means the batch flow has to allow the same thing, or the merge
   * quietly deletes a shipped feature.
   *
   * The gate is untouched for a SINGLE post, where it is still right: one post
   * with no target can never publish, and the creator is on the screen that
   * fixes it. A planned batch row is a row you come back to.
   */
  it("the platforms step does not block a batch with no accounts", () => {
    expect(canAdvance("platforms", state({ batch: true }))).toBe(true);
  });

  it("the platforms step STILL blocks a single post with no accounts", () => {
    expect(canAdvance("platforms", state())).toBe(false);
    expect(canAdvance("platforms", state({ batch: false }))).toBe(false);
  });

  it("a batch still cannot carry an account whose platform settings are incomplete", () => {
    // The gap is about a control the creator CAN see on this step, so it
    // blocks in a batch exactly as it does for one post. Only the "pick at
    // least one" half is relaxed.
    expect(
      canAdvance(
        "platforms",
        state({
          batch: true,
          accountIds: ["acc-1"],
          settingsGaps: [{ reason: "youtube-title", username: "sunnyhaul" }],
        }),
      ),
    ).toBe(false);
  });
});

// ─── the batch relaxation belongs to the PLAN path only ───────────────────────
//
// `ComposerState.batch` drops "pick at least one account". Right when planning
// — the creator aims the row later — and wrong when posting, because
// POST /api/posts refuses an item with no targets. The composer claimed
// `batch: true` on BOTH paths, so on a Post batch Continue lit up on an empty
// platforms step and every item was then refused at the END of the flow, after
// files, caption and schedule had already been chosen. The gate exists to catch
// that on the screen that fixes it.

describe("batchRelaxesPlatforms — which path may skip account selection", () => {
  it("relaxes a PLAN batch", () => {
    expect(batchRelaxesPlatforms("plan", true)).toBe(true);
  });

  it("does NOT relax a POST batch — those items need targets to publish", () => {
    expect(batchRelaxesPlatforms("post", true)).toBe(false);
  });

  it("never relaxes a single post on either path", () => {
    expect(batchRelaxesPlatforms("plan", false)).toBe(false);
    expect(batchRelaxesPlatforms("post", false)).toBe(false);
  });

  it("does not relax before a path is chosen", () => {
    expect(batchRelaxesPlatforms(null, true)).toBe(false);
  });

  it("a POST batch with no accounts is blocked on the platforms step", () => {
    expect(
      canAdvance(
        "platforms",
        state({ batch: batchRelaxesPlatforms("post", true), accountIds: [] }),
      ),
    ).toBe(false);
  });

  it("a PLAN batch with no accounts still walks through", () => {
    expect(
      canAdvance(
        "platforms",
        state({ batch: batchRelaxesPlatforms("plan", true), accountIds: [] }),
      ),
    ).toBe(true);
  });
});
