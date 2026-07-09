import { describe, it, expect } from "vitest";
import { createHash } from "crypto";
import { generateInviteToken, hashInviteToken } from "../invite-token";

describe("hashInviteToken", () => {
  it("produces the canonical lowercase-hex SHA-256 (known vector)", () => {
    // Independent reference: sha256("test") — pins the exact formula the
    // 20260708150000 migration backfill reproduces in Postgres
    // (encode(sha256(convert_to(token,'UTF8')),'hex')).
    expect(hashInviteToken("test")).toBe(
      "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    );
  });

  it("is deterministic and 64 lowercase hex chars", () => {
    const h1 = hashInviteToken("some-raw-token");
    const h2 = hashInviteToken("some-raw-token");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it("differs for different inputs (including near-collisions)", () => {
    expect(hashInviteToken("token-a")).not.toBe(hashInviteToken("token-b"));
    expect(hashInviteToken("Token-a")).not.toBe(hashInviteToken("token-a"));
    expect(hashInviteToken("")).not.toBe(hashInviteToken(" "));
  });

  it("matches an independently computed digest over UTF-8 bytes", () => {
    const raw = generateInviteToken();
    const reference = createHash("sha256")
      .update(Buffer.from(raw, "utf8"))
      .digest("hex");
    expect(hashInviteToken(raw)).toBe(reference);
  });
});

describe("generateInviteToken", () => {
  it("mints 32-char base64url tokens (24 bytes of entropy)", () => {
    const t = generateInviteToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it("never repeats across calls", () => {
    const seen = new Set(Array.from({ length: 50 }, () => generateInviteToken()));
    expect(seen.size).toBe(50);
  });
});
