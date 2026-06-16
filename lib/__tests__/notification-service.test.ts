/**
 * Tests for notification service in lib/notification-service.ts.
 * Validates DB record creation and silent email failure handling.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  notification: {
    create: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

// ── Mock the email OUTBOX ──────────────────────────────────────────────────
// createNotification no longer calls Resend directly — it rides the email
// outbox (enqueueEmail) for exactly-once messageKey dedup. Mock that boundary.
const mockEnqueueEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: mockEnqueueEmail,
}));

// Set env before importing the module
process.env.RESEND_API_KEY = "re_test_123";
process.env.NEXTAUTH_URL = "https://app.test.com";

import { createNotification } from "@/lib/notification-service";

describe("createNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.notification.create.mockResolvedValue({ id: "notif-1" });
    mockPrisma.user.findUnique.mockResolvedValue({ email: "user@test.com" });
    mockEnqueueEmail.mockResolvedValue(undefined);
  });

  it("creates a notification record in the database", async () => {
    await createNotification({
      userId: "user-1",
      type: "PAY_CYCLE_CLOSED",
      title: "Pay cycle closed",
      body: "Your earnings are ready",
    });

    expect(mockPrisma.notification.create).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        type: "PAY_CYCLE_CLOSED",
        title: "Pay cycle closed",
        body: "Your earnings are ready",
        linkUrl: undefined,
      },
      select: { id: true },
    });
  });

  it("creates a notification with optional linkUrl", async () => {
    await createNotification({
      userId: "user-1",
      type: "CAMPAIGN_INVITE",
      title: "New invite",
      body: "You were invited",
      linkUrl: "/campaigns/abc",
    });

    expect(mockPrisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          linkUrl: "/campaigns/abc",
        }),
      }),
    );
  });

  it("sends email notification after creating DB record", async () => {
    await createNotification({
      userId: "user-1",
      type: "TEST",
      title: "Test Title",
      body: "Test body",
      linkUrl: "/test",
    });

    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user-1" },
      select: { email: true },
    });
    expect(mockEnqueueEmail).toHaveBeenCalledOnce();
  });

  it("does not throw when email sending fails (silent catch)", async () => {
    mockEnqueueEmail.mockRejectedValue(new Error("SMTP failure"));

    // Should NOT throw — returns a NotificationResult with emailError set
    const result = await createNotification({
      userId: "user-1",
      type: "TEST",
      title: "Test",
      body: "Body",
    });

    expect(result.ok).toBe(true);
    expect(result.emailError).toBe("SMTP failure");

    // DB record was still created
    expect(mockPrisma.notification.create).toHaveBeenCalledOnce();
  });

  it("does not throw when DB creation fails (outer catch)", async () => {
    mockPrisma.notification.create.mockRejectedValue(
      new Error("DB connection lost")
    );

    const result = await createNotification({
      userId: "user-1",
      type: "TEST",
      title: "Test",
      body: "Body",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("DB connection lost");
  });

  it("skips email when user has no email address", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ email: null });

    await createNotification({
      userId: "user-1",
      type: "TEST",
      title: "Test",
      body: "Body",
    });

    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("skips email when user is not found", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    await createNotification({
      userId: "user-1",
      type: "TEST",
      title: "Test",
      body: "Body",
    });

    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });
});
