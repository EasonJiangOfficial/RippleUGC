/**
 * Post/warm-up inbox notifications. These events are already emailed via the
 * publish worker's outbox, so the helpers must write the inbox row ONLY
 * (skipEmail) — never a duplicate Resend email — while the generic
 * createNotification path still emails.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { createMock, userMock, enqueueMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  userMock: vi.fn(),
  enqueueMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    notification: { create: createMock },
    user: { findUnique: userMock },
  },
}));
// The non-skip path rides the email outbox (enqueueEmail), not a direct Resend
// send. Mock that boundary so we assert "did we hand off to the outbox?".
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: enqueueMock,
}));

import {
  createNotification,
  notifyPostPublished,
  notifyPostFailed,
  notifyWarmupReminder,
} from "@/lib/notification-service";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESEND_API_KEY = "re_test";
  process.env.NEXTAUTH_URL = "https://app.test";
  createMock.mockResolvedValue({ id: "notif_1" });
  userMock.mockResolvedValue({ email: "creator@test.com" });
  enqueueMock.mockResolvedValue(undefined);
});

describe("createNotification — skipEmail", () => {
  it("writes the inbox row and does NOT email when skipEmail is true", async () => {
    const r = await createNotification({
      userId: "u1",
      type: "POST_PUBLISHED",
      title: "t",
      body: "b",
      skipEmail: true,
    });
    expect(r.ok).toBe(true);
    expect(createMock).toHaveBeenCalledOnce();
    expect(userMock).not.toHaveBeenCalled(); // short-circuits before the email lookup
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("still emails on the normal (non-skip) path", async () => {
    await createNotification({ userId: "u1", type: "GENERIC", title: "t", body: "b" });
    expect(createMock).toHaveBeenCalledOnce();
    expect(enqueueMock).toHaveBeenCalledOnce();
  });
});

describe("event helpers (inbox-only)", () => {
  it("notifyPostPublished → POST_PUBLISHED inbox row, links to the post, no email", async () => {
    await notifyPostPublished({ userId: "u1", postId: "p1", platforms: ["Instagram", "TikTok"] });
    const data = createMock.mock.calls[0][0].data;
    expect(data.type).toBe("POST_PUBLISHED");
    expect(data.title).toBe("Post published");
    expect(data.body).toContain("Instagram, TikTok");
    expect(data.linkUrl).toBe("/posts/p1");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("notifyPostFailed → POST_FAILED, includes the reason; partial flips the wording", async () => {
    await notifyPostFailed({ userId: "u1", postId: "p2", reason: "TikTok rejected the video" });
    expect(createMock.mock.calls[0][0].data.type).toBe("POST_FAILED");
    expect(createMock.mock.calls[0][0].data.body).toContain("TikTok rejected the video");
    expect(enqueueMock).not.toHaveBeenCalled();

    createMock.mockClear();
    await notifyPostFailed({ userId: "u1", postId: "p3", partial: true });
    expect(createMock.mock.calls[0][0].data.title).toMatch(/partially/i);
  });

  it("notifyWarmupReminder → WARMUP_REMINDER mentioning the account count, no email", async () => {
    await notifyWarmupReminder({ userId: "u1", postId: "p4", accountCount: 2 });
    const data = createMock.mock.calls[0][0].data;
    expect(data.type).toBe("WARMUP_REMINDER");
    expect(data.body).toContain("2 accounts");
    expect(data.linkUrl).toBe("/posts/p4");
    expect(enqueueMock).not.toHaveBeenCalled();

    createMock.mockClear();
    await notifyWarmupReminder({ userId: "u1", postId: "p5", accountCount: 1 });
    expect(createMock.mock.calls[0][0].data.body).toContain("1 account"); // singular
  });
});
