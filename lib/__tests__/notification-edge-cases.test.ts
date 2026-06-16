/**
 * Edge case tests for the notification service.
 *
 * Tests behavior extracted from lib/notification-service.ts:
 *   - createNotification catches Prisma insert failures
 *   - createNotification catches email send failures
 *   - Very long body text doesn't crash
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mock Prisma ───────────────────────────────────────────────────────────

const mockPrismaNotificationCreate = vi.fn();
const mockPrismaUserFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    notification: {
      create: (...args: unknown[]) => mockPrismaNotificationCreate(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockPrismaUserFindUnique(...args),
    },
  },
}));

// ─── Mock the email OUTBOX ─────────────────────────────────────────────────
// createNotification enqueues onto the outbox (enqueueEmail), not Resend.

const mockEnqueueEmail = vi.fn();

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...args: unknown[]) => mockEnqueueEmail(...args),
}));

// Set env before import
process.env.RESEND_API_KEY = "re_test_123";
process.env.NEXTAUTH_URL = "https://test.example.com";

// ─── Import under test (after mocks) ──────────────────────────────────────

const { createNotification } = await import("@/lib/notification-service");

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("Notification Service — Edge Cases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrismaNotificationCreate.mockResolvedValue({ id: "notif_1" });
    mockPrismaUserFindUnique.mockResolvedValue({
      email: "user@example.com",
    });
    mockEnqueueEmail.mockResolvedValue(undefined);
  });

  it("handles very long body text (10000 chars) without crashing", async () => {
    const longBody = "A".repeat(10_000);

    const result = await createNotification({
      userId: "user_1",
      type: "TEST",
      title: "Test",
      body: longBody,
    });
    expect(result.ok).toBe(true);

    expect(mockPrismaNotificationCreate).toHaveBeenCalledOnce();
    const callData = mockPrismaNotificationCreate.mock.calls[0][0].data;
    expect(callData.body).toHaveLength(10_000);
  });

  it("does not throw when Prisma insert fails", async () => {
    mockPrismaNotificationCreate.mockRejectedValue(
      new Error("DB connection lost")
    );

    // Should not throw — returns ok=false + error message instead
    const result = await createNotification({
      userId: "user_1",
      type: "TEST",
      title: "Test",
      body: "Test body",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/DB connection lost/);
  });

  it("does not throw when email send fails", async () => {
    mockPrismaNotificationCreate.mockResolvedValue({ id: "notif_1" });
    mockPrismaUserFindUnique.mockResolvedValue({
      email: "user@example.com",
    });
    mockEnqueueEmail.mockRejectedValue(new Error("Resend rate limit exceeded"));

    // Should not throw — DB write succeeds, emailError is surfaced
    const result = await createNotification({
      userId: "user_1",
      type: "TEST",
      title: "Test",
      body: "Test body",
    });
    expect(result.ok).toBe(true);
    expect(result.emailError).toMatch(/Resend rate limit/);

    // Prisma create should still have succeeded
    expect(mockPrismaNotificationCreate).toHaveBeenCalledOnce();
  });

  it("does not send email when user has no email", async () => {
    mockPrismaUserFindUnique.mockResolvedValue({ email: null });

    await createNotification({
      userId: "user_1",
      type: "TEST",
      title: "Test",
      body: "Test body",
    });

    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("does not send email when user not found", async () => {
    mockPrismaUserFindUnique.mockResolvedValue(null);

    await createNotification({
      userId: "user_nonexistent",
      type: "TEST",
      title: "Test",
      body: "Test body",
    });

    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });
});
