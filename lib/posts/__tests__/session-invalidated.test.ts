import { describe, it, expect } from "vitest";
import {
  isSessionInvalidatedMessage,
  isNeverGrantedPagePermissionMessage,
  isTikTokRefreshTokenDeadMessage,
  isMetaIdentityConfirmationMessage,
  isHardCredentialFailureMessage,
  postNeedsAccountReconnect,
  postNeedsMetaIdentityConfirmation,
  postHasNeverGrantedPagePermissionFailure,
  reconnectPlatformsFromLogs,
  isReconnectNoticeMootForPostStatus,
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

    it("is case-insensitive", () => {
      expect(isSessionInvalidatedMessage("PERMISSION WAS REVOKED")).toBe(true);
    });
  });

  describe("Meta never-granted-page-permission shape (verified production string, 2026-07-21 — @Studywmariaa/@nik1creates/@tradingwifniki)", () => {
    // Verbatim production error text from Meta, copy-pasted from the failing
    // publish's PostLog entry — NOT recon-paraphrased like the shapes above.
    // Fires when a creator connects a FB Page but unchecks page permissions
    // in Facebook's consent dialog: the token is valid (not an invalidated
    // session) but was never granted the scope PFM needs to impersonate the
    // page, so it fails every publish attempt identically and forever.
    const VERBATIM_META_NEVER_GRANTED_ERROR =
      "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)";

    // As of 2026-07-29, isSessionInvalidatedMessage / SESSION_INVALIDATED no
    // longer match this shape — it was pulled OUT of the hard-credential
    // composite (mirrors the META_IDENTITY_CONFIRMATION precedent) because
    // production proves it is TRANSIENT (58% of retries succeed with no
    // reconnect involved), so it must not feed isHardCredentialFailureMessage
    // / needsReauthAt stamping. isNeverGrantedPagePermissionMessage (the
    // class-specific matcher, tested below) is UNCHANGED and still true — the
    // advisory banner keeps working via that matcher plus
    // postNeedsAccountReconnect's explicit OR (also tested below).
    it("is NOT a session-invalidated shape (reclassified 2026-07-29 — transient, not a hard credential failure)", () => {
      expect(isSessionInvalidatedMessage(VERBATIM_META_NEVER_GRANTED_ERROR)).toBe(false);
      expect(
        isSessionInvalidatedMessage(VERBATIM_META_NEVER_GRANTED_ERROR.toUpperCase()),
      ).toBe(false);
      expect(
        isSessionInvalidatedMessage(
          "permission(s) must be granted before impersonating a user’s page",
        ),
      ).toBe(false);
      expect(
        isSessionInvalidatedMessage(
          "pages_show_list permission(s) must be granted before doing that",
        ),
      ).toBe(false);
    });

    it("regression: the pre-existing matched classes still match", () => {
      expect(isSessionInvalidatedMessage(tokenErr)).toBe(true);
      expect(
        isSessionInvalidatedMessage("(#200) Permission was revoked for this page"),
      ).toBe(true);
    });

    it("mutation check: a benign transient timeout string still does NOT match", () => {
      expect(isSessionInvalidatedMessage("ETIMEDOUT: connect timed out")).toBe(false);
      expect(
        isSessionInvalidatedMessage("HTTP 502 err:frontline:upstream:bad_gateway"),
      ).toBe(false);
    });

    describe("isNeverGrantedPagePermissionMessage — the class-specific matcher", () => {
      it("matches the verbatim production error string", () => {
        expect(
          isNeverGrantedPagePermissionMessage(VERBATIM_META_NEVER_GRANTED_ERROR),
        ).toBe(true);
      });

      it("tolerates a curly apostrophe", () => {
        expect(
          isNeverGrantedPagePermissionMessage(
            "permission(s) must be granted before impersonating a user’s page",
          ),
        ).toBe(true);
      });

      it("does NOT match the other Meta shapes (session-invalidated, permission-revoked, confirm-identity)", () => {
        expect(isNeverGrantedPagePermissionMessage(tokenErr)).toBe(false);
        expect(
          isNeverGrantedPagePermissionMessage("(#200) Permission was revoked for this page"),
        ).toBe(false);
        expect(
          isNeverGrantedPagePermissionMessage("Please confirm your identity to continue"),
        ).toBe(false);
      });

      it("does NOT match a benign message", () => {
        expect(isNeverGrantedPagePermissionMessage("Published OK")).toBe(false);
      });
    });

    describe("postHasNeverGrantedPagePermissionFailure — logs-level classifier", () => {
      it("true when an ERROR log matches the never-granted-permission shape", () => {
        expect(
          postHasNeverGrantedPagePermissionFailure([
            { level: "ERROR", message: VERBATIM_META_NEVER_GRANTED_ERROR },
          ]),
        ).toBe(true);
      });

      it("false when the matching log is not ERROR level", () => {
        expect(
          postHasNeverGrantedPagePermissionFailure([
            { level: "WARN", message: VERBATIM_META_NEVER_GRANTED_ERROR },
          ]),
        ).toBe(false);
      });

      it("false for a plain session-invalidated ERROR log (a different Meta shape)", () => {
        expect(
          postHasNeverGrantedPagePermissionFailure([{ level: "ERROR", message: tokenErr }]),
        ).toBe(false);
      });

      it("false for no logs", () => {
        expect(postHasNeverGrantedPagePermissionFailure([])).toBe(false);
      });
    });

    describe("postNeedsAccountReconnect — the banner's trigger, kept as-is despite the classification fix", () => {
      it("is still true for the verbatim never-granted-permission ERROR log, even though isSessionInvalidatedMessage no longer matches it", () => {
        expect(isSessionInvalidatedMessage(VERBATIM_META_NEVER_GRANTED_ERROR)).toBe(false);
        expect(
          postNeedsAccountReconnect([
            { level: "ERROR", message: VERBATIM_META_NEVER_GRANTED_ERROR },
          ]),
        ).toBe(true);
      });

      it("is false when the matching log is not ERROR level", () => {
        expect(
          postNeedsAccountReconnect([
            { level: "WARN", message: VERBATIM_META_NEVER_GRANTED_ERROR },
          ]),
        ).toBe(false);
      });
    });
  });

  describe("Meta identity checkpoint — a TERMINAL owner action, NOT a reconnect", () => {
    // Verbatim production shape. Meta blocks publishing until the human who
    // administers the Page completes an identity confirmation in Meta's own
    // UI. The OAuth credential is valid, so a reconnect mints a fresh and
    // identically-blocked token — classifying this as a credential failure
    // (which we did until 2026-07-26) is an unbreakable reconnect loop.
    const VERBATIM_IDENTITY_ERROR =
      "Failed to post to Facebook Confirm your identity before you can publish as this Page";

    it("matches the verbatim production string", () => {
      expect(isMetaIdentityConfirmationMessage(VERBATIM_IDENTITY_ERROR)).toBe(true);
    });

    it("is case-insensitive", () => {
      expect(
        isMetaIdentityConfirmationMessage(VERBATIM_IDENTITY_ERROR.toUpperCase()),
      ).toBe(true);
    });

    it("does NOT match unrelated messages", () => {
      expect(isMetaIdentityConfirmationMessage("Published OK")).toBe(false);
      expect(isMetaIdentityConfirmationMessage(tokenErr)).toBe(false);
      expect(
        isMetaIdentityConfirmationMessage("ETIMEDOUT: connect timed out"),
      ).toBe(false);
    });

    it("is NOT a session-invalidated shape — the creator is never told to reconnect", () => {
      expect(isSessionInvalidatedMessage(VERBATIM_IDENTITY_ERROR)).toBe(false);
      expect(
        isSessionInvalidatedMessage("Please confirm your identity to continue"),
      ).toBe(false);
      expect(
        postNeedsAccountReconnect([
          { level: "ERROR", message: VERBATIM_IDENTITY_ERROR },
        ]),
      ).toBe(false);
    });

    it("is NOT a hard credential failure — so needsReauthAt is never stamped", () => {
      expect(isHardCredentialFailureMessage(VERBATIM_IDENTITY_ERROR)).toBe(false);
      expect(
        isHardCredentialFailureMessage("Please confirm your identity to continue"),
      ).toBe(false);
    });

    it("postNeedsMetaIdentityConfirmation is true only for an ERROR-level log", () => {
      expect(
        postNeedsMetaIdentityConfirmation([
          { level: "ERROR", message: VERBATIM_IDENTITY_ERROR },
        ]),
      ).toBe(true);
      expect(
        postNeedsMetaIdentityConfirmation([
          { level: "WARN", message: VERBATIM_IDENTITY_ERROR },
        ]),
      ).toBe(false);
      expect(postNeedsMetaIdentityConfirmation([])).toBe(false);
      expect(
        postNeedsMetaIdentityConfirmation([{ level: "ERROR", message: tokenErr }]),
      ).toBe(false);
    });

    it("does not steal the other Meta classes from the reconnect path", () => {
      expect(isMetaIdentityConfirmationMessage(tokenErr)).toBe(false);
      expect(
        isMetaIdentityConfirmationMessage("(#200) Permission was revoked for this page"),
      ).toBe(false);
      expect(
        isMetaIdentityConfirmationMessage(
          "pages_show_list permission(s) must be granted before impersonating a user's page",
        ),
      ).toBe(false);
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

  describe("isReconnectNoticeMootForPostStatus — CURRENT-status exit for the reconnect banner", () => {
    // Regression for the follow-on to #1168: a stale ERROR log latched the
    // reconnect banner with no success/current-status exit. Facebook's
    // transient Page-permission error can fire once, a retry can succeed, and
    // the post can reach PUBLISHED — the stale log must stop mattering once
    // that happens.
    it("is moot once every target has succeeded (PUBLISHED)", () => {
      expect(isReconnectNoticeMootForPostStatus("PUBLISHED")).toBe(true);
    });

    it("is moot for a dead post — nothing left to publish", () => {
      expect(isReconnectNoticeMootForPostStatus("CANCELLED")).toBe(true);
      expect(isReconnectNoticeMootForPostStatus("REJECTED")).toBe(true);
    });

    it("is NOT moot while a target may still be waiting on account action", () => {
      expect(isReconnectNoticeMootForPostStatus("FAILED")).toBe(false);
      expect(isReconnectNoticeMootForPostStatus("PARTIALLY_PUBLISHED")).toBe(false);
      expect(isReconnectNoticeMootForPostStatus("PUBLISHING")).toBe(false);
      expect(isReconnectNoticeMootForPostStatus("SCHEDULED")).toBe(false);
      expect(isReconnectNoticeMootForPostStatus("PENDING_APPROVAL")).toBe(false);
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

    it("false for the verbatim Meta never-granted-page-permission production string (reclassified 2026-07-29 — transient, not a hard credential failure; see the NEVER_GRANTED_PAGE_PERMISSION comment)", () => {
      expect(
        isHardCredentialFailureMessage(
          "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
        ),
      ).toBe(false);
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
