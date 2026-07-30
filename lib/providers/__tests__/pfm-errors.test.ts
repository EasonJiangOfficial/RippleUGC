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

  describe("Meta Graph code/error_subcode/fbtrace_id surfacing (2026-07-29 diagnostics fix)", () => {
    it("surfaces code/error_subcode/fbtrace_id nested under response.data.error (Meta's own shape)", () => {
      const err = {
        message:
          "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
        response: {
          status: 400,
          data: {
            error: {
              message: "...",
              type: "OAuthException",
              code: 190,
              error_subcode: 460,
              fbtrace_id: "Axxxxxxxxxxxxxxxx",
            },
          },
        },
      };
      const formatted = formatPfmHttpError(err);
      expect(formatted).toContain("meta_code=190");
      expect(formatted).toContain("meta_error_subcode=460");
      expect(formatted).toContain("meta_fbtrace_id=Axxxxxxxxxxxxxxxx");
    });

    it("surfaces code/error_subcode when PFM flattens them onto the top-level body", () => {
      const err = {
        message: "Request failed with status code 400",
        response: {
          status: 400,
          data: { code: 190, error_subcode: 460 },
        },
      };
      const formatted = formatPfmHttpError(err);
      expect(formatted).toContain("meta_code=190");
      expect(formatted).toContain("meta_error_subcode=460");
    });

    it("omits the meta_ segment entirely for a non-Graph PFM error (no code/error_subcode/fbtrace_id anywhere)", () => {
      const err = {
        message: "caption is required",
        response: { status: 400, data: { error: "caption is required" } },
      };
      const formatted = formatPfmHttpError(err);
      expect(formatted).not.toContain("meta_code=");
      expect(formatted).not.toContain("meta_error_subcode=");
      expect(formatted).not.toContain("meta_fbtrace_id=");
    });

    it("still includes the full raw response body alongside the extracted fields", () => {
      const err = {
        message: "Request failed with status code 400",
        response: {
          status: 400,
          data: { error: { code: 190, error_subcode: 460 } },
        },
      };
      const formatted = formatPfmHttpError(err);
      expect(formatted).toContain('"code":190');
      expect(formatted).toContain('"error_subcode":460');
    });
  });
});
