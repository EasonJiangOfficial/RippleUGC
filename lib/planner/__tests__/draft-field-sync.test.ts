import { describe, it, expect } from "vitest";
import { diffDraftFields, hasChanges } from "@/lib/planner/draft-field-sync";

describe("diffDraftFields", () => {
  it("returns {} when nothing changed", () => {
    expect(
      diffDraftFields(
        { description: "a", script: "s", hashtags: "#x", campaignId: "c" },
        { description: "a", script: "s", hashtags: "#x", campaignId: "c" },
      ),
    ).toEqual({});
  });

  it("returns only the single changed field", () => {
    expect(
      diffDraftFields(
        { description: "a", script: "s", campaignId: "c" },
        { description: "b", script: "s", campaignId: "c" },
      ),
    ).toEqual({ description: "b" });
  });

  it("treats a key absent from `last` as changed", () => {
    expect(diffDraftFields({}, { description: "hi" })).toEqual({
      description: "hi",
    });
    // last.hashtags is undefined, next is null → undefined !== null → changed.
    expect(diffDraftFields({}, { hashtags: null })).toEqual({ hashtags: null });
  });

  it("distinguishes null, empty string, and a value", () => {
    expect(diffDraftFields({ hashtags: null }, { hashtags: "" })).toEqual({
      hashtags: "",
    });
    expect(diffDraftFields({ hashtags: "" }, { hashtags: null })).toEqual({
      hashtags: null,
    });
    expect(diffDraftFields({ hashtags: "#a" }, { hashtags: "#a" })).toEqual({});
  });

  it("only considers keys present in `next`", () => {
    // `script` not in next → not reported even though last has a different value.
    expect(
      diffDraftFields({ description: "a", script: "old" }, { description: "a" }),
    ).toEqual({});
  });

  it("returns every changed field (incl. clears to null)", () => {
    expect(
      diffDraftFields(
        { description: "a", script: "s", hashtags: "#a", campaignId: "c1" },
        { description: "b", script: "s2", hashtags: null, campaignId: null },
      ),
    ).toEqual({
      description: "b",
      script: "s2",
      hashtags: null,
      campaignId: null,
    });
  });
});

describe("hasChanges", () => {
  it("is true for a non-empty diff and false for empty", () => {
    expect(hasChanges({ description: "a" })).toBe(true);
    expect(hasChanges({ hashtags: null })).toBe(true);
    expect(hasChanges({})).toBe(false);
  });
});
