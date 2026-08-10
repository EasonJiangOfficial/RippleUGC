/**
 * lib/api/error-message.ts — the shape-tolerant reader for API error bodies.
 *
 * These cases are the wire shapes THIS repo's routes actually emit, not
 * invented ones. The Zod-flatten case is the one that caused the production
 * incident this module exists for: `PATCH /api/posts/[id]` answers a rejected
 * body with `{ error: { youtubeSettings: ["…"] } }`, the composer forwarded
 * that OBJECT to `toast.error`, and rendering an object as a React child took
 * the whole app down. See the module docblock.
 */
import { describe, it, expect } from "vitest";
import {
  API_ERROR_MESSAGE_MAX,
  apiErrorMessage,
  errorValueToMessage,
} from "@/lib/api/error-message";

describe("errorValueToMessage", () => {
  it("passes a plain string through, trimmed", () => {
    expect(errorValueToMessage("Campaign not found")).toBe("Campaign not found");
    expect(errorValueToMessage("  spaced  ")).toBe("spaced");
  });

  it("treats an empty / whitespace string as no message", () => {
    expect(errorValueToMessage("")).toBeNull();
    expect(errorValueToMessage("   ")).toBeNull();
  });

  it("joins a string array", () => {
    expect(errorValueToMessage(["Title is required", "Pick a category"])).toBe(
      "Title is required Pick a category",
    );
  });

  it("reads a zod .flatten().fieldErrors map — the shape that crashed prod", () => {
    expect(
      errorValueToMessage({
        youtubeSettings: ["String must contain at least 1 character(s)"],
      }),
    ).toBe("String must contain at least 1 character(s)");
  });

  it("reads a FULL zod .flatten(), preferring formErrors", () => {
    expect(
      errorValueToMessage({
        formErrors: ["Body must be an object"],
        fieldErrors: { title: ["Required"] },
      }),
    ).toBe("Body must be an object");
  });

  it("falls back to fieldErrors when formErrors is empty", () => {
    expect(
      errorValueToMessage({ formErrors: [], fieldErrors: { title: ["Required"] } }),
    ).toBe("Required");
  });

  it("returns null for values with no legible message", () => {
    expect(errorValueToMessage(null)).toBeNull();
    expect(errorValueToMessage(undefined)).toBeNull();
    expect(errorValueToMessage(42)).toBeNull();
    expect(errorValueToMessage({})).toBeNull();
    expect(errorValueToMessage({ code: 500 })).toBeNull();
    expect(errorValueToMessage([])).toBeNull();
  });

  it("caps a pathological payload so it can't paint a wall of text", () => {
    const out = errorValueToMessage("x".repeat(5_000));
    expect(out).not.toBeNull();
    expect(out!.length).toBe(API_ERROR_MESSAGE_MAX);
    expect(out!.endsWith("…")).toBe(true);
  });

  it("never returns a non-string", () => {
    for (const input of [{ a: { b: 1 } }, [[]], new Date(0), true]) {
      const out = errorValueToMessage(input);
      expect(out === null || typeof out === "string").toBe(true);
    }
  });
});

describe("apiErrorMessage", () => {
  it("uses body.error when it says something", () => {
    expect(apiErrorMessage({ error: "Campaign is paused" }, "fallback")).toBe(
      "Campaign is paused",
    );
  });

  it("uses body.error's zod flatten rather than the fallback", () => {
    expect(
      apiErrorMessage(
        { error: { description: ["String must contain at most 2200 character(s)"] } },
        "Couldn't schedule the post.",
      ),
    ).toBe("String must contain at most 2200 character(s)");
  });

  it("falls back to body.message", () => {
    expect(apiErrorMessage({ message: "Upstream timeout" }, "fallback")).toBe(
      "Upstream timeout",
    );
  });

  it("returns the fallback for a null / empty / unrecognised body", () => {
    // `safeJson` returns null for an empty or non-JSON body — the common 500.
    expect(apiErrorMessage(null, "Couldn't start a new post.")).toBe(
      "Couldn't start a new post.",
    );
    expect(apiErrorMessage({}, "fallback")).toBe("fallback");
    expect(apiErrorMessage({ error: {} }, "fallback")).toBe("fallback");
    expect(apiErrorMessage("just a string body", "fallback")).toBe("fallback");
    expect(apiErrorMessage(undefined, "fallback")).toBe("fallback");
  });

  it("keeps the upgradeRequired envelope's human reason", () => {
    // app/api/posts/[id]/route.ts: { error: planCheck.reason, upgradeRequired: true }
    expect(
      apiErrorMessage(
        { error: "You've hit your daily upload limit.", upgradeRequired: true },
        "fallback",
      ),
    ).toBe("You've hit your daily upload limit.");
  });
});
