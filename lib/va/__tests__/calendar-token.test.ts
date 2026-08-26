/**
 * lib/va/__tests__/calendar-token.test.ts — adversarial unit tests for the
 * HMAC-derived VA calendar-feed token (Increment 7 / §4b).
 *
 * FOCUS: determinism (stable subscription URL), unforgeability (tampered body or
 * signature → null), domain separation (a token minted under a different label
 * must not verify), constant-time compare, and graceful null on a missing secret
 * so a PUBLIC request path never throws.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHmac } from "crypto";
import { signCalendarToken, verifyCalendarToken } from "@/lib/va/calendar-token";

const SECRET = "test-nextauth-secret";

beforeEach(() => {
  process.env.NEXTAUTH_SECRET = SECRET;
  delete process.env.CALENDAR_TOKEN_SECRET;
});

afterEach(() => {
  delete process.env.CALENDAR_TOKEN_SECRET;
});

describe("signCalendarToken / verifyCalendarToken", () => {
  it("round-trips a vaUserId", () => {
    const token = signCalendarToken("va-123");
    expect(verifyCalendarToken(token)).toBe("va-123");
  });

  it("is DETERMINISTIC — same VA always mints the identical token (stable URL)", () => {
    expect(signCalendarToken("va-123")).toBe(signCalendarToken("va-123"));
  });

  it("mints DIFFERENT tokens for different VAs", () => {
    expect(signCalendarToken("va-a")).not.toBe(signCalendarToken("va-b"));
    expect(verifyCalendarToken(signCalendarToken("va-a"))).toBe("va-a");
  });

  it("rejects a tampered payload body (signature no longer matches)", () => {
    const token = signCalendarToken("va-123");
    const [, sig] = token.split(".");
    const forgedBody = Buffer.from(JSON.stringify({ v: "va-999" })).toString(
      "base64url",
    );
    expect(verifyCalendarToken(`${forgedBody}.${sig}`)).toBeNull();
  });

  it("rejects a tampered signature", () => {
    const token = signCalendarToken("va-123");
    const [body] = token.split(".");
    expect(verifyCalendarToken(`${body}.AAAA`)).toBeNull();
  });

  it("is DOMAIN-SEPARATED — a raw HMAC without the va-cal: prefix does not verify", () => {
    // Simulate a signature computed like retry-token.ts (NO domain prefix).
    const body = Buffer.from(JSON.stringify({ v: "va-123" })).toString(
      "base64url",
    );
    const foreignSig = createHmac("sha256", SECRET).update(body).digest(
      "base64url",
    );
    expect(verifyCalendarToken(`${body}.${foreignSig}`)).toBeNull();
  });

  it("rejects malformed, empty, and dot-only tokens", () => {
    expect(verifyCalendarToken(null)).toBeNull();
    expect(verifyCalendarToken(undefined)).toBeNull();
    expect(verifyCalendarToken("")).toBeNull();
    expect(verifyCalendarToken("nodot")).toBeNull();
    expect(verifyCalendarToken(".")).toBeNull();
    expect(verifyCalendarToken("abc.")).toBeNull();
    expect(verifyCalendarToken(".abc")).toBeNull();
  });

  it("rejects an oversized token without crashing", () => {
    expect(verifyCalendarToken("a".repeat(5000) + ".b")).toBeNull();
  });

  it("rejects a valid-signature token whose payload lacks a string `v`", () => {
    // Sign a wrong-shaped body with the CORRECT domain-prefixed HMAC.
    const body = Buffer.from(JSON.stringify({ nope: 1 })).toString("base64url");
    const sig = createHmac("sha256", SECRET)
      .update("va-cal:" + body)
      .digest("base64url");
    expect(verifyCalendarToken(`${body}.${sig}`)).toBeNull();
  });

  it("returns null (not throw) when the signing secret is missing on verify", () => {
    const token = signCalendarToken("va-123");
    delete process.env.NEXTAUTH_SECRET;
    expect(() => verifyCalendarToken(token)).not.toThrow();
    expect(verifyCalendarToken(token)).toBeNull();
  });

  it("honors a dedicated CALENDAR_TOKEN_SECRET when set", () => {
    process.env.CALENDAR_TOKEN_SECRET = "dedicated-secret";
    const token = signCalendarToken("va-123");
    expect(verifyCalendarToken(token)).toBe("va-123");
    // A token signed under the dedicated secret must NOT verify once it's gone
    // and only NEXTAUTH_SECRET remains.
    delete process.env.CALENDAR_TOKEN_SECRET;
    expect(verifyCalendarToken(token)).toBeNull();
  });
});
