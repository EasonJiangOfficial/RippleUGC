/**
 * Edge-case tests for the payout notification helpers in
 * lib/notification-service.ts.
 *
 * The existing notification-service tests cover createNotification's DB +
 * email-failure behaviour. This file targets the money formatting + the
 * notifyPayout{Sent,Confirmed,Failed} wrappers, which are pure mapping logic
 * over createNotification:
 *   - formatAmount: USD renders as $X.XX (2dp), other currencies append the
 *     code; rounding at the half-cent boundary; default currency = USD.
 *   - each wrapper picks the right type/title/body/linkUrl and applies its
 *     brand/creator/reason defaults.
 *
 * Prisma + Resend are mocked. We assert on the `body`/`type`/`linkUrl` handed
 * to prisma.notification.create rather than re-deriving them.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  notification: { create: vi.fn(), findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockSend = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class MockResend {
    emails = { send: mockSend };
  },
}));

process.env.RESEND_API_KEY = "re_test_123";
process.env.NEXTAUTH_URL = "https://app.test.com";

import {
  notifyPayoutSent,
  notifyPayoutConfirmed,
  notifyPayoutFailed,
  notifyPayoutInfoReminder,
} from "@/lib/notification-service";

function createdData(): {
  userId: string;
  type: string;
  title: string;
  body: string;
  linkUrl?: string;
} {
  return mockPrisma.notification.create.mock.calls.at(-1)![0].data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.notification.create.mockResolvedValue({ id: "notif-1" });
  mockPrisma.notification.findUnique.mockResolvedValue(null);
  // No user email → email step is skipped, isolating the mapping logic.
  mockPrisma.user.findUnique.mockResolvedValue({ email: null });
  mockSend.mockResolvedValue({ id: "email-1" });
});

// ─── formatAmount (exercised via notifyPayoutSent body) ─────────────────────

describe("formatAmount — currency + rounding", () => {
  it("USD renders as $X.XX with exactly 2 decimals", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 1234.5, currency: "USD", brandName: "Acme" });
    expect(createdData().body).toContain("$1234.50");
  });

  it("defaults to USD ($) when currency is omitted", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 50, brandName: "Acme" });
    expect(createdData().body).toContain("$50.00");
  });

  it("non-USD currency appends the code instead of a $ sign", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 99.9, currency: "EUR", brandName: "Acme" });
    const body = createdData().body;
    expect(body).toContain("99.90 EUR");
    expect(body).not.toContain("$");
  });

  it("rounds at the half-cent boundary (toFixed banker-agnostic) — 10.005 → 10.01 or 10.00 but always 2dp", async () => {
    // toFixed uses round-half-away/to-even depending on binary repr; we don't
    // assert the exact penny, only that the output is well-formed 2dp money
    // (no scientific notation, no >2 decimals leaking into an email).
    await notifyPayoutSent({ userId: "u1", amount: 10.005, currency: "USD", brandName: "Acme" });
    expect(createdData().body).toMatch(/\$10\.\d{2}\b/);
  });

  it("zero amount renders $0.00 (not an empty string)", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 0, currency: "USD", brandName: "Acme" });
    expect(createdData().body).toContain("$0.00");
  });

  it("a fractional cent like 0.1 renders 2dp ($0.10), no float drift in the inbox", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 0.1, currency: "USD", brandName: "Acme" });
    expect(createdData().body).toContain("$0.10");
  });

  it("a large amount keeps 2dp without thousands separators (raw toFixed)", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 1000000, currency: "USD", brandName: "Acme" });
    expect(createdData().body).toContain("$1000000.00");
  });
});

// ─── notifyPayoutSent ───────────────────────────────────────────────────────

describe("notifyPayoutSent", () => {
  it("uses PAYOUT_SENT type + the finances link by default", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 25, brandName: "Acme" });
    const d = createdData();
    expect(d.type).toBe("PAYOUT_SENT");
    expect(d.title).toBe("Payout on the way");
    expect(d.linkUrl).toBe("/finances");
    expect(d.body).toContain("Acme");
  });

  it("falls back to 'the brand' when brandName is omitted", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 25 });
    expect(createdData().body).toContain("the brand");
  });

  it("honours a custom linkUrl override", async () => {
    await notifyPayoutSent({ userId: "u1", amount: 25, linkUrl: "/custom/path" });
    expect(createdData().linkUrl).toBe("/custom/path");
  });
});

// ─── notifyPayoutConfirmed ──────────────────────────────────────────────────

describe("notifyPayoutConfirmed", () => {
  it("uses PAYOUT_CONFIRMED type + 'delivered' copy", async () => {
    await notifyPayoutConfirmed({ userId: "u1", amount: 25, brandName: "Acme" });
    const d = createdData();
    expect(d.type).toBe("PAYOUT_CONFIRMED");
    expect(d.title).toBe("Payout delivered");
    expect(d.body).toContain("has been delivered");
    expect(d.linkUrl).toBe("/finances");
  });
});

// ─── notifyPayoutFailed ─────────────────────────────────────────────────────

describe("notifyPayoutFailed", () => {
  it("uses PAYOUT_FAILED type + the brand payments link, with creator + reason", async () => {
    await notifyPayoutFailed({
      userId: "u1",
      amount: 25,
      creatorName: "Eason",
      reason: "Insufficient funds",
    });
    const d = createdData();
    expect(d.type).toBe("PAYOUT_FAILED");
    expect(d.title).toBe("Payout failed");
    expect(d.linkUrl).toBe("/brand/payments");
    expect(d.body).toContain("Eason");
    expect(d.body).toContain("Insufficient funds");
  });

  it("falls back to 'the creator' + 'Unknown error' when both are omitted", async () => {
    await notifyPayoutFailed({ userId: "u1", amount: 25 });
    const d = createdData();
    expect(d.body).toContain("the creator");
    expect(d.body).toContain("Unknown error");
  });

  it("returns ok=true and the notification id when the DB write succeeds", async () => {
    const result = await notifyPayoutFailed({ userId: "u1", amount: 25 });
    expect(result.ok).toBe(true);
    expect(result.notificationId).toBe("notif-1");
  });

  it("surfaces ok=false when the DB write itself fails (caller must not crash)", async () => {
    mockPrisma.notification.create.mockRejectedValueOnce(new Error("deadlock detected"));
    const result = await notifyPayoutFailed({ userId: "u1", amount: 25 });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/deadlock/);
  });
});

describe("notifyPayoutInfoReminder", () => {
  it("writes PAYOUT_INFO_REMINDER with the brand + amount and the given dedupeKey", async () => {
    await notifyPayoutInfoReminder({
      userId: "cr-1",
      brandName: "Acme",
      amount: 40,
      currency: "USD",
      linkUrl: "/campaigns/c1",
      dedupeKey: "payout-info-remind:PAYMENT:pay-1",
    });
    const data = createdData() as {
      type: string;
      title: string;
      body: string;
      linkUrl?: string;
      dedupeKey?: string;
    };
    expect(data.type).toBe("PAYOUT_INFO_REMINDER");
    expect(data.title).toBe("Add your payout details");
    expect(data.body).toContain("Acme");
    expect(data.body).toContain("$40.00");
    expect(data.linkUrl).toBe("/campaigns/c1");
    expect(data.dedupeKey).toBe("payout-info-remind:PAYMENT:pay-1");
  });
});
