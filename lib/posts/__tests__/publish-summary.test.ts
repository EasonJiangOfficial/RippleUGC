import { describe, it, expect } from "vitest";
import {
  summarizePublishOutcome,
  isPublishSummaryMessage,
} from "@/lib/posts/publish-summary";

describe("summarizePublishOutcome", () => {
  it("reports a clean full publish at INFO", () => {
    const s = summarizePublishOutcome("PUBLISHED", {
      total: 2,
      published: 2,
      failed: 0,
      cancelled: 0,
      stillProcessing: 0,
    });
    expect(s.level).toBe("INFO");
    expect(s.message).toBe("All 2 target(s) published successfully");
  });

  it("does NOT claim success when a target is deferred to the reconciliation cron", () => {
    // The IG-token regression: TikTok went live, Instagram is still PUBLISHING
    // (PFM deferred). The old `anyFailed`-keyed line lied with "All 2 published
    // successfully"; the truthful summary must surface the in-flight target.
    const s = summarizePublishOutcome("PARTIALLY_PUBLISHED", {
      total: 2,
      published: 1,
      failed: 0,
      cancelled: 0,
      stillProcessing: 1,
    });
    expect(s.level).toBe("WARN");
    expect(s.message).toBe("1/2 target(s) published — 1 still processing");
    expect(s.message).not.toMatch(/published successfully/);
  });

  it("reports a hard partial failure at ERROR with the failed count", () => {
    const s = summarizePublishOutcome("PARTIALLY_PUBLISHED", {
      total: 2,
      published: 1,
      failed: 1,
      cancelled: 0,
      stillProcessing: 0,
    });
    expect(s.level).toBe("ERROR");
    expect(s.message).toBe("1/2 target(s) published — 1 failed");
  });

  it("reports a total failure at ERROR", () => {
    const s = summarizePublishOutcome("FAILED", {
      total: 1,
      published: 0,
      failed: 1,
      cancelled: 0,
      stillProcessing: 0,
    });
    expect(s.level).toBe("ERROR");
    expect(s.message).toBe("0/1 target(s) published — 1 failed");
  });

  it("combines still-processing, failed, and cancelled into one breakdown", () => {
    const s = summarizePublishOutcome("PARTIALLY_PUBLISHED", {
      total: 4,
      published: 1,
      failed: 1,
      cancelled: 1,
      stillProcessing: 1,
    });
    expect(s.level).toBe("ERROR"); // a hard failure dominates the level
    expect(s.message).toBe(
      "1/4 target(s) published — 1 still processing, 1 failed, 1 cancelled",
    );
  });

  it("describes an all-cancelled post without calling it a success", () => {
    const s = summarizePublishOutcome("CANCELLED", {
      total: 2,
      published: 0,
      failed: 0,
      cancelled: 2,
      stillProcessing: 0,
    });
    expect(s.level).toBe("WARN");
    expect(s.message).toBe(
      "No targets published — 2/2 target(s) cancelled (disconnected accounts or campaign deleted mid-flight)",
    );
  });
});

describe("isPublishSummaryMessage", () => {
  it("recognizes every shape summarizePublishOutcome can produce", () => {
    const shapes = [
      summarizePublishOutcome("PUBLISHED", {
        total: 2,
        published: 2,
        failed: 0,
        cancelled: 0,
        stillProcessing: 0,
      }),
      summarizePublishOutcome("PARTIALLY_PUBLISHED", {
        total: 2,
        published: 1,
        failed: 0,
        cancelled: 0,
        stillProcessing: 1,
      }),
      summarizePublishOutcome("PARTIALLY_PUBLISHED", {
        total: 4,
        published: 3,
        failed: 1,
        cancelled: 0,
        stillProcessing: 0,
      }),
      summarizePublishOutcome("FAILED", {
        total: 1,
        published: 0,
        failed: 1,
        cancelled: 0,
        stillProcessing: 0,
      }),
      summarizePublishOutcome("CANCELLED", {
        total: 2,
        published: 0,
        failed: 0,
        cancelled: 2,
        stillProcessing: 0,
      }),
    ];
    for (const s of shapes) {
      expect(isPublishSummaryMessage(s.message)).toBe(true);
    }
  });

  it("is false for the exact production Facebook never-granted-Page-permission error", () => {
    const message =
      "[4/4] Failed FACEBOOK @tradingwifniki: Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)";
    expect(isPublishSummaryMessage(message)).toBe(false);
  });

  it("is false for other real PostLog message shapes (retry / session-invalidated)", () => {
    expect(isPublishSummaryMessage("Retrying FACEBOOK @user...")).toBe(false);
    expect(
      isPublishSummaryMessage(
        "Retry failed for FACEBOOK @user: Error validating access token: The session has been invalidated | HTTP 400",
      ),
    ).toBe(false);
    expect(
      isPublishSummaryMessage("Refresh token is invalid or expired."),
    ).toBe(false);
  });
});
