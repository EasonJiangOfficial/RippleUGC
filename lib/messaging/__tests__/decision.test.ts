/**
 * Button custom_id / action_id → decision parsing + the reject-reason modal
 * helpers (Discord modal custom_id, modal-value extraction across both
 * component layouts, Slack private_metadata round-trip, view-state value
 * extraction, reason normalization). All inputs are treated as UNTRUSTED.
 */
import { describe, it, expect } from "vitest";
import {
  parseDiscordCustomId,
  parseSlackActionId,
  parseDiscordRejectModalId,
  buildDiscordRejectModalId,
  extractDiscordModalValue,
  normalizeRejectReason,
  buildSlackRejectModalMetadata,
  parseSlackRejectModalMetadata,
  extractSlackViewValue,
  MAX_REJECT_REASON_LENGTH,
} from "../decision";

describe("parseDiscordCustomId", () => {
  it("parses approve / reject", () => {
    expect(parseDiscordCustomId("approve:post-1")).toEqual({
      decision: "APPROVED",
      postId: "post-1",
    });
    expect(parseDiscordCustomId("reject:post-2")).toEqual({
      decision: "REJECTED",
      postId: "post-2",
    });
  });

  it("preserves a postId containing colons", () => {
    expect(parseDiscordCustomId("approve:a:b:c")).toEqual({
      decision: "APPROVED",
      postId: "a:b:c",
    });
  });

  it("returns null for unknown actions / shapes / non-strings", () => {
    expect(parseDiscordCustomId("delete:post-1")).toBeNull();
    expect(parseDiscordCustomId("approve")).toBeNull();
    expect(parseDiscordCustomId("approve:")).toBeNull();
    expect(parseDiscordCustomId(undefined)).toBeNull();
    expect(parseDiscordCustomId(42)).toBeNull();
  });
});

describe("parseSlackActionId", () => {
  it("parses approve_post / reject_post", () => {
    expect(parseSlackActionId("approve_post:post-1")).toEqual({
      decision: "APPROVED",
      postId: "post-1",
    });
    expect(parseSlackActionId("reject_post:post-2")).toEqual({
      decision: "REJECTED",
      postId: "post-2",
    });
  });

  it("returns null for the Discord-style id (wrong platform prefix)", () => {
    expect(parseSlackActionId("approve:post-1")).toBeNull();
  });

  it("returns null for unknown / empty / non-strings", () => {
    expect(parseSlackActionId("foo:post-1")).toBeNull();
    expect(parseSlackActionId("approve_post:")).toBeNull();
    expect(parseSlackActionId(null)).toBeNull();
  });
});

describe("parseDiscordRejectModalId", () => {
  it("round-trips with buildDiscordRejectModalId", () => {
    expect(parseDiscordRejectModalId(buildDiscordRejectModalId("post-9"))).toBe(
      "post-9",
    );
  });

  it("parses reject_modal:{id} and preserves colons in the id", () => {
    expect(parseDiscordRejectModalId("reject_modal:a:b:c")).toBe("a:b:c");
  });

  it("returns null for malformed / foreign / empty / non-string ids", () => {
    expect(parseDiscordRejectModalId("reject_modal:")).toBeNull();
    expect(parseDiscordRejectModalId("reject:post-1")).toBeNull();
    expect(parseDiscordRejectModalId("approve:post-1")).toBeNull();
    expect(parseDiscordRejectModalId("other_modal:post-1")).toBeNull();
    expect(parseDiscordRejectModalId("")).toBeNull();
    expect(parseDiscordRejectModalId(undefined)).toBeNull();
    expect(parseDiscordRejectModalId(42)).toBeNull();
    expect(parseDiscordRejectModalId(null)).toBeNull();
  });
});

describe("normalizeRejectReason", () => {
  it("trims and passes through a real reason", () => {
    expect(normalizeRejectReason("  too dark  ")).toBe("too dark");
  });

  it("maps empty / whitespace / non-string to null", () => {
    expect(normalizeRejectReason("")).toBeNull();
    expect(normalizeRejectReason("   \n\t ")).toBeNull();
    expect(normalizeRejectReason(undefined)).toBeNull();
    expect(normalizeRejectReason(null)).toBeNull();
    expect(normalizeRejectReason(42)).toBeNull();
    expect(normalizeRejectReason({ evil: true })).toBeNull();
  });

  it(`clamps to ${MAX_REJECT_REASON_LENGTH} chars`, () => {
    const long = "x".repeat(MAX_REJECT_REASON_LENGTH + 500);
    expect(normalizeRejectReason(long)).toHaveLength(MAX_REJECT_REASON_LENGTH);
  });
});

describe("extractDiscordModalValue", () => {
  it("extracts from the Label-wrapped layout (type 18, current)", () => {
    const components = [
      {
        type: 18,
        component: { type: 4, custom_id: "reason", value: "blurry footage" },
      },
    ];
    expect(extractDiscordModalValue(components, "reason")).toBe("blurry footage");
  });

  it("extracts from the legacy Action-Row layout (type 1)", () => {
    const components = [
      {
        type: 1,
        components: [{ type: 4, custom_id: "reason", value: "wrong hashtag" }],
      },
    ];
    expect(extractDiscordModalValue(components, "reason")).toBe("wrong hashtag");
  });

  it("ignores inputs with a different custom_id", () => {
    const components = [
      { type: 18, component: { type: 4, custom_id: "other", value: "nope" } },
    ];
    expect(extractDiscordModalValue(components, "reason")).toBeNull();
  });

  it("never throws on hostile / malformed shapes", () => {
    expect(extractDiscordModalValue(undefined, "reason")).toBeNull();
    expect(extractDiscordModalValue(null, "reason")).toBeNull();
    expect(extractDiscordModalValue("not-an-array", "reason")).toBeNull();
    expect(extractDiscordModalValue([null, 42, "x", {}], "reason")).toBeNull();
    expect(
      extractDiscordModalValue(
        [{ type: 18, component: { custom_id: "reason", value: 99 } }],
        "reason",
      ),
    ).toBeNull();
    expect(
      extractDiscordModalValue([{ type: 1, components: "bad" }], "reason"),
    ).toBeNull();
  });
});

describe("Slack reject-modal private_metadata round-trip", () => {
  it("round-trips postId + channelId", () => {
    const raw = buildSlackRejectModalMetadata({
      postId: "post-5",
      channelId: "C-CREATOR-A",
    });
    expect(parseSlackRejectModalMetadata(raw)).toEqual({
      postId: "post-5",
      channelId: "C-CREATOR-A",
    });
  });

  it("round-trips a postId with NO channel (binding skipped downstream)", () => {
    const raw = buildSlackRejectModalMetadata({ postId: "post-6" });
    expect(parseSlackRejectModalMetadata(raw)).toEqual({
      postId: "post-6",
      channelId: undefined,
    });
  });

  it("rejects malformed / hostile metadata", () => {
    expect(parseSlackRejectModalMetadata("not-json")).toBeNull();
    expect(parseSlackRejectModalMetadata("")).toBeNull();
    expect(parseSlackRejectModalMetadata(undefined)).toBeNull();
    expect(parseSlackRejectModalMetadata(42)).toBeNull();
    expect(parseSlackRejectModalMetadata("null")).toBeNull();
    expect(parseSlackRejectModalMetadata("[]")).toBeNull();
    expect(parseSlackRejectModalMetadata(JSON.stringify({}))).toBeNull();
    expect(
      parseSlackRejectModalMetadata(JSON.stringify({ postId: "" })),
    ).toBeNull();
    expect(
      parseSlackRejectModalMetadata(JSON.stringify({ postId: 42 })),
    ).toBeNull();
    // Non-string channelId degrades to undefined, postId survives.
    expect(
      parseSlackRejectModalMetadata(
        JSON.stringify({ postId: "p", channelId: 42 }),
      ),
    ).toEqual({ postId: "p", channelId: undefined });
  });
});

describe("extractSlackViewValue", () => {
  it("extracts the value by action_id regardless of block_id", () => {
    const state = {
      values: {
        some_block: { reason: { type: "plain_text_input", value: "low light" } },
      },
    };
    expect(extractSlackViewValue(state, "reason")).toBe("low light");
  });

  it("returns null when the action_id is absent or value is not a string", () => {
    expect(
      extractSlackViewValue({ values: { b: { other: { value: "x" } } } }, "reason"),
    ).toBeNull();
    expect(
      extractSlackViewValue({ values: { b: { reason: { value: null } } } }, "reason"),
    ).toBeNull();
  });

  it("never throws on hostile / malformed shapes", () => {
    expect(extractSlackViewValue(undefined, "reason")).toBeNull();
    expect(extractSlackViewValue(null, "reason")).toBeNull();
    expect(extractSlackViewValue("x", "reason")).toBeNull();
    expect(extractSlackViewValue({}, "reason")).toBeNull();
    expect(extractSlackViewValue({ values: null }, "reason")).toBeNull();
    expect(extractSlackViewValue({ values: { a: null, b: 42 } }, "reason")).toBeNull();
  });
});
