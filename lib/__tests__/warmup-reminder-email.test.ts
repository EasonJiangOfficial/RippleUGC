/**
 * Tests for sendWarmupReminderEmail (lib/notifications.ts).
 *
 * The reminder is sent ~5 min before a scheduled post goes live and lists the
 * accounts the post will publish to. These tests pin:
 *   - the idempotency key (warmup-reminder:<postId>) so a post is reminded at
 *     most once,
 *   - the email lists the campaign + every target @handle + platform label,
 *   - it no-ops with no accounts or a suppressed (bounced/complained) address.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { enqueueEmailMock, userFindUnique } = vi.hoisted(() => ({
  enqueueEmailMock: vi.fn(),
  userFindUnique: vi.fn(),
}));

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...a: unknown[]) => enqueueEmailMock(...a),
  // Real behaviour — isSuppressed lowercases the address before lookup.
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => userFindUnique(...a) } },
}));

import { sendWarmupReminderEmail } from "@/lib/notifications";

beforeEach(() => {
  vi.clearAllMocks();
  userFindUnique.mockResolvedValue({ emailDeliveryStatus: "ok" });
  enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: false });
});

describe("sendWarmupReminderEmail", () => {
  it("enqueues one email keyed warmup-reminder:<postId> with the campaign + accounts", async () => {
    await sendWarmupReminderEmail(
      "Eason@Example.com",
      "post-123",
      "Phrasly",
      [
        { platform: "TIKTOK", username: "writingwitheason" },
        { platform: "INSTAGRAM", username: "eason.ig" },
      ],
      { firstName: "Eason" },
    );

    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
    const arg = enqueueEmailMock.mock.calls[0][0] as {
      messageKey: string;
      to: string;
      subject: string;
      html: string;
    };
    expect(arg.messageKey).toBe("warmup-reminder:post-123");
    expect(arg.to).toBe("Eason@Example.com");
    expect(arg.subject).toMatch(/warm up/i);
    // Body names the campaign, both handles, and both platform labels.
    expect(arg.html).toContain("Phrasly");
    expect(arg.html).toContain("writingwitheason");
    expect(arg.html).toContain("eason.ig");
    expect(arg.html).toContain("TikTok");
    expect(arg.html).toContain("Instagram");
    // Personalised greeting.
    expect(arg.html).toContain("Eason");
  });

  it("no-ops when the post has no target accounts", async () => {
    await sendWarmupReminderEmail("u@example.com", "p1", "Camp", []);
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("no-ops when the recipient address is suppressed", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "bounced" });
    await sendWarmupReminderEmail("bounced@example.com", "p1", "Camp", [
      { platform: "TIKTOK", username: "x" },
    ]);
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });
});
