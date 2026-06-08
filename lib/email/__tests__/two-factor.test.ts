/**
 * Tests for lib/email/two-factor.ts — the 2FA code email (Resend, mocked).
 *
 * Asserts the code is rendered into the email, the subject is the sign-in code
 * subject, and the send is addressed to the recipient. The Resend client is
 * mocked so no network call is made.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.RESEND_API_KEY = "re_test_key";

const mockSend = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  // Must be constructable (`new Resend(...)`), so use a real class.
  Resend: class {
    emails = { send: (...a: unknown[]) => mockSend(...a) };
  },
}));

import { sendTwoFactorCodeEmail } from "@/lib/email/two-factor";

beforeEach(() => {
  vi.clearAllMocks();
  mockSend.mockResolvedValue({ data: { id: "msg_1" }, error: null });
});

describe("sendTwoFactorCodeEmail", () => {
  it("sends to the recipient with the sign-in code subject and the code in the body", async () => {
    await sendTwoFactorCodeEmail("user@example.com", "428193");
    expect(mockSend).toHaveBeenCalledTimes(1);
    const arg = mockSend.mock.calls[0][0] as {
      to: string;
      subject: string;
      html: string;
    };
    expect(arg.to).toBe("user@example.com");
    expect(arg.subject).toMatch(/sign-in code/i);
    expect(arg.html).toContain("428193");
  });

  it("propagates a Resend send failure to the caller", async () => {
    mockSend.mockRejectedValue(new Error("resend 500"));
    await expect(sendTwoFactorCodeEmail("user@example.com", "111111")).rejects.toThrow(
      /resend 500/,
    );
  });
});
