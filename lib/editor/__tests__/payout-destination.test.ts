/**
 * lib/editor/__tests__/payout-destination.test.ts
 *
 * The PURE half of the editor's payout destination: what counts as a valid
 * PayPal address, and what a browser is allowed to see of one.
 *
 * Owner, 2026-08-09: "have them input their paypal email though".
 *
 * ⚠️ NO PROVIDER, NO PRISMA, NO CRYPTO. This module is pure by construction and
 * the file asserts that too — a future import of a payout rail here would be a
 * money capability arriving in a validation helper.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS,
  PAYPAL_EMAIL_MAX_LENGTH,
  maskPayPalEmail,
  parsePayPalEmail,
} from "../payout-destination";

describe("parsePayPalEmail — the address an editor types", () => {
  it.each([
    "editor@example.com",
    "ed.itor+paypal@example.co.uk",
    "a_b-c@sub.domain.example.com",
    "123@numbers.io",
  ])("accepts %s", (value) => {
    const parsed = parsePayPalEmail(value);
    expect(parsed.ok).toBe(true);
  });

  it("trims and LOWERCASES, so the same address compares equal every time", () => {
    const parsed = parsePayPalEmail("  Ed.Itor@Example.COM  ");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("unreachable");
    // Postgres `=` is case-sensitive; PayPal is not. Normalising once, here,
    // is what stops "Ed@x.com" and "ed@x.com" being two destinations.
    expect(parsed.email).toBe("ed.itor@example.com");
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a number", 42],
    ["an object", { email: "a@b.com" }],
    ["an empty string", ""],
    ["whitespace only", "   "],
  ])("refuses %s as MISSING", (_label, value) => {
    const parsed = parsePayPalEmail(value);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("unreachable");
    expect(parsed.rejection).toBe("MISSING");
  });

  it.each([
    "not-an-email",
    "@example.com",
    "editor@",
    "editor@example",
    "editor with space@example.com",
    "two@at@example.com",
    "editor@exam ple.com",
    'a"><script>alert(1)</script>@example.com',
    "editor@example.com, attacker@evil.com",
  ])("refuses %j as MALFORMED", (value) => {
    const parsed = parsePayPalEmail(value);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("unreachable");
    expect(parsed.rejection).toBe("MALFORMED");
  });

  it("refuses an over-long address before anything else looks at it", () => {
    const long = `${"a".repeat(PAYPAL_EMAIL_MAX_LENGTH)}@example.com`;
    const parsed = parsePayPalEmail(long);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("unreachable");
    expect(parsed.rejection).toBe("TOO_LONG");
  });

  it("NEVER echoes the refused value back in the error message", () => {
    // An error message is logged, rendered and pasted into support threads far
    // more casually than a response body — and a mistyped address is still
    // somebody's address.
    const parsed = parsePayPalEmail("secret.person@private-no-tld");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("unreachable");
    expect(parsed.error).not.toContain("secret.person");
    expect(parsed.error).not.toContain("private-no-tld");
  });

  it("returns the mask alongside the address, so both are written together", () => {
    const parsed = parsePayPalEmail("editor@example.com");
    if (!parsed.ok) throw new Error("unreachable");
    expect(parsed.masked).toBe(maskPayPalEmail(parsed.email));
  });
});

describe("maskPayPalEmail — the ONLY form a browser may see", () => {
  it("hides the local part and keeps the domain", () => {
    // The domain is what lets an editor recognise WHICH of their addresses is
    // on file; the local part is what identifies the person.
    expect(maskPayPalEmail("editor@example.com")).toBe("ed****@example.com");
  });

  it("never reveals a one-character local part", () => {
    // Showing "the first character" of a 1-char local part shows all of it.
    expect(maskPayPalEmail("a@example.com")).toBe("*@example.com");
  });

  it.each([
    "editor@example.com",
    "a@example.com",
    "ab@example.com",
    "verylongaddress@example.com",
  ])("the mask of %s is never the address itself", (email) => {
    const masked = maskPayPalEmail(email);
    expect(masked).not.toBe(email);
    expect(masked).toContain("*");
    // Non-vacuity: the local part must actually have lost characters.
    const localBefore = email.slice(0, email.lastIndexOf("@"));
    const localAfter = masked.slice(0, masked.lastIndexOf("@"));
    expect(localAfter.replace(/\*/g, "").length).toBeLessThan(localBefore.length);
  });

  it("falls back to *** rather than returning a surprising value unmasked", () => {
    // Called on values read back from the DB, which a migration or a manual fix
    // could have left in any shape.
    expect(maskPayPalEmail("no-at-sign")).toBe("***");
    expect(maskPayPalEmail("@leading")).toBe("***");
    expect(maskPayPalEmail("")).toBe("***");
  });
});

describe("the forbidden-response list is real and is used", () => {
  it("names the ciphertext column and a plausible plaintext key", () => {
    expect([...EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS]).toContain(
      "paypalEmailEncrypted",
    );
    expect([...EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS]).toContain("paypalEmail");
    // Non-vacuity: an EMPTY list would make every sentinel that iterates it
    // pass without asserting anything at all — the exact failure
    // lib/connected-account/forbidden-response-fields.ts was split to fix.
    expect(EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS.length).toBeGreaterThan(0);
  });

  it("does NOT list the masked field — that one is meant to be returned", () => {
    expect([...EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS]).not.toContain(
      "paypalEmailMasked",
    );
  });
});

describe("this module stays pure", () => {
  it("imports no Prisma, no crypto, no payout rail and no Next", () => {
    const root = path.resolve(__dirname, "..", "..", "..");
    const src = fs.readFileSync(
      path.join(root, "lib/editor/payout-destination.ts"),
      "utf8",
    );
    // Strip comments first — the header discusses encryption, payouts and the
    // rail type at length precisely so a reader does not wire them in here, and
    // a naive search would flag that prose as the violation it warns against.
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    expect(code).not.toMatch(/from "@\/lib\/prisma"/);
    expect(code).not.toMatch(/from "@\/lib\/encrypt"/);
    expect(code).not.toMatch(/lib\/editor\/payout"/);
    expect(code).not.toMatch(/from "next/);
    // Non-vacuity: the stripper still sees real code.
    expect(code).toMatch(/export function maskPayPalEmail/);
  });
});
