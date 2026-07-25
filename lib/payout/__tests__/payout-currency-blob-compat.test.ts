/**
 * Storing the payout currency inside the EXISTING encrypted `details` blob.
 *
 * The currency lives as an optional key in `CreatorPayoutInfo.details` — an
 * AES-256-GCM-encrypted JSON document — rather than as a new Prisma column. That
 * choice is only safe if adding the key is genuinely additive: every blob
 * already in production has no such key, and must keep decrypting, parsing and
 * round-tripping exactly as it does today.
 *
 * These tests use the REAL `lib/encrypt` (not a stub) against a throwaway key,
 * because the whole question is whether real ciphertext survives.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomBytes } from "crypto";

// `wise-eligibility` also exports DB-backed helpers, so importing it pulls in
// the prisma client. Stub it — nothing here touches the database.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

let encrypt: (p: string) => string;
let decrypt: (c: string) => string;
let parseWiseEmail: (d: string) => string | undefined;
let parseWisePayoutCurrency: (d: string) => string | undefined;

beforeAll(async () => {
  // A real 32-byte key, generated per run — never a fixture secret.
  process.env.ENCRYPTION_KEY = randomBytes(32).toString("hex");
  ({ encrypt, decrypt } = await import("@/lib/encrypt"));
  ({ parseWiseEmail, parseWisePayoutCurrency } = await import(
    "@/lib/payout/wise-eligibility"
  ));
});

/** Exactly what a creator who set up Wise before this feature has stored. */
const LEGACY_DETAILS = {
  wiseEmail: "creator@example.com",
  wisePaymentLink: "https://wise.com/pay/me/creator",
};

describe("existing blobs without the currency key", () => {
  it("decrypt and round-trip byte-for-byte unchanged", () => {
    const plaintext = JSON.stringify(LEGACY_DETAILS);
    const roundTripped = decrypt(encrypt(plaintext));

    // Not just "deep-equals after parsing" — the literal JSON text survives.
    expect(roundTripped).toBe(plaintext);
    expect(JSON.parse(roundTripped)).toEqual(LEGACY_DETAILS);
  });

  it("yield NO currency — which is the USD default, not an error", () => {
    const blob = encrypt(JSON.stringify(LEGACY_DETAILS));
    expect(parseWisePayoutCurrency(blob)).toBeUndefined();
    // And the pre-existing reader is untouched by the new key's absence.
    expect(parseWiseEmail(blob)).toBe("creator@example.com");
  });
});

describe("blobs that DO carry the currency key", () => {
  it("do not disturb any pre-existing field", () => {
    const withCurrency = { ...LEGACY_DETAILS, wisePayoutCurrency: "PHP" };
    const blob = encrypt(JSON.stringify(withCurrency));

    // Every reader that existed before still sees exactly what it saw.
    expect(parseWiseEmail(blob)).toBe("creator@example.com");
    expect(JSON.parse(decrypt(blob))).toMatchObject(LEGACY_DETAILS);
    // ...plus the new one.
    expect(parseWisePayoutCurrency(blob)).toBe("PHP");
  });

  it("normalize the stored code on read, so a stray lowercase blob still works", () => {
    const blob = encrypt(
      JSON.stringify({ ...LEGACY_DETAILS, wisePayoutCurrency: " php " }),
    );
    expect(parseWisePayoutCurrency(blob)).toBe("PHP");
  });

  it("treat a blank stored currency as no choice at all", () => {
    const blob = encrypt(
      JSON.stringify({ ...LEGACY_DETAILS, wisePayoutCurrency: "   " }),
    );
    expect(parseWisePayoutCurrency(blob)).toBeUndefined();
  });
});

describe("a corrupted blob", () => {
  it("yields no currency instead of throwing — a bad blob must not invent a send", () => {
    expect(parseWisePayoutCurrency("gcm:not:valid:ciphertext")).toBeUndefined();
    // Same fail-safe behaviour the pre-existing email reader already had.
    expect(parseWiseEmail("gcm:not:valid:ciphertext")).toBeUndefined();
  });
});
