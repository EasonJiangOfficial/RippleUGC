/**
 * Discord webhook route tests.
 *
 * Uses the REAL Ed25519 verifier (minting a keypair) so a tampered signature
 * genuinely 401s. handleApprovalDecision is mocked to assert it's called with
 * (postId, "DISCORD", decision, decidedBy, decidedByName) and to drive the
 * approve / already-decided branches.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generateKeyPairSync, sign } from "crypto";
import { NextRequest } from "next/server";

const handleApprovalDecision = vi.fn();
vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: (...args: unknown[]) => handleApprovalDecision(...args),
}));

import { POST } from "../route";

// ─── Ed25519 helpers ────────────────────────────────────────────────────────

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const spki = publicKey.export({ type: "spki", format: "der" });
const PUBLIC_KEY_HEX = Buffer.from(spki.subarray(spki.length - 32)).toString("hex");

function signedRequest(body: string, opts?: { badSig?: boolean }): NextRequest {
  const timestamp = "1700000000";
  const msg = Buffer.concat([Buffer.from(timestamp), Buffer.from(body)]);
  let sigHex = sign(null, msg, privateKey).toString("hex");
  if (opts?.badSig) sigHex = (sigHex[0] === "0" ? "1" : "0") + sigHex.slice(1);
  return new NextRequest("https://app/api/webhooks/discord", {
    method: "POST",
    headers: {
      "x-signature-ed25519": sigHex,
      "x-signature-timestamp": timestamp,
      "content-type": "application/json",
    },
    body,
  });
}

describe("POST /api/webhooks/discord", () => {
  beforeEach(() => {
    process.env.DISCORD_PUBLIC_KEY = PUBLIC_KEY_HEX;
    handleApprovalDecision.mockReset();
  });
  afterEach(() => {
    delete process.env.DISCORD_PUBLIC_KEY;
  });

  it("answers a PING (type 1) with a PONG (type 1)", async () => {
    const res = await POST(signedRequest(JSON.stringify({ type: 1 })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 1 });
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("401s on a tampered signature (never decides)", async () => {
    const body = JSON.stringify({ type: 1 });
    const res = await POST(signedRequest(body, { badSig: true }));
    expect(res.status).toBe(401);
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("401s when DISCORD_PUBLIC_KEY is unset (graceful, no crash)", async () => {
    delete process.env.DISCORD_PUBLIC_KEY;
    const res = await POST(signedRequest(JSON.stringify({ type: 1 })));
    expect(res.status).toBe(401);
  });

  it("401s when the signature headers are missing", async () => {
    const req = new NextRequest("https://app/api/webhooks/discord", {
      method: "POST",
      body: JSON.stringify({ type: 1 }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("approve button → handleApprovalDecision(postId, DISCORD, APPROVED, …, origin) + UPDATE_MESSAGE", async () => {
    handleApprovalDecision.mockResolvedValueOnce({ success: true });
    const body = JSON.stringify({
      type: 3,
      data: { custom_id: "approve:post-42" },
      member: { user: { id: "u-1", global_name: "Brand Boss" } },
      channel_id: "chan-A",
      guild_id: "guild-1",
    });
    const res = await POST(signedRequest(body));
    expect(res.status).toBe(200);

    expect(handleApprovalDecision).toHaveBeenCalledTimes(1);
    // The interaction's channel_id + guild_id are threaded as the 6th arg so the
    // dispatcher can enforce channel binding (Codex defense-in-depth).
    expect(handleApprovalDecision).toHaveBeenCalledWith(
      "post-42",
      "DISCORD",
      "APPROVED",
      "u-1",
      "Brand Boss",
      { channelId: "chan-A", guildId: "guild-1" },
    );
    const json = await res.json();
    expect(json.type).toBe(7); // UPDATE_MESSAGE
    expect(json.data.components).toEqual([]); // buttons cleared
  });

  it("channel-mismatch (dispatcher refuses) → ephemeral notice, message not updated", async () => {
    // A legitimately-signed interaction from the WRONG channel: the dispatcher
    // returns failure, and the route shows the ephemeral notice (never UPDATE).
    handleApprovalDecision.mockResolvedValueOnce({
      success: false,
      error: "Approval channel mismatch — this decision is not authorized for this post.",
    });
    const body = JSON.stringify({
      type: 3,
      data: { custom_id: "approve:post-42" },
      member: { user: { id: "u-1", global_name: "Boss" } },
      channel_id: "wrong-channel",
      guild_id: "guild-1",
    });
    const res = await POST(signedRequest(body));
    const json = await res.json();
    expect(json.type).toBe(4); // CHANNEL_MESSAGE_WITH_SOURCE (ephemeral)
    expect(json.data.flags).toBe(64);
    expect(json.data.content).toMatch(/mismatch/i);
  });

  it("reject button → REJECTED decision is forwarded", async () => {
    handleApprovalDecision.mockResolvedValueOnce({ success: true });
    const body = JSON.stringify({
      type: 3,
      data: { custom_id: "reject:post-99" },
      member: { user: { id: "u-2", username: "bob" } },
      channel_id: "chan-A",
      guild_id: "guild-1",
    });
    const res = await POST(signedRequest(body));
    expect(handleApprovalDecision).toHaveBeenCalledWith(
      "post-99",
      "DISCORD",
      "REJECTED",
      "u-2",
      "bob",
      { channelId: "chan-A", guildId: "guild-1" },
    );
    const json = await res.json();
    expect(json.type).toBe(7);
  });

  it("already-decided → ephemeral notice (flag 64), not an UPDATE_MESSAGE", async () => {
    handleApprovalDecision.mockResolvedValueOnce({
      success: false,
      error: "Post is already SCHEDULED",
    });
    const body = JSON.stringify({
      type: 3,
      data: { custom_id: "approve:post-42" },
      member: { user: { id: "u-1", global_name: "Boss" } },
    });
    const res = await POST(signedRequest(body));
    const json = await res.json();
    expect(json.type).toBe(4); // CHANNEL_MESSAGE_WITH_SOURCE
    expect(json.data.flags).toBe(64); // EPHEMERAL
    expect(json.data.content).toContain("already");
  });

  it("ignores an unrecognized component custom_id (no decision)", async () => {
    const body = JSON.stringify({ type: 3, data: { custom_id: "unrelated:x" } });
    const res = await POST(signedRequest(body));
    expect(res.status).toBe(200);
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });
});
