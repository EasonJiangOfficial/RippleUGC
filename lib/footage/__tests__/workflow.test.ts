import { describe, it, expect } from "vitest";
import { planFootageTransition } from "@/lib/footage/workflow";

describe("planFootageTransition", () => {
  it("HAND_OFF moves FILMING + video to EDITING", () => {
    const plan = planFootageTransition(
      { creativePhase: "FILMING", editorState: "NOT_STARTED", hasVideo: true },
      "HAND_OFF",
    );
    expect(plan).toEqual({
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
