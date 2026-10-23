/**
 * Tests for brand invite email in lib/brand-invite-email.ts.
 * Validates Resend payload shape, HTML escaping, and URL/code rendering.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Resend ────────────────────────────────────────────────────────────
const mockSend = vi.hoisted(() => vi.fn());

vi.mock("resend", () => ({
  Resend: class MockResend {
    emails = { send: mockSend };
  },
}));
// Exercise the real retry/classification path with the mocked Resend SDK.
// Keep SES out of this unit fixture; its fallback contract has its own suite.
vi.mock("@/lib/email/providers", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/email/providers")>();
  return { ...actual, getProviderChain: () => [new actual.ResendProvider()] };
});

// Required before importing the module under test
process.env.RESEND_API_KEY = "re_test_brand_invite";
process.env.NEXTAUTH_URL = "https://app.rippleugc.test";

import { sendBrandInviteEmail } from "@/lib/brand-invite-email";

describe("sendBrandInviteEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSend.mockResolvedValue({ id: "email-123" });
  });

  it("calls resend.emails.send with the correct payload shape", async () => {
    await sendBrandInviteEmail({
      to: "creator@test.com",
      brandName: "Acme",
      inviteCode: "ACME-42",
      acceptUrl: "https://app.rippleugc.test/invites/tok_abc",
      expiresAt: new Date("2026-05-01T00:00:00Z"),
      paymentPerVideo: 50,
    });

    expect(mockSend).toHaveBeenCalledTimes(1);
    const payload = mockSend.mock.calls[0]![0];
    expect(payload).toMatchObject({
      to: "creator@test.com",
      subject: "Acme invited you to join their UGC program",
    });
    expect(typeof payload.from).toBe("string");
    expect(typeof payload.html).toBe("string");
  });

  it("escapes brand name to prevent HTML injection", async () => {
    await sendBrandInviteEmail({
      to: "creator@test.com",
      brandName: "<script>alert('xss')</script>",
      inviteCode: "CODE-1",
      acceptUrl: "https://app.rippleugc.test/invites/tok_xyz",
      expiresAt: new Date("2026-05-01T00:00:00Z"),
    });

    const html: string = mockSend.mock.calls[0]![0].html;
    expect(html).not.toContain("<script>alert('xss')</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&#39;xss&#39;");
  });

  it("includes the accept URL and invite code in the email body", async () => {
    await sendBrandInviteEmail({
      to: "creator@test.com",
      brandName: "Acme",
      inviteCode: "FALLBACK-CODE-77",
      acceptUrl: "https://app.rippleugc.test/invites/tok_unique",
      expiresAt: new Date("2026-05-01T00:00:00Z"),
    });

    const html: string = mockSend.mock.calls[0]![0].html;
    expect(html).toContain("https://app.rippleugc.test/invites/tok_unique");
    expect(html).toContain("FALLBACK-CODE-77");
    expect(html).toContain(">Unsubscribe</a>");
    expect(html).toContain("/settings#emails");
  });

  it("logs exhausted delivery while leaving invite creation successful", async () => {
    mockSend.mockRejectedValue(new Error("Resend down"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Email sending is best-effort — the helper swallows errors and logs
    // them, so callers can treat invite creation as guaranteed-to-succeed
    // regardless of email delivery status.
    await expect(
      sendBrandInviteEmail({
        to: "creator@test.com",
        brandName: "Acme",
        inviteCode: "X",
        acceptUrl: "https://x.test/invites/tok",
        expiresAt: new Date("2026-05-01T00:00:00Z"),
      }),
    ).resolves.toBeUndefined();

    expect(consoleSpy).toHaveBeenCalled();
    expect(mockSend).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});
