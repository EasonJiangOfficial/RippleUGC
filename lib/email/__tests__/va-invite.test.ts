import { describe, it, expect } from "vitest";
import {
  buildVaInviteEmail,
  vaInviteMessageKey,
  vaInviteAcceptUrl,
} from "@/lib/email/va-invite";

describe("va invite email", () => {
  it("builds invite email and message key", () => {
    const { subject, html } = buildVaInviteEmail({
      creatorName: "Alex",
      acceptUrl: "https://example.com/va-invite/tok",
      expiresAt: new Date("2026-07-13"),
    });
    expect(subject).toContain("Alex");
    expect(html).toContain("Accept invite");
    expect(vaInviteMessageKey("inv1")).toBe("va-invite:inv1");
  });

  it("accept URL points at the TOP-LEVEL /va-invite page, never under /va/*", () => {
    const url = vaInviteAcceptUrl("rawTok123");
    const { pathname } = new URL(url);
    expect(pathname).toBe("/va-invite/rawTok123");
    // Regression pin (Inc 9): anything under /va/* is the confined VA
    // workspace — the middleware bounces the not-yet-VA recipient to
    // /dashboard before they can accept, which killed the flow once.
    expect(pathname.startsWith("/va/")).toBe(false);
    expect(url).toContain(encodeURIComponent("rawTok123"));
  });
});
