import { describe, expect, it } from "vitest";
import { takeAttachParam } from "../attach-param";

describe("takeAttachParam", () => {
  it("handles ?attach=video once the route's own post has loaded, keeping other params", () => {
    expect(takeAttachParam("?attach=video&tab=x", "p1", "p1", null)).toEqual({ handle: true, rest: "tab=x" });
  });
  it("waits while the previous post is still loaded", () => {
    expect(takeAttachParam("?attach=video", "p1", "p2", "p1")).toEqual({ handle: false });
  });
  it("handles a client-side move to ANOTHER post's link after one was handled", () => {
    expect(takeAttachParam("?attach=video", "p2", "p2", "p1")).toEqual({ handle: true, rest: "" });
  });
  it("never reopens for the same post", () => {
    expect(takeAttachParam("?attach=video", "p1", "p1", "p1")).toEqual({ handle: false });
  });
  it("ignores other values and a missing post", () => {
    expect(takeAttachParam("?attach=photo", "p1", "p1", null)).toEqual({ handle: false });
    expect(takeAttachParam("?attach=video", undefined, "p1", null)).toEqual({ handle: false });
  });
});
