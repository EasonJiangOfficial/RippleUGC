/**
 * A provider publish handle is not a platform id. The codebase used to know
 * only `v_pub_url`; production carries twice as many `v_pub_file` rows.
 */
import { describe, it, expect } from "vitest";
import { isProviderPublishHandle } from "@/lib/platform-post-identity";
import { getPlatformVideoUrl } from "@/lib/platform-display";

describe("isProviderPublishHandle", () => {
  it("matches the whole v_pub_* family, not just v_pub_url", () => {
    expect(isProviderPublishHandle("v_pub_url~v2-1.765263672222120552")).toBe(
      true,
    );
    expect(isProviderPublishHandle("v_pub_file~v2-1.767489104274261812")).toBe(
      true,
    );
    expect(isProviderPublishHandle("v_pub_anythingnew~v2-1.1")).toBe(true);
  });

  it("does not match a real platform id, or nothing at all", () => {
    expect(isProviderPublishHandle("7677475666245340424")).toBe(false);
    expect(isProviderPublishHandle("1052343770488747")).toBe(false);
    expect(isProviderPublishHandle("DAbCd123xYz")).toBe(false);
    expect(isProviderPublishHandle("v_pub_url_without_tilde")).toBe(false);
    expect(isProviderPublishHandle(null)).toBe(false);
    expect(isProviderPublishHandle("")).toBe(false);
  });
});

describe("no dead link is built from a publish handle", () => {
  it("v_pub_file~ yields null on every platform, like v_pub_url~ already did", () => {
    for (const platform of ["TIKTOK", "INSTAGRAM", "YOUTUBE", "FACEBOOK"]) {
      expect(
        getPlatformVideoUrl(platform, "v_pub_file~v2-1.767489", "alice"),
      ).toBeNull();
      expect(
        getPlatformVideoUrl(platform, "v_pub_url~v2-1.765263", "alice"),
      ).toBeNull();
    }
  });
});
