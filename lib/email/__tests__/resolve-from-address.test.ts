/**
 * Guards the #1 email-outage footgun: a RESEND_FROM pointing at Resend's
 * shared sandbox sender (onboarding@resend.dev) must be ignored in favour of
 * the verified-domain default, since the sandbox sender 403s every recipient
 * except the account owner ("testing emails only").
 */
import { describe, it, expect, afterEach } from "vitest";
import { resolveFromAddress } from "@/lib/email/providers";

const DEFAULT = "RippleUGC <noreply@rippleugc.com>";
const original = process.env.RESEND_FROM;

afterEach(() => {
  if (original === undefined) delete process.env.RESEND_FROM;
  else process.env.RESEND_FROM = original;
});

describe("resolveFromAddress", () => {
  it("ignores the resend.dev sandbox sender → uses the verified default", () => {
    process.env.RESEND_FROM = "RippleUGC <onboarding@resend.dev>";
    expect(resolveFromAddress()).toBe(DEFAULT);
  });

  it("ignores ANY @resend.dev address", () => {
    process.env.RESEND_FROM = "test@resend.dev";
    expect(resolveFromAddress()).toBe(DEFAULT);
  });

  it("uses the default when RESEND_FROM is unset", () => {
    delete process.env.RESEND_FROM;
    expect(resolveFromAddress()).toBe(DEFAULT);
  });

  it("keeps a real verified-domain RESEND_FROM", () => {
    process.env.RESEND_FROM = "RippleUGC <noreply@rippleugc.com>";
    expect(resolveFromAddress()).toBe("RippleUGC <noreply@rippleugc.com>");
  });

  it("keeps any other custom non-sandbox sender", () => {
    process.env.RESEND_FROM = "Support <hello@rippleugc.com>";
    expect(resolveFromAddress()).toBe("Support <hello@rippleugc.com>");
  });
});
