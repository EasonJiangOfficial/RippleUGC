import { describe, it, expect } from "vitest";
import { planFootageTransition } from "@/lib/footage/workflow";

describe("planFootageTransition", () => {
  it("HAND_OFF moves FILMING + video to EDITING", () => {
    const plan = planFootageTransition(
      { creativePhase: "FILMING", editorState: "NOT_STARTED", hasVideo: true },
      "HAND_OFF",
    );
    // toMatchObject, not toEqual: HAND_OFF also stamps the editor CLAIM clock
    // (lib/editor/deadlines.ts) into this same patch. The clock values get
    // their own assertions in "the editor deadline clocks" below; this test is
    // about the phase transition.
    expect(plan).toMatchObject({
      ok: true,
      patch: { creativePhase: "EDITING", editorState: "NOT_STARTED", editRevisionCount: 0 },
      notifyEditors: true,
      clearFootageApproved: true,
    });
  });

  it("HAND_OFF moves NOT_STARTED + video to EDITING", () => {
    const plan = planFootageTransition(
      { creativePhase: "NOT_STARTED", editorState: "NOT_STARTED", hasVideo: true },
      "HAND_OFF",
    );
    expect(plan.ok).toBe(true);
  });

  it("HAND_OFF rejects without video", () => {
    const plan = planFootageTransition(
      { creativePhase: "FILMING", editorState: "NOT_STARTED", hasVideo: false },
      "HAND_OFF",
    );
    expect(plan.ok).toBe(false);
  });

  // Owner, 2026-10-13: Editing is "just a stage". The column never gates a
  // send; only a job that is already out (or a cut awaiting a choice) does.
  it.each(["EDITING", "FEEDBACK", "POSTED"])("HAND_OFF from a plain %s card moves it to EDITING and starts the clock", (column) => {
    const plan = planFootageTransition(
      { creativePhase: column, editorState: "NOT_STARTED", hasVideo: true },
      "HAND_OFF",
    );
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.patch.creativePhase).toBe("EDITING");
      expect(plan.patch.editClaimDueAt).toBeInstanceOf(Date);
      expect(plan.notifyEditors).toBe(true);
    }
  });

  it.each(["FEEDBACK", "FILMING"])("F2: HAND_OFF refuses a round the editor already FINISHED (%s card, editorState DONE)", (column) => {
    // A fresh send would reset editRevisionCount to 0, and the next revision
    // would reuse round 1's PostRevisionEvent key (P2002 -> "already sent").
    const plan = planFootageTransition(
      { creativePhase: column, editorState: "DONE", hasVideo: true, editRevisionCount: 1 },
      "HAND_OFF",
    );
    expect(plan).toEqual({
      ok: false,
      status: 409,
      message: "Your editor already finished this video. Ask them for changes instead.",
    });
  });

  it.each([
    ["a named job is out", { editClaimDueAt: new Date() }],
    ["a revision round is out", { editDeliveryDueAt: new Date() }],
    ["a paid pool request is open", { plannedEditRequests: [{ status: "CLAIMED" }] }],
    ["a batch pool request is open", { batchEditRequest: { status: "AVAILABLE" } }],
    ["a delivered cut awaits a choice", { videoId: "raw", editedVideoId: "cut" }],
  ])("HAND_OFF refuses with 409 when %s", (_label, job) => {
    const plan = planFootageTransition(
      { creativePhase: "EDITING", editorState: "NOT_STARTED", hasVideo: true, ...job },
      "HAND_OFF",
    );
    expect(plan).toMatchObject({ ok: false, status: 409 });
  });

  it("APPROVE keeps FEEDBACK and stamps approval", () => {
    const plan = planFootageTransition(
      { creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true },
      "APPROVE",
    );
    expect(plan).toEqual({
      ok: true,
      patch: {},
      notifyEditors: false,
      setFootageApproved: true,
    });
  });

  it("APPROVE is idempotent when already approved", () => {
    const plan = planFootageTransition(
      {
        creativePhase: "FEEDBACK",
        editorState: "DONE",
        hasVideo: true,
        footageApprovedAt: "2026-07-04T12:00:00.000Z",
      },
      "APPROVE",
    );
    expect(plan).toEqual({ ok: true, patch: {}, notifyEditors: false });
  });

  it("REQUEST_REVISION resets editor sub-state", () => {
    const plan = planFootageTransition(
      { creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true },
      "REQUEST_REVISION",
    );
    expect(plan).toMatchObject({
      ok: true,
      notifyEditors: true,
      clearFootageApproved: true,
      patch: {
        creativePhase: "EDITING",
        editorState: "NOT_STARTED",
        editStartedAt: null,
        editDoneAt: null,
        editedByUserId: null,
        editRevisionCount: 1,
      },
    });
  });
});

/**
 * The editor clocks ride along in the patch, so every caller that already
 * spreads `plan.patch` into its Prisma write stamps them with no diff of its
 * own (app/api/posts/[id]/route.ts, lib/va/brand-decision.ts).
 */
describe("planFootageTransition — the editor deadline clocks", () => {
  const NOW = new Date("2026-08-21T12:00:00.000Z");
  const DAY = 24 * 60 * 60 * 1000;

  it("HAND_OFF starts the 24h CLAIM clock", () => {
    const plan = planFootageTransition(
      { creativePhase: "FILMING", editorState: "NOT_STARTED", hasVideo: true },
      "HAND_OFF",
      NOW,
    );
    expect(plan.ok && plan.patch.editClaimDueAt).toEqual(
      new Date(NOW.getTime() + DAY),
    );
    expect(plan.ok && plan.patch.editDeliveryDueAt).toBeNull();
    expect(plan.ok && plan.patch.editDeadlineMissedAt).toBeNull();
  });

  it("REQUEST_REVISION gives the new round a FRESH 24h delivery clock and clears the missed marker", () => {
    const plan = planFootageTransition(
      { creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true },
      "REQUEST_REVISION",
      NOW,
    );
    expect(plan.ok && plan.patch.editDeliveryDueAt).toEqual(
      new Date(NOW.getTime() + DAY),
    );
    // Without this the previous round's escalation would suppress the new
    // round's, and the revision would be born overdue.
    expect(plan.ok && plan.patch.editDeadlineMissedAt).toBeNull();
    expect(plan.ok && plan.patch.editClaimDueAt).toBeNull();
  });

  it("APPROVE touches no clock — the creator accepting a cut owes nobody anything", () => {
    const plan = planFootageTransition(
      { creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true },
      "APPROVE",
      NOW,
    );
    expect(plan.ok && Object.keys(plan.patch)).toEqual([]);
  });

  it("no transition writes a status or a video pointer", () => {
    for (const [state, action] of [
      [{ creativePhase: "FILMING", editorState: "NOT_STARTED", hasVideo: true }, "HAND_OFF"],
      [{ creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true }, "REQUEST_REVISION"],
    ] as const) {
      const plan = planFootageTransition(state, action, NOW);
      expect(plan.ok).toBe(true);
      if (!plan.ok) continue;
      for (const key of ["status", "videoId", "editedVideoId"]) {
        expect(Object.keys(plan.patch)).not.toContain(key);
      }
    }
  });
});
