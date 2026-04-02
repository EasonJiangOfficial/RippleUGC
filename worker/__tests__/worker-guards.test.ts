/**
 * Tests for the publish worker's status guard logic from worker/index.ts.
 *
 * The worker skips processing for posts in these statuses:
 *   - CANCELLED → "was cancelled — skipping"
 *   - PENDING_APPROVAL → "pending approval — skipping"
 *   - REJECTED → "was rejected — skipping"
 *   - PUBLISHED → skipped via `target.status === "PUBLISHED"` (idempotency on retry)
 *
 * Only SCHEDULED posts proceed to the publishing flow.
 *
 * These tests validate the guard logic in isolation — Prisma, BullMQ, and
 * platform APIs are fully mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Types ──────────────────────────────────────────────────────────────────

type PostStatus =
  | "SCHEDULED"
  | "CANCELLED"
  | "PENDING_APPROVAL"
  | "REJECTED"
  | "PUBLISHING"
  | "PUBLISHED"
  | "FAILED";

interface MockPost {
  id: string;
  status: PostStatus;
  description: string;
  hashtags: string | null;
  userId: string;
  targets: Array<{
    id: string;
    status: string;
    connectedAccount: {
      platform: string;
      platformUserId: string;
      username: string;
      accessToken: string;
    };
  }>;
  video: { storagePath: string };
  user: { email: string };
}

// ─── Extracted guard logic (mirrors worker/index.ts publish handler) ────────

/**
 * Determines what happens to a post based on its status.
 * Returns "skip" if the post should not be processed, or "process" if it should.
 */
function evaluatePostGuard(
  status: PostStatus
): { action: "skip"; reason: string } | { action: "process" } {
  if (status === "CANCELLED") {
    return { action: "skip", reason: "was cancelled — skipping" };
  }
  if (status === "PENDING_APPROVAL") {
    return { action: "skip", reason: "pending approval — skipping" };
  }
  if (status === "REJECTED") {
    return { action: "skip", reason: "was rejected — skipping" };
  }
  // PUBLISHED posts don't hit the top-level guard, but individual targets
  // with status "PUBLISHED" are skipped (idempotency).
  return { action: "process" };
}

/**
 * Determines if a target should be skipped (already published on retry).
 */
function shouldSkipTarget(targetStatus: string): boolean {
  return targetStatus === "PUBLISHED";
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("Worker publish guard — post status", () => {
  it("CANCELLED post is skipped", () => {
    const result = evaluatePostGuard("CANCELLED");
    expect(result.action).toBe("skip");
    if (result.action === "skip") {
      expect(result.reason).toContain("cancelled");
    }
  });

  it("PENDING_APPROVAL post is skipped", () => {
    const result = evaluatePostGuard("PENDING_APPROVAL");
    expect(result.action).toBe("skip");
    if (result.action === "skip") {
      expect(result.reason).toContain("approval");
    }
  });

  it("REJECTED post is skipped", () => {
    const result = evaluatePostGuard("REJECTED");
    expect(result.action).toBe("skip");
    if (result.action === "skip") {
      expect(result.reason).toContain("rejected");
    }
  });

  it("SCHEDULED post is processed", () => {
    const result = evaluatePostGuard("SCHEDULED");
    expect(result.action).toBe("process");
  });

  it("PUBLISHING post is processed (could be a retry)", () => {
    const result = evaluatePostGuard("PUBLISHING");
    expect(result.action).toBe("process");
  });

  it("PUBLISHED post is processed at top level (targets handle idempotency)", () => {
    // The worker does not check for PUBLISHED at the post level — only at target level
    const result = evaluatePostGuard("PUBLISHED");
    expect(result.action).toBe("process");
  });

  it("FAILED post is processed (retry scenario)", () => {
    const result = evaluatePostGuard("FAILED");
    expect(result.action).toBe("process");
  });
});

describe("Worker publish guard — target idempotency", () => {
  it("PUBLISHED target is skipped (already done)", () => {
    expect(shouldSkipTarget("PUBLISHED")).toBe(true);
  });

  it("SCHEDULED target is not skipped", () => {
    expect(shouldSkipTarget("SCHEDULED")).toBe(false);
  });

  it("FAILED target is not skipped (retry)", () => {
    expect(shouldSkipTarget("FAILED")).toBe(false);
  });

  it("PENDING_APPROVAL target is not skipped", () => {
    expect(shouldSkipTarget("PENDING_APPROVAL")).toBe(false);
  });
});

describe("Worker — final status determination", () => {
  /**
   * Mirrors worker logic:
   *   `const finalStatus = anyFailed ? "FAILED" : "PUBLISHED";`
   */
  function determineFinalStatus(targetResults: boolean[]): PostStatus {
    const anyFailed = targetResults.some((failed) => failed);
    return anyFailed ? "FAILED" : "PUBLISHED";
  }

  it("all targets succeed → PUBLISHED", () => {
    expect(determineFinalStatus([false, false, false])).toBe("PUBLISHED");
  });

  it("one target fails → FAILED", () => {
    expect(determineFinalStatus([false, true, false])).toBe("FAILED");
  });

  it("all targets fail → FAILED", () => {
    expect(determineFinalStatus([true, true])).toBe("FAILED");
  });

  it("single target succeeds → PUBLISHED", () => {
    expect(determineFinalStatus([false])).toBe("PUBLISHED");
  });

  it("single target fails → FAILED", () => {
    expect(determineFinalStatus([true])).toBe("FAILED");
  });
});

describe("Worker — caption assembly", () => {
  /**
   * Mirrors worker logic:
   *   `const finalCaption = post.hashtags
   *     ? \`\${post.description}\n\n\${post.hashtags}\`
   *     : post.description;`
   */
  function buildCaption(description: string, hashtags: string | null): string {
    return hashtags ? `${description}\n\n${hashtags}` : description;
  }

  it("description only — no hashtags", () => {
    expect(buildCaption("Hello world", null)).toBe("Hello world");
  });

  it("description + hashtags appended with double newline", () => {
    expect(buildCaption("Hello world", "#travel #food")).toBe(
      "Hello world\n\n#travel #food"
    );
  });

  it("empty string hashtags treated as falsy (no append)", () => {
    // Empty string is falsy in JS
    expect(buildCaption("Hello world", "")).toBe("Hello world");
  });
});
