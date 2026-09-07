import { describe, expect, it, vi } from "vitest";
const send = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/email/direct-send", () => ({ sendEmailNow: send }));
import { twoFactorMessageKey } from "../two-factor-message-key";
import { sendTwoFactorCodeEmail } from "../two-factor";
const first = "fd234ea8-3037-42d3-bd92-590c7042c49e";
const second = "0e74ce1e-baae-4fb8-996b-c84a33df1e62";
describe("opaque 2FA delivery identity", () => {
  it("same challenge retries reuse the exact key without a code or email in the header", async () => {
    await sendTwoFactorCodeEmail("user@example.com", "428193", first);
    await sendTwoFactorCodeEmail("user@example.com", "428193", first);
    expect(send.mock.calls[0][0].messageKey).toBe(send.mock.calls[1][0].messageKey);
    expect(send.mock.calls[0][0].messageKey).toBe(twoFactorMessageKey("user@example.com", first));
    expect(send.mock.calls[0][0].messageKey).toMatch(/^2fa-challenge-[a-f0-9]{64}$/);
    expect(send.mock.calls[0][0].html).toContain("428193");
  });
  it("new challenge and different recipient do not share a dedupe key even if code repeats", () => {
    expect(twoFactorMessageKey("user@example.com", first)).not.toBe(twoFactorMessageKey("user@example.com", second));
    expect(twoFactorMessageKey("user@example.com", first)).not.toBe(twoFactorMessageKey("other@example.com", first));
    expect(twoFactorMessageKey(" USER@example.com ", first)).toBe(twoFactorMessageKey("user@example.com", first));
  });
  it("refuses an accidental six-digit or plain-hashed-code challenge identifier", () => {
    expect(() => twoFactorMessageKey("user@example.com", "428193")).toThrow(/challenge identity/);
    expect(() => twoFactorMessageKey("user@example.com", "a".repeat(64))).toThrow(/challenge identity/);
  });
});
