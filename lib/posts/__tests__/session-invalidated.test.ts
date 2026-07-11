import { describe, it, expect } from "vitest";
import {
  isSessionInvalidatedMessage,
  isTikTokRefreshTokenDeadMessage,
  isHardCredentialFailureMessage,
  postNeedsAccountReconnect,
  reconnectPlatformsFromLogs,
} from "@/lib/posts/session-invalidated";

describe("session-invalidated", () => {
  const tokenErr =
    "Recovered stuck INSTAGRAM @user — PFM reports failure: Error validating access token: The session has been invalidated";

  it("detects invalidated session messages", () => {
    expect(isSessionInvalidatedMessage(tokenErr)).toBe(true);
    expect(isSessionInvalidatedMessage("Published OK")).toBe(false);
  });

  it("postNeedsAccountReconnect true on ERROR token logs", () => {
    expect(postNeedsAccountReconnect([{ level: "ERROR", message: tokenErr }])).toBe(true);
    expect(postNeedsAccountReconnect([{ level: "WARN", message: tokenErr }])).toBe(false);
  });

  it("extracts platform from recovery log", () => {
    expect(reconnectPlatformsFromLogs([{ level: "ERROR", message: tokenErr }])).toEqual([
      "instagram",
    ]);
  });

  describe("Meta shapes added for PFM reconnect surfacing", () => {
    it("detects a permission-revoked message", () => {
      expect(
        isSessionInvalidatedMessage(
          "(#200) Permission was revoked for this page",
        ),
      ).toBe(true);
      expect(
        isSessionInvalidatedMessage(
          "This permission has been revoked by the user",
        ),
      ).toBe(true);
    });

    it("detects a confirm-your-identity message", () => {
      expect(
        isSessionInvalidatedMessage(
          "Please confirm your identity to continue using this account",
        ),
      ).toBe(true);
    });

    it("is case-insensitive", () => {
      expect(isSessionInvalidatedMessage("PERMISSION WAS REVOKED")).toBe(true);
    });
  });

  describe("isTikTokRefreshTokenDeadMessage", () => {
    it("detects TikTok's dead-refresh-token shape", () => {
      expect(
        isTikTokRefreshTokenDeadMessage(
          "TikTok error: Refresh token is invalid or expired",
        ),
      ).toBe(true);
    });

    it("is case-insensitive", () => {
      expect(
        isTikTokRefreshTokenDeadMessage("refresh token is invalid or expired"),
      ).toBe(true);
    });

    it("does not match a Meta shape", () => {
      expect(isTikTokRefreshTokenDeadMessage(tokenErr)).toBe(false);
    });

    it("does not match unrelated TikTok errors", () => {
      expect(
        isTikTokRefreshTokenDeadMessage(
          "TikTok daily posting limit reached for this creator",
        ),
      ).toBe(false);
    });
  });

  describe("isHardCredentialFailureMessage — the shared classifier", () => {
    it("true for the Meta session-invalidated shape", () => {
      expect(isHardCredentialFailureMessage(tokenErr)).toBe(true);
    });

    it("true for the TikTok dead-refresh-token shape", () => {
      expect(
        isHardCredentialFailureMessage(
          "Refresh token is invalid or expired",
        ),
      ).toBe(true);
    });

    it("false for a 429 rate-limit message", () => {
      expect(
        isHardCredentialFailureMessage(
          "HTTP 429 Too Many Requests — rate limited by TikTok",
        ),
      ).toBe(false);
    });

    it("false for a 5xx / gateway message", () => {
      expect(
        isHardCredentialFailureMessage(
          "HTTP 502 err:frontline:upstream:bad_gateway",
        ),
      ).toBe(false);
    });

    it("false for a network timeout message", () => {
      expect(
        isHardCredentialFailureMessage("ETIMEDOUT: connect timed out"),
      ).toBe(false);
    });

    it("false for a media-processing failure", () => {
      expect(
        isHardCredentialFailureMessage(
          "Video processing failed: unsupported codec",
        ),
      ).toBe(false);
    });

    it("false for the TikTok daily rate cap message", () => {
      expect(
        isHardCredentialFailureMessage(
          "You have reached the daily maximum posting limit for this creator",
        ),
      ).toBe(false);
    });

    it("false for a generic/unknown error", () => {
      expect(isHardCredentialFailureMessage("Unknown error")).toBe(false);
    });
  });
});
