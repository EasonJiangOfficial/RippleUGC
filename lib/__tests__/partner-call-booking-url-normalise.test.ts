/**
 * lib/__tests__/partner-call-booking-url-normalise.test.ts
 *
 * `normalisePartnerCallBookingUrl` is the READ-side rule for a value that is
 * rendered straight into an `href` a creator clicks. Two things it must do:
 *
 *   · treat absent / empty / whitespace-only identically — the shape a
 *     half-configured deployment actually produces — and return null, which
 *     makes the partner-call gate ABSENT rather than stuck;
 *   · refuse anything that is not http(s). `z.string().url()` on the admin
 *     write path accepts `javascript:` and `data:` (zod only asks whether
 *     `new URL()` parses), and the column is also reachable by a direct DB
 *     edit, so the protocol check has to exist on the read side too.
 */
import { describe, it, expect } from "vitest";
import { normalisePartnerCallBookingUrl } from "@/lib/site-settings";

describe("absent / blank values are all 'not configured'", () => {
  it.each([null, undefined, "", "   ", "\t\n"])("%p → null", (raw) => {
    expect(normalisePartnerCallBookingUrl(raw as string | null | undefined)).toBeNull();
  });

  it("a non-string is null, not a crash", () => {
    expect(normalisePartnerCallBookingUrl(42 as unknown as string)).toBeNull();
  });
});

describe("only http(s) survives", () => {
  it("accepts the owner's Google appointment schedule", () => {
    const url = "https://calendar.app.google/qxYquvptmbEYugkJA";
    expect(normalisePartnerCallBookingUrl(url)).toBe(url);
  });

  it("accepts a Calendly link too — the setting holds a URL, not a vendor", () => {
    expect(normalisePartnerCallBookingUrl("https://calendly.com/ripple/partner")).toBe(
      "https://calendly.com/ripple/partner",
    );
  });

  it("accepts plain http (a self-hosted or staging scheduler)", () => {
    expect(normalisePartnerCallBookingUrl("http://localhost:3000/book")).toBe(
      "http://localhost:3000/book",
    );
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
  ])("refuses %s", (raw) => {
    // Each of these PARSES as a URL, so zod's .url() alone would let them
    // through. This is the check that stops one becoming an href.
    expect(normalisePartnerCallBookingUrl(raw)).toBeNull();
  });

  it("refuses a bare string that is not a URL at all", () => {
    expect(normalisePartnerCallBookingUrl("book a call with us")).toBeNull();
    expect(normalisePartnerCallBookingUrl("calendar.app.google/abc")).toBeNull();
  });

  it("trims surrounding whitespace rather than rejecting a pasted value", () => {
    expect(normalisePartnerCallBookingUrl("  https://calendar.app.google/x  ")).toBe(
      "https://calendar.app.google/x",
    );
  });
});
