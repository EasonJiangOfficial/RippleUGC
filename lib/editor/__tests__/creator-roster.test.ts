import { describe, it, expect } from "vitest";
import { countPendingByEditor } from "@/lib/editor/creator-roster";

describe("countPendingByEditor", () => {
  it("sums pending posts across each editor's assigned students", () => {
    const assignments = [
      { editorUserId: "ed-1", creatorUserId: "c-1" },
      { editorUserId: "ed-1", creatorUserId: "c-2" },
      { editorUserId: "ed-2", creatorUserId: "c-3" },
    ];
    const pending = new Map([
      ["c-1", 2],
      ["c-2", 1],
      ["c-3", 4],
    ]);
    const out = countPendingByEditor(assignments, pending);
    expect(out.get("ed-1")).toBe(3);
    expect(out.get("ed-2")).toBe(4);
  });

  it("ignores creators with zero pending", () => {
    const out = countPendingByEditor(
      [{ editorUserId: "ed-1", creatorUserId: "c-1" }],
      new Map(),
    );
    expect(out.size).toBe(0);
  });
});
