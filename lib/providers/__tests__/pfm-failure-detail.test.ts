/**
 * pfmFailureDetail surfaces the PLATFORM's real error code (TikTok
 * reached_active_user_cap, privacy_level_option_mismatch, ...) instead of PFM's
 * opaque "Failed to post to <platform>", so publish failures are diagnosable
 * from the activity log.
 */
import { describe, it, expect } from "vitest";
import { pfmFailureDetail } from "@/lib/providers/post-for-me";

describe("pfmFailureDetail", () => {
  it("surfaces TikTok's reached_active_user_cap code", () => {
    const out = pfmFailureDetail({
      id: "spr_1",
      error: "Failed to post to TikTok",
      details: {
        error: {
          message: "Request failed with status code 403",
          response: {
            data: { error: { code: "reached_active_user_cap", message: "reached_active_user_cap" } },
          },
        },
      },
    });
    expect(out).toBe("Failed to post to TikTok (reached_active_user_cap)");
  });

  it("surfaces privacy_level_option_mismatch", () => {
    const out = pfmFailureDetail({
      id: "spr_2",
      error: "Failed to post to TikTok",
      details: {
        error: { response: { data: { error: { code: "privacy_level_option_mismatch" } } } },
      },
    });
    expect(out).toContain("privacy_level_option_mismatch");
  });

  it("falls back to details.error.message when there's no platform code", () => {
    const out = pfmFailureDetail({
      id: "spr_3",
      error: "Failed to post to Instagram",
      details: { error: { message: "media download failed" } },
    });
    expect(out).toBe("Failed to post to Instagram (media download failed)");
  });

  it("returns just the base error when there are no details", () => {
    expect(pfmFailureDetail({ id: "spr_4", error: "Failed to post to TikTok" })).toBe(
      "Failed to post to TikTok",
    );
  });

  it("does not duplicate when the code is already in the base error", () => {
    const out = pfmFailureDetail({
      id: "spr_5",
      error: "reached_active_user_cap",
      details: { error: { response: { data: { error: { code: "reached_active_user_cap" } } } } },
    });
    expect(out).toBe("reached_active_user_cap");
  });

  it("stringifies a non-string base error", () => {
    expect(pfmFailureDetail({ id: "spr_6", error: { foo: 1 } })).toBe('{"foo":1}');
  });
});
