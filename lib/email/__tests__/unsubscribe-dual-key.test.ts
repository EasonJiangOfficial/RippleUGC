/**
 * Unsubscribe links survive an ENCRYPTION_KEY rotation: sign with the primary
 * key only, verify against ENCRYPTION_KEY and ENCRYPTION_KEY_PREVIOUS.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { createHmac } from "node:crypto";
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

  it.each([["whitespace", "   "], ["placeholder", "changeme"], ["short hex", "abcd1234"]])(
    "a %s ENCRYPTION_KEY_PREVIOUS is not a verify key (anyone could compute it)",
    (_label, previous) => {
      keys(NEW, previous);
      // A token forged exactly the way the module signs, with PREVIOUS as the secret.
      const forgedKey = createHmac("sha256", previous).update("rippleugc:email-unsubscribe:v1").digest();
      const body = Buffer.from(
        JSON.stringify({ p: "daily-target", u: "victim", e: Date.now() + 60_000 }),
      ).toString("base64url");
      const sig = createHmac("sha256", forgedKey).update(body).digest("base64url");
      expect(verifyUnsubscribeToken(`${body}.${sig}`)).toBeNull();
      // The valid primary still works alongside it.
      expect(verifyUnsubscribeToken(createUnsubscribeToken("u7"))).toEqual({ userId: "u7" });
    },
  );

  it("a blank or invalid primary mints no link (no guessable signing key)", () => {
    keys("   ");
    expect(createUnsubscribeToken("u8")).toBeNull();
    keys("changeme");
    expect(createUnsubscribeToken("u8")).toBeNull();
  });

  it("a forged signature is rejected with both keys set", () => {
    keys(NEW, OLD);
    const token = createUnsubscribeToken("u6")!;
    expect(verifyUnsubscribeToken(`${token}x`)).toBeNull();
    expect(verifyUnsubscribeToken(`${token.slice(0, token.lastIndexOf("."))}.AAAA`)).toBeNull();
  });
});

describe("a malformed ENCRYPTION_KEY_PREVIOUS on the verify path", () => {
  it("warns once, naming the var and never the value", async () => {
    vi.resetModules(); // fresh warn-once state in lib/encrypt
    const mod = await import("@/lib/email/unsubscribe");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      keys(OLD);
      const token = mod.createUnsubscribeToken("u9")!;
      keys(NEW, `${OLD}\n`);
      expect(mod.verifyUnsubscribeToken(token)).toBeNull();
      expect(mod.verifyUnsubscribeToken(token)).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      const msg = String(warn.mock.calls[0][0]);
      expect(msg).toContain("ENCRYPTION_KEY_PREVIOUS");
      expect(msg).not.toContain(OLD);
    } finally {
      warn.mockRestore();
    }
  });
});
