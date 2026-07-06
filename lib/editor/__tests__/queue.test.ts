import { describe, it, expect } from "vitest";
import {
  buildEditorQueueSnapshot,
  editorQueueTotal,
  emptyEditorQueueSnapshot,
  EDITOR_QUEUE_STATES,
} from "@/lib/editor/queue";

describe("editor queue snapshot", () => {
  it("emptyEditorQueueSnapshot zeroes all active states", () => {
    expect(emptyEditorQueueSnapshot()).toEqual({ NOT_STARTED: 0, IN_PROGRESS: 0 });
  });

  it("buildEditorQueueSnapshot buckets EDITING rows by editorState", () => {
    const snap = buildEditorQueueSnapshot([
      { editorState: "NOT_STARTED" },
      { editorState: "IN_PROGRESS" },
      { editorState: "DONE" },
      { editorState: "GARBAGE" },
    ]);
    expect(snap).toEqual({ NOT_STARTED: 1, IN_PROGRESS: 1 });
  });

  it("editorQueueTotal sums active buckets", () => {
    expect(editorQueueTotal({ NOT_STARTED: 2, IN_PROGRESS: 3 })).toBe(5);
  });

  it("EDITOR_QUEUE_STATES lists only active editor sub-states", () => {
    expect(EDITOR_QUEUE_STATES).toEqual(["NOT_STARTED", "IN_PROGRESS"]);
  });
});
