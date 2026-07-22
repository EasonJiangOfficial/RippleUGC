/**
 * lib/payout/__tests__/recipient-fingerprint.test.ts — adversarial unit tests
 * for the recipient-binding fingerprint + preview mask (WISE-DESIGN-SPEC §3.5,
 * §6 invariant 5: "preview returns masked recipient + payoutInfoVersion +
 * recipient HMAC; POST echoes them; 409 on drift before claim").
 *
 * FOCUS:
 *  - Determinism/stability of `recipientFingerprint` across object key-order,
 *    surrounding whitespace, and letter-case permutations (so an unchanged
 *    destination NEVER drifts and falsely 409s).
 *  - Distinct destinations (different value, different method, or the same
 *    value bound to a different field) yield DISTINCT fingerprints.
 *  - The fingerprint is keyed by ENCRYPTION_KEY (changing the key changes the
 *    output) and NEVER leaks the raw destination.
 *  - Fail-closed: a missing/short ENCRYPTION_KEY throws rather than emitting a
 *    guessable/unkeyed digest.
 *  - `maskRecipientEmail` is deterministic, case/whitespace-insensitive, and
 *    renders the `a•••@d•••.com` preview shape without leaking length.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  recipientFingerprint,
  maskRecipientEmail,
} from "@/lib/payout/recipient-fingerprint";

const KEY_A =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"; // 64 hex = 32 bytes
const KEY_B =
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

const HEX64 = /^[0-9a-f]{64}$/;

let savedKey: string | undefined;

beforeEach(() => {
  savedKey = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = KEY_A;
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = savedKey;
});

describe("recipientFingerprint", () => {
  it("produces a 64-char lowercase hex digest", () => {
    const fp = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
    });
    expect(fp).toMatch(HEX64);
  });

  it("is stable regardless of object key insertion order", () => {
    const a = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
      wisePaymentLink: "https://wise.com/pay/alice",
    });
    const b = recipientFingerprint({
      wisePaymentLink: "https://wise.com/pay/alice",
      wiseEmail: "alice@example.com",
      method: "WISE",
    });
    expect(a).toBe(b);
  });

  it("ignores surrounding whitespace on method and destination fields", () => {
    const clean = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
    });
    const padded = recipientFingerprint({
      method: "  WISE  ",
      wiseEmail: "\t alice@example.com \n",
    });
    expect(padded).toBe(clean);
  });

  it("is case-insensitive on method and destination fields", () => {
    const lower = recipientFingerprint({
      method: "wise",
      wiseEmail: "alice@example.com",
    });
    const upper = recipientFingerprint({
      method: "WISE",
      wiseEmail: "ALICE@Example.COM",
    });
    expect(upper).toBe(lower);
  });

  it("distinguishes different destination values", () => {
    const alice = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
    });
    const bob = recipientFingerprint({
      method: "WISE",
      wiseEmail: "bob@example.com",
    });
    expect(alice).not.toBe(bob);
  });

  it("distinguishes the same value bound to a different method", () => {
    const wise = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
    });
    const paypal = recipientFingerprint({
      method: "PAYPAL",
      wiseEmail: "alice@example.com",
    });
    expect(wise).not.toBe(paypal);
  });

  it("distinguishes the same value bound to a different destination field", () => {
    const asWise = recipientFingerprint({
      method: "WISE",
      wiseEmail: "shared@example.com",
    });
    const asPaypal = recipientFingerprint({
      method: "WISE",
      paypalEmail: "shared@example.com",
    });
    expect(asWise).not.toBe(asPaypal);
  });

  it("distinguishes a wisePaymentLink change", () => {
    const one = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
      wisePaymentLink: "https://wise.com/pay/alice",
    });
    const two = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
      wisePaymentLink: "https://wise.com/pay/alice-2",
    });
    expect(one).not.toBe(two);
  });

  it("treats an omitted field the same as an empty/blank field", () => {
    const omitted = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
    });
    const blank = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
      wisePaymentLink: "   ",
    });
    expect(blank).toBe(omitted);
  });

  it("is keyed by ENCRYPTION_KEY — a different key yields a different digest", () => {
    const underA = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
    });
    process.env.ENCRYPTION_KEY = KEY_B;
    const underB = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
    });
    expect(underB).toMatch(HEX64);
    expect(underB).not.toBe(underA);
  });

  it("never leaks the raw destination in the digest", () => {
    const fp = recipientFingerprint({
      method: "WISE",
      wiseEmail: "alice@example.com",
      wisePaymentLink: "https://wise.com/pay/alice",
    });
    expect(fp).not.toContain("alice");
    expect(fp).not.toContain("example.com");
    expect(fp).not.toContain("wise.com");
  });

  it("throws fail-closed when ENCRYPTION_KEY is absent", () => {
    delete process.env.ENCRYPTION_KEY;
    expect(() =>
      recipientFingerprint({ method: "WISE", wiseEmail: "alice@example.com" }),
    ).toThrow();
  });

  it("throws fail-closed when ENCRYPTION_KEY is malformed (wrong length)", () => {
    process.env.ENCRYPTION_KEY = "deadbeef";
    expect(() =>
      recipientFingerprint({ method: "WISE", wiseEmail: "alice@example.com" }),
    ).toThrow();
  });
});

describe("maskRecipientEmail", () => {
  it("renders the a•••@d•••.com preview shape", () => {
    expect(maskRecipientEmail("alice@domain.com")).toBe("a•••@d•••.com");
  });

  it("is deterministic for the same input", () => {
    const first = maskRecipientEmail("alice@domain.com");
    const second = maskRecipientEmail("alice@domain.com");
    expect(first).toBe(second);
  });

  it("is case- and whitespace-insensitive", () => {
    expect(maskRecipientEmail("  ALICE@Domain.COM ")).toBe(
      maskRecipientEmail("alice@domain.com"),
    );
  });

  it("does not leak the local-part or domain length (fixed bullet run)", () => {
    const short = maskRecipientEmail("a@b.com");
    const long = maskRecipientEmail("alexandra@bigcorporation.com");
    // Same visible shape: one leading char + fixed bullets on each side of @,
    // regardless of how long the underlying parts are.
    expect(short).toBe("a•••@b•••.com");
    expect(long).toBe("a•••@b•••.com");
  });

  it("preserves the full TLD (last dotted segment) for display", () => {
    // Domain `mail.co.uk` → first char + bullets + final `.uk` segment.
    expect(maskRecipientEmail("john@mail.co.uk")).toBe("j•••@m•••.uk");
  });

  it("does not leak the raw address body", () => {
    const masked = maskRecipientEmail("alice@domain.com");
    expect(masked).not.toContain("lice");
    expect(masked).not.toContain("omain");
  });

  it("degrades to a fully-masked token for a non-email string", () => {
    expect(maskRecipientEmail("not-an-email")).toBe("•••");
    expect(maskRecipientEmail("")).toBe("•••");
  });
});
