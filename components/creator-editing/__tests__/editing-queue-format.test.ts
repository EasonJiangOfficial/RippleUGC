/**
 * The state vocabulary is the port's contract. These pin the MAPPING (V2's
 * seven pool states onto main's columns), the two states that must NOT exist,
 * and the fact that no label carries pool or credit language.
 */
import { describe, it, expect } from "vitest";
import {
  CREATOR_EDITING_STATES,
  EDITING_TABS,
  editingTab,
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

/** A named job's clock. Since 2026-10-13 it, not the Editing column, says
 * the clips are with an editor (lib/posts/editor-hold.ts). */
const OUT = new Date("2099-01-01T00:00:00Z");

describe("resolveEditingState — V2's states mapped onto main's columns", () => {
  it("EDITING + NOT_STARTED is the sent-but-not-opened job (V2 AVAILABLE)", () => {
    expect(
      resolveEditingState({ creativePhase: "EDITING", editorState: "NOT_STARTED", editClaimDueAt: OUT }),
    ).toBe("AWAITING_EDITOR");
  });

  it("EDITING + IN_PROGRESS is the editor working (V2 CLAIMED)", () => {
    expect(
      resolveEditingState({ creativePhase: "EDITING", editorState: "IN_PROGRESS", editDeliveryDueAt: OUT }),
    ).toBe("EDITOR_WORKING");
  });

  it("a revision round is not the same as a first send", () => {
    expect(
      resolveEditingState({
        creativePhase: "EDITING",
        editorState: "NOT_STARTED",
        editRevisionCount: 2,
        editDeliveryDueAt: OUT,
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
    // MOVED (F1, 2026-10-13): a Feedback card WITH staged clips is now
    // READY_TO_SEND (the column is a label); without clips it is nothing.
    expect(
      resolveEditingState({ creativePhase: "FEEDBACK", editAssetCount: 0 }),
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
      editClaimDueAt: OUT,
    });
    expect(canWithdraw(state)).toBe(true);
  });
});

/**
 * ═══ THE JOB PREDICATE ══════════════════════════════════════════════════════
 * Owner, 2026-08-20: *"there should only be editing jobs showing with video
 * videos, videos requested to be edited ect, not past videos that were psoted
 * that werent using any editors"*.
 *
 * `creativePhase` is the planner's free-form grouping column (any phase can be
 * dragged onto any post, including a published one), so it cannot be the whole
 * answer on its own. These pin the narrowing AND the four rows that must keep
 * showing, because a filter that also swallowed real jobs would be the worse
 * bug of the two.
 */
describe("resolveEditingState — only real editing jobs", () => {
  it("drops a plain posted video that never involved an editor", () => {
    expect(
      resolveEditingState({
        status: "PUBLISHED",
        creativePhase: "POSTED",
        videoId: "v1",
        editedVideoId: null,
        editorState: "NOT_STARTED",
        editorDeliveredAt: null,
        editRevisionCount: 0,
        editAssetCount: 0,
      }),
    ).toBeNull();
  });

  it("drops a posted video the creator only DRAGGED into their Editing column", () => {
    // Every editor column is at its default: nobody was ever asked.
    expect(
      resolveEditingState({
        status: "PUBLISHED",
        creativePhase: "EDITING",
        videoId: "v1",
        editedVideoId: null,
        editorState: "NOT_STARTED",
        editorDeliveredAt: null,
        editRevisionCount: 0,
        editAssetCount: 0,
      }),
    ).toBeNull();
  });

  it("drops a posted video that only has spare clips in the tray", () => {
    // RawClipsArea renders on EVERY post, so staged clips alone never made it
    // a job — and once the post is out, the ask is moot either way.
    expect(
      resolveEditingState({
        status: "PUBLISHED",
        creativePhase: "FILMING",
        videoId: "v1",
        editedVideoId: null,
        editAssetCount: 3,
      }),
    ).toBeNull();
  });

  it("keeps a live post out at the editor, even before the editor opens it", () => {
    expect(
      resolveEditingState({
        status: "SCHEDULED",
        creativePhase: "EDITING",
        editClaimDueAt: OUT,
        videoId: "raw",
        editedVideoId: null,
        editorState: "NOT_STARTED",
        editAssetCount: 0,
      }),
    ).toBe("AWAITING_EDITOR");
  });

  it("drops a LIVE post the creator only dragged into Editing (no job clock)", () => {
    // Owner, 2026-10-13: Editing is "just a stage". A card in that column with
    // no hand-off is not an editing job, live or not.
    expect(
      resolveEditingState({
        status: "SCHEDULED",
        creativePhase: "EDITING",
        videoId: "own-cut",
        editedVideoId: null,
        editorState: "NOT_STARTED",
        editAssetCount: 0,
      }),
    ).toBeNull();
  });

  it("keeps a post an editor really is working on, even after it published", () => {
    expect(
      resolveEditingState({
        status: "PUBLISHED",
        creativePhase: "EDITING",
        videoId: "raw",
        editedVideoId: null,
        editorState: "IN_PROGRESS",
      }),
    ).toBe("EDITOR_WORKING");
  });

  it("keeps a delivered cut and an accepted cut for good", () => {
    expect(
      resolveEditingState({
        status: "SCHEDULED",
        creativePhase: "FEEDBACK",
        videoId: "raw",
        editedVideoId: "cut",
      }),
    ).toBe("DELIVERED");
    expect(
      resolveEditingState({
        status: "PUBLISHED",
        creativePhase: "POSTED",
        videoId: "cut",
        editedVideoId: "cut",
      }),
    ).toBe("IN_USE");
  });

  it("keeps clips staged on a post that has not gone anywhere yet", () => {
    expect(
      resolveEditingState({
        status: "SCHEDULED",
        creativePhase: "FILMING",
        videoId: "raw",
        editAssetCount: 2,
      }),
    ).toBe("READY_TO_SEND");
  });
});

describe("editingTab", () => {
  it("puts everything still owed by somebody under In progress", () => {
    for (const state of [
      "READY_TO_SEND",
      "AWAITING_EDITOR",
      "EDITOR_WORKING",
      "REVISING",
      // The editor has finished, but the post is HELD until the creator picks.
      "DELIVERED",
    ] as const) {
      expect(editingTab(state)).toBe("IN_PROGRESS");
    }
  });

  it("puts only the accepted cut under Done", () => {
    expect(editingTab("IN_USE")).toBe("DONE");
  });

  it("covers every state, so no row can fall between the two tabs", () => {
    for (const state of CREATOR_EDITING_STATES) {
      expect(EDITING_TABS).toContain(editingTab(state));
    }
  });
});

/**
 * The regression this file did not cover: a job the editor really FINISHED
 * leaves `creativePhase` EDITING behind (FINISH writes FEEDBACK, publishing
 * writes POSTED), and every earlier branch keys on the phase. So every
 * completed job resolved to `null` and the Done tab was empty on real data —
 * 28 of the owner's own published posts carry `editorState: "DONE"`,
 * `editedByUserId` and `editStartedAt`, and not one of them reached the page.
 */
describe("a finished job survives the post moving on", () => {
  const finished = {
    creativePhase: "POSTED",
    status: "PUBLISHED",
    editorState: "DONE",
    editStartedAt: ago(5 * 86_400_000),
    videoId: "vid_1",
    editedVideoId: null,
    editRevisionCount: 0,
  };

  it("resolves a published, editor-finished post to EDITOR_FINISHED", () => {
    expect(resolveEditingState(finished)).toBe("EDITOR_FINISHED");
  });

  it("files it under Done, which is the tab the owner asked for", () => {
    expect(editingTab(resolveEditingState(finished)!)).toBe("DONE");
  });

  it("keeps it out of the way once the editor's cut is the post's video", () => {
    // The modern flow still wins: an accepted cut is IN_USE, not this state.
    expect(
      resolveEditingState({ ...finished, videoId: "v", editedVideoId: "v" }),
    ).toBe("IN_USE");
  });

  it("still drops a plain posted video no editor ever touched", () => {
    expect(
      resolveEditingState({
        creativePhase: "POSTED",
        status: "PUBLISHED",
        editorState: "NOT_STARTED",
        videoId: "vid_2",
        editedVideoId: null,
        editRevisionCount: 0,
        editAssetCount: 0,
      }),
    ).toBeNull();
    // ...and the phase alone is still not evidence of an editor.
    expect(
      resolveEditingState({
        creativePhase: "EDITING",
        status: "PUBLISHED",
        editorState: "NOT_STARTED",
        editRevisionCount: 0,
      }),
    ).toBeNull();
  });

  it("does not steal a re-staged post back from Ready to send", () => {
    // REQUEST_REVISION resets editorState but LEAVES editRevisionCount bumped,
    // so a revised post sitting in FILMING with clips is still the creator's.
    expect(
      resolveEditingState({
        creativePhase: "FILMING",
        status: "SCHEDULED",
        editorState: "NOT_STARTED",
        editRevisionCount: 2,
        editAssetCount: 3,
      }),
    ).toBe("READY_TO_SEND");
  });

  it("keeps an editor mid-work under In progress even off-phase", () => {
    const state = resolveEditingState({
      ...finished,
      editorState: "IN_PROGRESS",
      status: "SCHEDULED",
    });
    expect(state).toBe("EDITOR_WORKING");
    expect(editingTab(state!)).toBe("IN_PROGRESS");
  });

  it("names the editor and promises no clock", () => {
    const note = stateNote("EDITOR_FINISHED", { editorName: "Dana" }, NOW);
    expect(note).toBe("Dana finished editing this one.");
    expect(note).not.toMatch(/—/);
  });

  it("has meta like every other state", () => {
    const meta = CREATOR_EDITING_STATE_META.EDITOR_FINISHED;
    expect(meta.needsYou).toBe(false);
    expect(meta.label).toBe("Editing finished");
    expect(canWithdraw("EDITOR_FINISHED")).toBe(false);
  });
});

/**
 * Owner, 2026-09-01: *"for the deliverd appears twice instead of on post
 * figure out a tasteful solution"*.
 *
 * The 2026-09-01 rename of IN_USE to "Delivered" landed on a word `DELIVERED`
 * already had, and the jobs list draws both states in one column under its
 * "All" filter, so one green word labelled two different things. That is a
 * class of bug, not one label: any future rename can re-collide the same way.
 * So the guard is uniqueness across the WHOLE vocabulary, plus the pairing of
 * word and hue that keeps the two apart at a glance.
 */
describe("the creator's seven badges are seven different badges", () => {
  it("never gives two states the same word", () => {
    const labels = CREATOR_EDITING_STATES.map(
      (state) => CREATOR_EDITING_STATE_META[state].label,
    );
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("keeps green for settled and amber for a move somebody owes", () => {
    // DELIVERED asks the creator to pick a video; IN_USE is the post already
    // publishing the cut. Same tab boundary, opposite meanings, so they must
    // not share a colour either.
    // The owner's words, 2026-09-01: *"in use and delivered are fine statuses
    // just use those as the labels"*. Two DIFFERENT words is the whole fix.
    expect(CREATOR_EDITING_STATE_META.DELIVERED.label).toBe("Delivered");
    expect(CREATOR_EDITING_STATE_META.DELIVERED.tone).not.toBe(
      CREATOR_EDITING_STATE_META.IN_USE.tone,
    );
    expect(CREATOR_EDITING_STATE_META.IN_USE.label).toBe("In use");
    expect(CREATOR_EDITING_STATE_META.IN_USE.tone).toBe(
      CREATOR_EDITING_STATE_META.EDITOR_FINISHED.tone,
    );
  });
});


/**
 * editing-intake-09 - A PAID POOL JOB IS NOT "Not sent yet".
 *
 * The pool rail writes NOTHING to `ScheduledPost`: the `ripple:pool` HAND_OFF
 * arm of `PATCH /api/posts/[id]` returns early and deliberately leaves the row
 * at `creativePhase: FILMING` with its clips still in the tray, because the
 * pool's rail is `EditRequest`. Reading the row alone therefore satisfied the
 * READY_TO_SEND branch, and the board offered to send - for 4 credits - a job
 * the creator had already paid 4 credits for and a pool editor had claimed.
 *
 * A batch-planned row is the same defect from the other side: NOT_STARTED,
 * material on `EditRequestAsset` rather than `PostEditAsset`, so
 * `editAssetCount` is 0 and every branch dropped it - five paid jobs and
 * nothing on the page that named them.
 */
describe("editing-intake-09 - a live pool request outranks 'Not sent yet'", () => {
  const filmingWithClips = {
    creativePhase: "FILMING",
    status: "SCHEDULED",
    editAssetCount: 1,
    editorState: "NOT_STARTED",
    videoId: "raw",
    editedVideoId: null,
    editRevisionCount: 0,
  };

  it("control - the SAME row with no live request is still READY_TO_SEND", () => {
    expect(resolveEditingState(filmingWithClips)).toBe("READY_TO_SEND");
  });

  it("a FILMING row with a live pool request is AWAITING_EDITOR, never READY_TO_SEND", () => {
    const state = resolveEditingState({ ...filmingWithClips, hasLivePoolRequest: true });
    expect(state).not.toBe("READY_TO_SEND");
    expect(state).toBe("AWAITING_EDITOR");
  });

  it("a batch-planned row - NOT_STARTED, no tray clips - is on the board at all", () => {
    // Before: `null`, i.e. "not an editing job", i.e. dropped by the caller.
    expect(
      resolveEditingState({
        creativePhase: "NOT_STARTED",
        status: "SCHEDULED",
        editAssetCount: 0,
        editorState: "NOT_STARTED",
        videoId: null,
        editedVideoId: null,
        editRevisionCount: 0,
        hasLivePoolRequest: true,
      }),
    ).toBe("AWAITING_EDITOR");
  });

  it("a DELIVERED cut still wins - the flag never hides work the creator must act on", () => {
    expect(
      resolveEditingState({
        ...filmingWithClips,
        editedVideoId: "cut",
        hasLivePoolRequest: true,
      }),
    ).toBe("DELIVERED");
  });

  it("a SETTLED post is not resurrected by a stale live request", () => {
    expect(
      resolveEditingState({
        ...filmingWithClips,
        status: "PUBLISHED",
        editAssetCount: 0,
        hasLivePoolRequest: true,
      }),
    ).toBeNull();
  });
});

describe("READY_TO_SEND is column-free (F1, owner 2026-10-13: Editing is just a stage)", () => {
  it.each(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK"])(
    "a %s card with staged clips and no job is READY_TO_SEND",
    (creativePhase) => {
      expect(
        resolveEditingState({
          status: "SCHEDULED",
          creativePhase,
          editorState: "NOT_STARTED",
          editAssetCount: 2,
          videoId: null,
          editedVideoId: null,
        }),
      ).toBe("READY_TO_SEND");
    },
  );

  it("a round the editor already FINISHED is not ready to send, whatever its clips", () => {
    // HAND_OFF refuses DONE, so offering a send here would be a lie.
    expect(
      resolveEditingState({
        status: "SCHEDULED",
        creativePhase: "FEEDBACK",
        editorState: "DONE",
        editAssetCount: 2,
        editedVideoId: null,
      }),
    ).toBe("EDITOR_FINISHED");
  });
});
