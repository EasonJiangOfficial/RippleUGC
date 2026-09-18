import { describe, expect, it } from "vitest";
import {
  EMAIL_BRAND,
  emailEyebrow,
  emailShell,
  emailUnsubscribeBlock,
  emailSettingsEmailsUrl,
} from "../brand";

describe("shared email logo", () => {
  it("renders one absolute PNG logo with dimensions and an accessible fallback", () => {
    const html = emailShell(`${emailEyebrow()}<h1>Post scheduled</h1>`);
    expect(html.match(/<img\b/g)).toHaveLength(1);
    expect(html).toContain('src="https://www.rippleugc.com/Full-black-transparent.png"');
    expect(html).toContain('alt="Ripple"');
    expect(html).toContain('width="159" height="40"');
    expect(html).not.toContain(">RippleUGC</p>");
  });

  it("does not repeat the brand eyebrow for status emails", () => {
    expect(emailEyebrow("RippleUGC", EMAIL_BRAND.danger)).toBe("");
    expect(emailEyebrow("RippleUGC", EMAIL_BRAND.success)).toBe("");
  });

  it("preserves custom labels, content, footer links and shell width", () => {
    const inner = `${emailEyebrow("Editor payouts")}<p>Payment ready</p><a href="https://www.rippleugc.com/settings">Unsubscribe</a>`;
    expect(emailEyebrow("Editor payouts")).toContain(">Editor payouts</p>");
    expect(emailShell(inner, 640)).toContain(inner);
    expect(emailShell(inner, 640)).toContain("max-width:640px");
  });

  it("puts an Unsubscribe button on every shell that opens Settings emails", () => {
    const html = emailShell("<p>Post is live</p>");
    expect(html).toContain(">Unsubscribe</a>");
    expect(html).toContain("/settings#emails");
    expect(html).toContain(emailSettingsEmailsUrl());
    expect(emailUnsubscribeBlock()).toContain(">Unsubscribe</a>");
  });
});
