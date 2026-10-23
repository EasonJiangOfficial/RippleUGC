/**
 * Unsubscribe links survive an ENCRYPTION_KEY rotation: sign with the primary
 * key only, verify against ENCRYPTION_KEY and ENCRYPTION_KEY_PREVIOUS.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { createUnsubscribeToken, verifyUnsubscribeToken } from "@/lib/email/unsubscribe";

const OLD = "0123456789abcdef".repeat(4);
const NEW = "fedcba9876543210".repeat(4);
const THIRD = "a".repeat(64);

function keys(primary: string, previous = "") {
  vi.stubEnv("ENCRYPTION_KEY", primary);
  vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", previous);
}

afterEach(() => vi.unstubAllEnvs());

describe("unsubscribe tokens across a key rotation", () => {
  it("a link emailed under the old key still verifies after the swap", () => {
    keys(OLD);
    const token = createUnsubscribeToken("u1")!;
    keys(NEW, OLD);
    expect(verifyUnsubscribeToken(token)).toEqual({ userId: "u1" });
  });

  it("a link minted after the swap verifies", () => {
    keys(NEW, OLD);
    expect(verifyUnsubscribeToken(createUnsubscribeToken("u2"))).toEqual({ userId: "u2" });
  });

  it("signs with the primary key only", () => {
    keys(NEW, OLD);
    const token = createUnsubscribeToken("u3")!;
    keys(OLD);
    expect(verifyUnsubscribeToken(token)).toBeNull();
    keys(NEW);
    expect(verifyUnsubscribeToken(token)).toEqual({ userId: "u3" });
  });

  it("a token under neither key is rejected", () => {
    keys(THIRD);
    const token = createUnsubscribeToken("u4")!;
    keys(NEW, OLD);
    expect(verifyUnsubscribeToken(token)).toBeNull();
  });

  it("PREVIOUS unset: an old-key link is rejected, exactly as before", () => {
    keys(OLD);
    const token = createUnsubscribeToken("u5")!;
    keys(NEW);
    expect(verifyUnsubscribeToken(token)).toBeNull();
  });

  it("a forged signature is rejected with both keys set", () => {
    keys(NEW, OLD);
    const token = createUnsubscribeToken("u6")!;
    expect(verifyUnsubscribeToken(`${token}x`)).toBeNull();
    expect(verifyUnsubscribeToken(`${token.slice(0, token.lastIndexOf("."))}.AAAA`)).toBeNull();
  });
});
