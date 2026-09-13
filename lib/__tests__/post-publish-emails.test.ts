/**
 * Tests for post-publish success/failure emails in lib/notifications.ts.
 *
 * Covers:
 *   • subject lines correctly reflect target counts
 *   • per-target rows render with platform name, username, status icon
 *   • deep-links are correct per platform AND only emitted for PUBLISHED rows
 *   • the legacy 2-arg sendFailureEmail(to, postId) call still works (backwards
 *     compat — the worker has shipped this signature for months)
 *   • user.name → "Hi {firstName}," greeting + missing name falls back to "Hi,"
 *   • snapshot guard against drift in the rendered HTML body
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Post-mortem #12: the post-publish senders no longer call Resend directly —
// they enqueue to the EmailOutbox via enqueueEmail() (a worker drains it). So
// we capture the enqueued payload ({ to, subject, html }) instead of a Resend
// send. normaliseEmail is the real lowercase-trim used by the suppression key.
const enqueueEmailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...args: unknown[]) => enqueueEmailMock(...args),
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));

// isSuppressed() does a prisma.user lookup before enqueueing; default it to a
// deliverable ("ok") recipient so the sender proceeds to enqueue.
const userFindUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => userFindUniqueMock(...args) },
  },
}));

process.env.NEXTAUTH_URL = "https://app.test.com";

import {
  sendFailureEmail,
  sendPostSuccessEmail,
  buildPostDeepLink,
  type TargetSummary,
} from "@/lib/notifications";

const igTarget: TargetSummary = {
  platform: "INSTAGRAM",
  username: "creator_ig",
  status: "PUBLISHED",
  platformPostId: "CabcXYZ123",
};
const ttTarget: TargetSummary = {
  platform: "TIKTOK",
  username: "creator_tt",
  status: "PUBLISHED",
  platformPostId: "7234567890",
};
const ttFailed: TargetSummary = {
  platform: "TIKTOK",
  username: "creator_tt",
  status: "FAILED",
  platformPostId: null,
};
const ytCancelled: TargetSummary = {
  platform: "YOUTUBE",
  username: "creator_yt",
  status: "CANCELLED",
  platformPostId: null,
};

describe("buildPostDeepLink", () => {
  it("builds Instagram URL only for PUBLISHED + id", () => {
    expect(buildPostDeepLink(igTarget)).toBe(
      "https://www.instagram.com/p/CabcXYZ123/",
    );
  });

  it("builds TikTok URL with @username and video id", () => {
    expect(buildPostDeepLink(ttTarget)).toBe(
      "https://www.tiktok.com/@creator_tt/video/7234567890",
    );
  });

  it("builds YouTube Shorts URL", () => {
    expect(
      buildPostDeepLink({
        platform: "YOUTUBE",
        username: "creator_yt",
        status: "PUBLISHED",
        platformPostId: "dQw4w9WgXcQ",
      }),
    ).toBe("https://www.youtube.com/shorts/dQw4w9WgXcQ");
  });

  it("returns null for non-PUBLISHED status — failed targets never get a deep-link", () => {
    expect(buildPostDeepLink(ttFailed)).toBeNull();
    expect(buildPostDeepLink(ytCancelled)).toBeNull();
  });

  it("returns null when platformPostId is missing even if status is PUBLISHED", () => {
    expect(
      buildPostDeepLink({ ...igTarget, platformPostId: null }),
    ).toBeNull();
  });
});

describe("sendPostSuccessEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enqueueEmailMock.mockResolvedValue(undefined);
    userFindUniqueMock.mockResolvedValue({ emailDeliveryStatus: "ok" });
  });

  it("subject uses 'platforms' (plural) when 2+ live", async () => {
    await sendPostSuccessEmail("u@test.com", "post-1", [igTarget, ttTarget]);
    expect(enqueueEmailMock).toHaveBeenCalledOnce();
    const arg = enqueueEmailMock.mock.calls[0][0];
    expect(arg.subject).toBe("Your post is live on 2 platforms");
    expect(arg.to).toBe("u@test.com");
  });

  it("subject uses 'platform' (singular) when only 1 live", async () => {
    await sendPostSuccessEmail("u@test.com", "post-1", [igTarget]);
    const arg = enqueueEmailMock.mock.calls[0][0];
    expect(arg.subject).toBe("Your post is live on 1 platform");
  });

  it("renders deep-link anchors for each PUBLISHED target", async () => {
    await sendPostSuccessEmail("u@test.com", "post-1", [igTarget, ttTarget]);
    const html: string = enqueueEmailMock.mock.calls[0][0].html;
    expect(html).toContain("https://www.instagram.com/p/CabcXYZ123/");
    expect(html).toContain(
      "https://www.tiktok.com/@creator_tt/video/7234567890",
    );
    expect(html).toContain("@creator_ig");
    expect(html).toContain("@creator_tt");
  });

  it("includes 'Hi {firstName}' greeting from user.name + Manage email preferences footer", async () => {
    await sendPostSuccessEmail("u@test.com", "post-1", [igTarget], {
      firstName: "Eason",
    });
    const html: string = enqueueEmailMock.mock.calls[0][0].html;
    expect(html).toContain("Hi Eason,");
    expect(html).toContain("Manage email preferences");
    expect(html).toContain(`${process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL}/settings`);
  });

  it("falls back to 'Hi,' when no firstName is provided", async () => {
    await sendPostSuccessEmail("u@test.com", "post-1", [igTarget]);
    const html: string = enqueueEmailMock.mock.calls[0][0].html;
    expect(html).toContain("Hi,");
    expect(html).not.toContain("Hi undefined");
  });

  it("HTML body snapshot — IG + TT both PUBLISHED", async () => {
    await sendPostSuccessEmail("u@test.com", "post-1", [igTarget, ttTarget], {
      firstName: "Eason",
    });
    const html: string = enqueueEmailMock.mock.calls[0][0].html;
    expect(html.replaceAll(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL!, "https://app.test.com")).toMatchSnapshot();
  });
});

describe("sendFailureEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enqueueEmailMock.mockResolvedValue(undefined);
    userFindUniqueMock.mockResolvedValue({ emailDeliveryStatus: "ok" });
  });

  it("legacy 2-arg call still works (backwards compat shim)", async () => {
    await sendFailureEmail("u@test.com", "post-1");
    expect(enqueueEmailMock).toHaveBeenCalledOnce();
    const arg = enqueueEmailMock.mock.calls[0][0];
    // Subject falls back to the no-breakdown copy when targets is empty.
    expect(arg.subject).toBe(
      "Heads up: your scheduled post had an issue",
    );
    // No per-target table when targets is empty.
    expect(arg.html).not.toContain("<table");
    expect(arg.html).toContain("post-1");
  });

  it("subject reflects not-live count when targets are supplied", async () => {
    await sendFailureEmail("u@test.com", "post-1", [igTarget, ttFailed]);
    const arg = enqueueEmailMock.mock.calls[0][0];
    // 1 of 2 not live → 1 platform.
    expect(arg.subject).toBe(
      "Heads up: your post had an issue on 1 platform",
    );
  });

  it("renders both live AND failed rows — partial publish breakdown", async () => {
    await sendFailureEmail("u@test.com", "post-1", [igTarget, ttFailed], {
      firstName: "Eason",
    });
    const html: string = enqueueEmailMock.mock.calls[0][0].html;
    // Live IG row has a deep-link.
    expect(html).toContain("https://www.instagram.com/p/CabcXYZ123/");
    // Failed TT row does NOT have a deep-link, just shows @username.
    expect(html).toContain("@creator_tt");
    expect(html).not.toContain("https://www.tiktok.com/@creator_tt/video/");
    // Status colours present.
    expect(html).toContain("✅");
    expect(html).toContain("❌");
  });

  it("escapes HTML in usernames — defence-in-depth against future bug", async () => {
    await sendFailureEmail("u@test.com", "post-1", [
      {
        platform: "INSTAGRAM",
        username: "<script>x</script>",
        status: "FAILED",
        platformPostId: null,
      },
    ]);
    const html: string = enqueueEmailMock.mock.calls[0][0].html;
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("HTML body snapshot — IG live + TT failed (partial publish)", async () => {
    await sendFailureEmail("u@test.com", "post-1", [igTarget, ttFailed], {
      firstName: "Eason",
    });
    const html: string = enqueueEmailMock.mock.calls[0][0].html;
    expect(html.replaceAll(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL!, "https://app.test.com")).toMatchSnapshot();
  });
});
