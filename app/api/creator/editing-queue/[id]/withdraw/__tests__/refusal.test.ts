/**
 * The withdraw guard. Yanking a job an editor has already opened destroys work
 * with no notice, so the refusal is the whole feature.
 */
import { describe, it, expect } from "vitest";
import { withdrawRefusal } from "@/lib/editing/withdraw-refusal";

describe("withdrawRefusal", () => {
  it("allows a pull-back only from EDITING + NOT_STARTED + nothing delivered", () => {
    expect(
      withdrawRefusal({
        creativePhase: "EDITING",
        editorState: "NOT_STARTED",
        editedVideoId: null,
      }),
    ).toBeNull();
  });

  it("refuses once the editor has started", () => {
    expect(
      withdrawRefusal({
        creativePhase: "EDITING",
        editorState: "IN_PROGRESS",
        editedVideoId: null,
      }),
    ).toMatch(/already started/);
  });

  it("refuses a post that is not with an editor", () => {
    expect(
      withdrawRefusal({
        creativePhase: "FILMING",
        editorState: "NOT_STARTED",
        editedVideoId: null,
      }),
    ).toMatch(/not with your editor/);
  });

  it("refuses once a cut has come back, and points at the real choices", () => {
    expect(
      withdrawRefusal({
        creativePhase: "FEEDBACK",
        editorState: "DONE",
        editedVideoId: "cut",
      }),
    ).toMatch(/ask for changes/i);
  });

  it("says nothing about credits or refunds", () => {
    const all = [
      withdrawRefusal({ creativePhase: "EDITING", editorState: "IN_PROGRESS", editedVideoId: null }),
      withdrawRefusal({ creativePhase: "FILMING", editorState: "NOT_STARTED", editedVideoId: null }),
      withdrawRefusal({ creativePhase: "FEEDBACK", editorState: "DONE", editedVideoId: "c" }),
    ].join(" ");
    expect(all.toLowerCase()).not.toContain("credit");
    expect(all.toLowerCase()).not.toContain("refund");
  });
});
