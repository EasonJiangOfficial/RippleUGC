/**
 * Button custom_id / action_id → decision parsing.
 */
import { describe, it, expect } from "vitest";
import { parseDiscordCustomId, parseSlackActionId } from "../decision";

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
