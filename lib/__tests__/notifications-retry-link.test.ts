/**
 * The post-failure email must embed a one-click, token-signed "Retry this post"
 * link for each genuinely-retryable (FAILED, with a targetId) target — and must
 * NOT embed one for non-FAILED targets or the success email.
 *
 * We mock the email outbox boundary and the suppression lookup, then inspect
 * the enqueued HTML + verify the embedded token round-trips to the right ids.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { enqueueMock } = vi.hoisted(() => ({ enqueueMock: vi.fn() }));

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: enqueueMock,
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));
// No suppression in these tests (user lookup returns delivery-ok).
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: async () => ({ emailDeliveryStatus: "ok" }),
    },
  },
}));
// direct-send is imported by notifications.ts but unused on this path.
vi.mock("@/lib/email/direct-send", () => ({ sendEmailNow: vi.fn() }));

import { sendFailureEmail, type TargetSummary } from "@/lib/notifications";
import { verifyRetryToken } from "@/lib/posts/retry-token";

const SECRET = "test-nextauth-secret-aaaaaaaaaaaaaaaaaaaa";

/** The HTML of the single enqueued email. */
function enqueuedHtml(): string {
  expect(enqueueMock).toHaveBeenCalledTimes(1);
  return enqueueMock.mock.calls[0][0].html as string;
}

/** Pull the retry token out of a /api/posts/<postId>/retry-link?token=... URL. */
function extractRetryToken(html: string, postId: string): string | null {
  const re = new RegExp(
    `/api/posts/${postId}/retry-link\\?token=([^"'&]+)`,
  );
  const m = html.match(re);
  return m ? decodeURIComponent(m[1]) : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = SECRET;
  process.env.NEXTAUTH_URL = "https://app.test";
  enqueueMock.mockResolvedValue({ outboxId: "ob_1", deduped: false });
});

describe("sendFailureEmail — one-click retry link", () => {
  it("embeds a valid signed retry link for a FAILED target with a targetId", async () => {
    const targets: TargetSummary[] = [
      {
        platform: "TIKTOK",
        username: "alice",
        status: "FAILED",
        platformPostId: null,
        targetId: "pt_failed",
      },
    ];

    await sendFailureEmail("creator@test.com", "sp_42", targets, {
      firstName: "Alice",
    });

    const html = enqueuedHtml();
    expect(html).toContain("Retry this post");
    expect(html).toContain(`${process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL}/api/posts/sp_42/retry-link?token=`);

    const token = extractRetryToken(html, "sp_42");
    expect(token).toBeTruthy();
    // The embedded token must verify to exactly this (postId, targetId).
    expect(verifyRetryToken(token)).toEqual({
      postId: "sp_42",
      targetId: "pt_failed",
    });
  });

  it("does NOT embed a retry link for a PUBLISHED target", async () => {
    const targets: TargetSummary[] = [
      {
        platform: "INSTAGRAM",
        username: "iggy",
        status: "PUBLISHED",
        platformPostId: "ig_live",
        targetId: "pt_live",
      },
    ];
    await sendFailureEmail("creator@test.com", "sp_42", targets);
    const html = enqueuedHtml();
    expect(html).not.toContain("Retry this post");
    expect(html).not.toContain("retry-link");
  });

  it("renders a retry link ONLY for the FAILED target in a mixed post", async () => {
    const targets: TargetSummary[] = [
      {
        platform: "INSTAGRAM",
        username: "iggy",
        status: "PUBLISHED",
        platformPostId: "ig_live",
        targetId: "pt_live",
      },
      {
        platform: "TIKTOK",
        username: "alice",
        status: "FAILED",
        platformPostId: null,
        targetId: "pt_failed",
      },
    ];
    await sendFailureEmail("creator@test.com", "sp_99", targets);
    const html = enqueuedHtml();
    // Exactly one retry link, and it points at the FAILED target.
    const links = html.match(/retry-link\?token=/g) ?? [];
    expect(links).toHaveLength(1);
    const token = extractRetryToken(html, "sp_99");
    expect(verifyRetryToken(token)).toEqual({
      postId: "sp_99",
      targetId: "pt_failed",
    });
  });

  it("omits the retry link when a FAILED target has no targetId (legacy caller)", async () => {
    const targets: TargetSummary[] = [
      {
        platform: "TIKTOK",
        username: "alice",
        status: "FAILED",
        platformPostId: null,
        // no targetId
      },
    ];
    await sendFailureEmail("creator@test.com", "sp_42", targets);
    expect(enqueuedHtml()).not.toContain("Retry this post");
  });

  // ─── Regression: the `x-webdoc://` broken-link bug ──────────────────────────
  // The post-failure email is sent by the Railway WORKER, which runs on replicas
  // (Inspiration-Scraper / prepost-warmup) that did NOT have NEXTAUTH_URL set.
  // The old `process.env.NEXTAUTH_URL ?? ""` fallback then produced a RELATIVE
  // href (`/api/posts/<id>/retry-link?...`), which Apple Mail rewrites to
  // `x-webdoc://<uuid>/...` → "there is no application set to open the URL".
  // Every link in the email MUST be absolute regardless of which replica/env
  // rendered it.
  describe("absolute links even when NO base-url env var is set", () => {
    const FAILED: TargetSummary[] = [
      {
        platform: "YOUTUBE",
        username: "naomi",
        status: "FAILED",
        platformPostId: null,
        targetId: "pt_failed",
      },
    ];

    it("retry link is absolute (https), never a relative /api/... path", async () => {
      delete process.env.NEXTAUTH_URL;
      delete process.env.NEXT_PUBLIC_APP_URL;

      await sendFailureEmail("creator@test.com", "sp_x", FAILED);
      const html = enqueuedHtml();

      // The retry button must be a fully-qualified URL …
      expect(html).toContain(
        "https://www.rippleugc.com/api/posts/sp_x/retry-link?token=",
      );
      // … and there must be NO scheme-less href anywhere (the x-webdoc trigger).
      expect(html).not.toMatch(/href="\/(?!\/)/);
      expect(html).not.toContain('href="/api/posts/');
    });

    it("prefers NEXT_PUBLIC_APP_URL, then NEXTAUTH_URL, over the hardcoded fallback", async () => {
      delete process.env.NEXTAUTH_URL;
      process.env.NEXT_PUBLIC_APP_URL = "https://preview.rippleugc.com";
      await sendFailureEmail("creator@test.com", "sp_y", FAILED);
      expect(enqueuedHtml()).toContain(
        "https://preview.rippleugc.com/api/posts/sp_y/retry-link?token=",
      );
      delete process.env.NEXT_PUBLIC_APP_URL;
    });
  });
});
