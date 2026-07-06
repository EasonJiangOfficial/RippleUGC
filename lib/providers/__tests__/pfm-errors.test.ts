import { describe, expect, it } from "vitest";
import { formatPfmHttpError } from "@/lib/providers/pfm-errors";

describe("formatPfmHttpError", () => {
  it("includes HTTP status and response body for axios-like errors", () => {
    const err = {
      message: "Request failed with status code 400",
      response: { status: 400, data: { error: "caption is required" } },
    };
    expect(formatPfmHttpError(err)).toContain("HTTP 400");
    expect(formatPfmHttpError(err)).toContain("caption is required");
  });

  it("falls back to the error message for non-http errors", () => {
    expect(formatPfmHttpError(new Error("boom"))).toBe("boom");
  });
});
