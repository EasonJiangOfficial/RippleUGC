/**
 * The state vocabulary is the port's contract. These pin the MAPPING (V2's
 * seven pool states onto main's columns), the two states that must NOT exist,
 * and the fact that no label carries pool or credit language.
 */
import { describe, it, expect } from "vitest";
import {
  CREATOR_EDITING_STATES,
  CREATOR_EDITING_STATE_META,
  canWithdraw,
  elapsedLabel,
  resolveEditingState,
  rowLabel,
  stateNote,
} from "@/components/creator-editing/editing-queue-format";

const NOW = Date.parse("2026-08-19T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("elapsedLabel", () => {
  it("is coarse and singular-aware", () => {
    expect(elapsedLabel(ago(30_000), NOW)).toBe("just now");
    expect(elapsedLabel(ago(60_000), NOW)).toBe("1 minute ago");
    expect(elapsedLabel(ago(5 * 60_000), NOW)).toBe("5 minutes ago");
    expect(elapsedLabel(ago(3_600_000), NOW)).toBe("1 hour ago");
    expect(elapsedLabel(ago(3 * 86_400_000), NOW)).toBe("3 days ago");
  });

  it("returns null rather than NaN for a missing or broken timestamp", () => {
    expect(elapsedLabel(null, NOW)).toBeNull();
    expect(elapsedLabel("not a date", NOW)).toBeNull();
  });
});

describe("rowLabel", () => {
  it("falls back when a post has no description", () => {
    expect(rowLabel({ description: "   " })).toBe("Untitled post");
  });
  it("truncates instead of blowing out the block", () => {
    expect(rowLabel({ description: "x".repeat(200) })).toHaveLength(90);
  });
});

describe("resolveEditingState — V2's states mapped onto main's columns", () => {
  it("EDITING + NOT_STARTED is the sent-but-not-opened job (V2 AVAILABLE)", () => {
    expect(
      resolveEditingState({ creativePhase: "EDITING", editorState: "NOT_STARTED" }),
    ).toBe("AWAITING_EDITOR");
  });

  it("EDITING + IN_PROGRESS is the editor working (V2 CLAIMED)", () => {
    expect(
      resolveEditingState({ creativePhase: "EDITING", editorState: "IN_PROGRESS" }),
    ).toBe("EDITOR_WORKING");
  });

  it("a revision round is not the same as a first send", () => {
    expect(
      resolveEditingState({
        creativePhase: "EDITING",
        editorState: "NOT_STARTED",
        editRevisionCount: 2,
      }),
    ).toBe("REVISING");
  });

  it("a delivered-but-unaccepted cut is DELIVERED, phase notwithstanding", () => {
    // This is `hasUnacceptedEdit`'s exact condition. Filing it as "waiting"
    // would hide the one row on the page that is HELD from publishing.
    for (const phase of ["EDITING", "FEEDBACK"]) {
      expect(
        resolveEditingState({
          creativePhase: phase,
          videoId: "raw",
          editedVideoId: "cut",
        }),
      ).toBe("DELIVERED");
    }
  });

  it("an accepted cut is IN_USE and stays on the page", () => {
    expect(
      resolveEditingState({
        creativePhase: "FEEDBACK",
        videoId: "cut",
        editedVideoId: "cut",
      }),
    ).toBe("IN_USE");
  });

  it("staged clips on an unsent post are READY_TO_SEND", () => {
    expect(
      resolveEditingState({ creativePhase: "FILMING", editAssetCount: 3 }),
    ).toBe("READY_TO_SEND");
    expect(
      resolveEditingState({ creativePhase: "NOT_STARTED", editAssetCount: 1 }),
    ).toBe("READY_TO_SEND");
  });

  it("drops a post that has nothing to do with an editor", () => {
    expect(resolveEditingState({ creativePhase: "FILMING" })).toBeNull();
    expect(resolveEditingState({ creativePhase: "POSTED" })).toBeNull();
    expect(
      resolveEditingState({ creativePhase: "FEEDBACK", editAssetCount: 2 }),
    ).toBeNull();
  });
});

describe("what did NOT come across from V2", () => {
  it("has no pool state and no timeout state", () => {
    // V2's AVAILABLE/TIMED_OUT_UNCLAIMED/TIMED_OUT_UNDELIVERED/WITHDRAWN/
    // CANCELLED describe an open pool with deadlines and refunds. Main has an
    // ASSIGNED editor, no sweep that writes a timeout, and no credits. A state
    // nothing can produce must not be renderable.
    for (const banned of [
      "TIMED_OUT_UNCLAIMED",
      "TIMED_OUT_UNDELIVERED",
      "CANCELLED",
      "WITHDRAWN",
      "AVAILABLE",
      "CLAIMED",
    ]) {
      expect(CREATOR_EDITING_STATES).not.toContain(banned);
    }
  });

  it("never says credits, refunds, claiming or another editor", () => {
    const copy = CREATOR_EDITING_STATES.flatMap((state) => [
      CREATOR_EDITING_STATE_META[state].label,
      stateNote(
        state,
        {
          editorName: "Sam",
          editStartedAt: ago(3_600_000),
          editorDeliveredAt: ago(3_600_000),
          editRevisionCount: 1,
          editAssetCount: 2,
        },
        NOW,
      ),
    ]).join(" ");
    for (const banned of [
      "credit",
      "refund",
      "Refunded",
      "claim",
      "another editor",
      "pool",
      "—",
    ]) {
      expect(copy.toLowerCase()).not.toContain(banned.toLowerCase());
    }
  });
});

describe("stateNote", () => {
  it("names the editor, and falls back honestly when there is none", () => {
    expect(
      stateNote("EDITOR_WORKING", { editorName: "Sam", editStartedAt: ago(3_600_000) }, NOW),
    ).toBe("Sam started editing 1 hour ago.");
    expect(stateNote("AWAITING_EDITOR", { editorName: null }, NOW)).toBe(
      "Your editor has this and has not started on it yet.",
    );
  });

  it("counts revision ROUNDS, not revisions", () => {
    expect(
      stateNote("REVISING", { editorName: "Sam", editRevisionCount: 1 }, NOW),
    ).toContain("round 2");
  });
});

describe("canWithdraw", () => {
  it("allows a pull-back only before the editor opens it", () => {
    expect(canWithdraw("AWAITING_EDITOR")).toBe(true);
    for (const state of ["READY_TO_SEND", "EDITOR_WORKING", "REVISING", "DELIVERED", "IN_USE"] as const) {
      expect(canWithdraw(state)).toBe(false);
    }
    expect(canWithdraw(null)).toBe(false);
  });

  it("is driven by the state on the wire, which is all a row carries", () => {
    // The row the API returns has `state` and NO `creativePhase`, so a
    // predicate that re-derived from the row silently answered false for every
    // row and the control never rendered. Pin the shape it actually takes.
    const state = resolveEditingState({
      creativePhase: "EDITING",
      editorState: "NOT_STARTED",
    });
    expect(canWithdraw(state)).toBe(true);
  });
});
