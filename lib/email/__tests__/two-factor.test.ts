/**
 * Tests for lib/email/two-factor.ts — the 2FA code email.
 *
 * The sender routes through sendEmailNow (the provider-chain direct sender),
 * NOT the raw Resend SDK — that module is mocked here. Asserts the code is
 * rendered into the email, the subject is the sign-in code subject, the send
 * is addressed to the recipient, and chain failures PROPAGATE to the caller
 * (the 2fa/start route turns that into a 502 "try again").
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendEmailNow = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/direct-send", () => ({
  sendEmailNow: mockSendEmailNow,
}));

import { sendTwoFactorCodeEmail } from "@/lib/email/two-factor";

beforeEach(() => {
  vi.clearAllMocks();
  mockSendEmailNow.mockResolvedValue(undefined);
});

describe("sendTwoFactorCodeEmail", () => {
  it("sends to the recipient with the sign-in code subject and the code in the body", async () => {
    await sendTwoFactorCodeEmail("user@example.com", "428193", "fd234ea8-3037-42d3-bd92-590c7042c49e");
    expect(mockSendEmailNow).toHaveBeenCalledTimes(1);
    const arg = mockSendEmailNow.mock.calls[0][0] as {
      to: string;
      subject: string;
      html: string;
      messageKey: string;
    };
    expect(arg.to).toBe("user@example.com");
    expect(arg.subject).toMatch(/sign-in code/i);
    expect(arg.html).toContain("428193");
    // Authentication secrets belong in the message body, never headers.
    expect(arg.messageKey).not.toContain("428193");
    expect(arg.messageKey).not.toContain("user@example.com");
  });

  it("propagates a chain-exhausted failure to the caller", async () => {
    mockSendEmailNow.mockRejectedValue(new Error("direct email send failed"));
    await expect(
      sendTwoFactorCodeEmail("user@example.com", "111111", "fd234ea8-3037-42d3-bd92-590c7042c49e"),
    ).rejects.toThrow(/direct email send failed/);
  });
});
