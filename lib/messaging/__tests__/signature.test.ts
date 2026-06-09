/**
 * Signature-verification tests for both platforms.
 *
 * Discord: Ed25519 over `timestamp + rawBody` against a 32-byte hex public key.
 * Slack:   HMAC-SHA256 over `v0:{ts}:{rawBody}` with the signing secret, with a
 *          300s replay window.
 *
 * These exercise the real crypto (no mocks) — we mint a keypair / secret, sign a
 * payload, and assert: valid → true, tampered body → false, tampered signature
 * → false, expired/replayed timestamp → false, malformed input → false (never a
 * throw).
 */
import { describe, it, expect } from "vitest";
import { generateKeyPairSync, sign, createHmac } from "crypto";
import { verifyInteraction } from "../discord";
import { verifySlackSignature } from "../slack";

// ─── Discord Ed25519 ────────────────────────────────────────────────────────

/** Mint an Ed25519 keypair and return the 32-byte raw public key as hex. */
function ed25519Keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  // SPKI DER for Ed25519 = 12-byte header + 32-byte raw key.
  const rawHex = Buffer.from(spki.subarray(spki.length - 32)).toString("hex");
  return { privateKey, publicKeyHex: rawHex };
}

function discordSign(privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"], timestamp: string, body: string): string {
  const msg = Buffer.concat([Buffer.from(timestamp), Buffer.from(body)]);
  return sign(null, msg, privateKey).toString("hex");
}

describe("verifyInteraction (Discord Ed25519)", () => {
  const ts = "1700000000";
  const body = JSON.stringify({ type: 1 });

  it("accepts a valid signature", async () => {
    const { privateKey, publicKeyHex } = ed25519Keypair();
    const sig = discordSign(privateKey, ts, body);
    expect(await verifyInteraction(body, sig, ts, publicKeyHex)).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const { privateKey, publicKeyHex } = ed25519Keypair();
    const sig = discordSign(privateKey, ts, body);
    const tampered = JSON.stringify({ type: 1, evil: true });
    expect(await verifyInteraction(tampered, sig, ts, publicKeyHex)).toBe(false);
  });

  it("rejects a tampered timestamp", async () => {
    const { privateKey, publicKeyHex } = ed25519Keypair();
    const sig = discordSign(privateKey, ts, body);
    expect(await verifyInteraction(body, sig, "1700000999", publicKeyHex)).toBe(false);
  });

  it("rejects a signature from a different key", async () => {
    const a = ed25519Keypair();
    const b = ed25519Keypair();
    const sig = discordSign(a.privateKey, ts, body);
    // signed by A, verified against B's public key
    expect(await verifyInteraction(body, sig, ts, b.publicKeyHex)).toBe(false);
  });

  it("rejects a flipped signature byte", async () => {
    const { privateKey, publicKeyHex } = ed25519Keypair();
    const sig = discordSign(privateKey, ts, body);
    const flipped = (sig[0] === "0" ? "1" : "0") + sig.slice(1);
    expect(await verifyInteraction(body, flipped, ts, publicKeyHex)).toBe(false);
  });

  it("returns false (no throw) on malformed hex inputs", async () => {
    expect(await verifyInteraction(body, "zzzz", ts, "not-hex")).toBe(false);
    expect(await verifyInteraction(body, "ab", ts, "abcd")).toBe(false); // wrong lengths
  });

  it("returns false on empty/missing inputs", async () => {
    const { publicKeyHex } = ed25519Keypair();
    expect(await verifyInteraction("", "", "", "")).toBe(false);
    expect(await verifyInteraction(body, "", ts, publicKeyHex)).toBe(false);
    expect(await verifyInteraction(body, "ab".repeat(64), ts, "")).toBe(false);
  });
});

// ─── Slack HMAC ─────────────────────────────────────────────────────────────

function slackSign(secret: string, ts: string, body: string): string {
  return "v0=" + createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex");
}

describe("verifySlackSignature (HMAC)", () => {
  const secret = "8f742231b10e8888abcd99yyyzzz85a5";
  const body = "payload=%7B%22type%22%3A%22block_actions%22%7D";

  function now(): string {
    return Math.floor(Date.now() / 1000).toString();
  }

  it("accepts a valid signature within the replay window", async () => {
    const ts = now();
    const sig = slackSign(secret, ts, body);
    expect(await verifySlackSignature(body, sig, ts, secret)).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const ts = now();
    const sig = slackSign(secret, ts, body);
    expect(await verifySlackSignature(body + "&x=1", sig, ts, secret)).toBe(false);
  });

  it("rejects a wrong signing secret", async () => {
    const ts = now();
    const sig = slackSign(secret, ts, body);
    expect(await verifySlackSignature(body, sig, ts, "wrong-secret")).toBe(false);
  });

  it("rejects an expired (replayed) timestamp beyond 300s", async () => {
    const oldTs = (Math.floor(Date.now() / 1000) - 301).toString();
    const sig = slackSign(secret, oldTs, body); // correctly signed but stale
    expect(await verifySlackSignature(body, sig, oldTs, secret)).toBe(false);
  });

  it("accepts a timestamp at the edge of the window (<=300s)", async () => {
    const edgeTs = (Math.floor(Date.now() / 1000) - 299).toString();
    const sig = slackSign(secret, edgeTs, body);
    expect(await verifySlackSignature(body, sig, edgeTs, secret)).toBe(true);
  });

  it("rejects a future timestamp beyond the window", async () => {
    const futureTs = (Math.floor(Date.now() / 1000) + 600).toString();
    const sig = slackSign(secret, futureTs, body);
    expect(await verifySlackSignature(body, sig, futureTs, secret)).toBe(false);
  });

  it("rejects a non-numeric / empty / missing inputs without throwing", async () => {
    expect(await verifySlackSignature(body, "v0=abc", "not-a-number", secret)).toBe(false);
    expect(await verifySlackSignature("", "", "", "")).toBe(false);
    expect(await verifySlackSignature(body, "v0=short", now(), secret)).toBe(false);
  });
});
