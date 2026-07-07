import { describe, it, expect } from "vitest";
import { buildVaInviteEmail, vaInviteMessageKey } from "@/lib/email/va-invite";

describe("va invite email", () => {
  it("builds invite email and message key", () => {
    const { subject, html } = buildVaInviteEmail({
      creatorName: "Alex",
      acceptUrl: "https://example.com/va/invites/tok",
      expiresAt: new Date("2026-07-13"),
    });
    expect(subject).toContain("Alex");
    expect(html).toContain("Accept invite");
    expect(vaInviteMessageKey("inv1")).toBe("va-invite:inv1");
  });
});
