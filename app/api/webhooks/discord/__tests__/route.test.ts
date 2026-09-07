/**
 * Discord webhook route tests.
 *
 * Uses the REAL Ed25519 verifier (minting a keypair) so a tampered signature
 * genuinely 401s — on BUTTON (type 3) and MODAL_SUBMIT (type 5) interactions
 * alike. handleApprovalDecision is mocked to assert it's called with
 * (postId, "DISCORD", decision, decidedBy, decidedByName, origin, opts) and to
 * drive the approve / already-decided / channel-mismatch branches. prisma is
 * mocked for the reject-button status pre-check (modal vs "already decided").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generateKeyPairSync, sign } from "crypto";
import { NextRequest } from "next/server";

const handleApprovalDecision = vi.fn();
vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: (...args: unknown[]) => handleApprovalDecision(...args),
}));

const postFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findUnique: (...args: unknown[]) => postFindUnique(...args),
    },
  },
}));

import { POST } from "../route";

// ─── Ed25519 helpers ────────────────────────────────────────────────────────

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const spki = publicKey.export({ type: "spki", format: "der" });
const PUBLIC_KEY_HEX = Buffer.from(spki.subarray(spki.length - 32)).toString("hex");

/**
 * A correctly-signed interaction.
 *
 * ⚠️ THE TIMESTAMP DEFAULTS TO **NOW**, not to a frozen constant. It is part of
 * the signed payload, and the route rejects a stale one (replay defence), so a
 * hard-coded 2023 timestamp would make every test in this file a replay.
 * `opts.timestamp` is how the replay tests reach back in time.
 */
function signedRequest(
  body: string,
  opts?: { badSig?: boolean; timestamp?: string },
): NextRequest {
  const timestamp = opts?.timestamp ?? String(Math.floor(Date.now() / 1000));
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

/** A MODAL_SUBMIT (type 5) body with a Label-wrapped reason input. */
function modalSubmitBody(
  postId: string,
  reason: string | undefined,
  opts?: { layout?: "label" | "actionRow"; channelId?: string },
): string {
  const input = { type: 4, custom_id: "reason", ...(reason !== undefined ? { value: reason } : {}) };
  const components =
    opts?.layout === "actionRow"
      ? [{ type: 1, components: [input] }]
      : [{ type: 18, component: input }];
  return JSON.stringify({
    type: 5,
    data: { custom_id: `reject_modal:${postId}`, components },
    member: { user: { id: "u-2", username: "bob" } },
    channel_id: opts?.channelId ?? "chan-A",
    guild_id: "guild-1",
  });
}

describe("POST /api/webhooks/discord", () => {
  beforeEach(() => {
    process.env.DISCORD_PUBLIC_KEY = PUBLIC_KEY_HEX;
    handleApprovalDecision.mockReset();
    postFindUnique.mockReset();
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

  it("401s when DISCORD_PUBLIC_KEY is unset (fail closed, no crash)", async () => {
    delete process.env.DISCORD_PUBLIC_KEY;
    const res = await POST(signedRequest(JSON.stringify({ type: 1 })));
    expect(res.status).toBe(401);
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("401s when DISCORD_PUBLIC_KEY is malformed (bad webhook, fail closed)", async () => {
    process.env.DISCORD_PUBLIC_KEY = "not-a-64-char-hex-key";
    const res = await POST(signedRequest(JSON.stringify({ type: 1 })));
    expect(res.status).toBe(401);
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("401s when the signature headers are missing", async () => {
    const req = new NextRequest("https://app/api/webhooks/discord", {
      method: "POST",
      body: JSON.stringify({ type: 1 }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  // ═════════════════════════════════════════════════════════════════════════
  /**
   * ⛔ REPLAY. A valid signature is valid FOREVER — that is what a signature
   * is. Anyone who ever observes one signed `/paid` body (a proxy log, a
   * mis-shared HAR, a copied curl) can POST those exact bytes again and settle
   * the money again. Discord signs the TIMESTAMP together with the body for
   * precisely this reason, so freshness is checkable without any server state.
   */
  describe("⛔ replay: a signature is valid forever, a request must not be", () => {
    /** Discord's own recommendation; also what its libraries default to. */
    const WINDOW_SECONDS = 300;

    it("*** REJECTS a replayed interaction whose timestamp has gone stale ***", async () => {
      const stale = String(Math.floor(Date.now() / 1000) - (WINDOW_SECONDS + 60));
      const res = await POST(
        signedRequest(JSON.stringify({ type: 1 }), { timestamp: stale }),
      );
      expect(res.status).toBe(401);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("*** a replayed APPROVE decision never reaches the decision handler ***", async () => {
      const stale = String(Math.floor(Date.now() / 1000) - 86_400); // yesterday
      const body = JSON.stringify({
        type: 3,
        data: { custom_id: "approve:post-1" },
        member: { user: { id: "u-1", username: "alice" } },
        channel_id: "chan-A",
        guild_id: "guild-1",
      });
      const res = await POST(signedRequest(body, { timestamp: stale }));
      expect(res.status).toBe(401);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("rejects a timestamp from the FUTURE too (a clock is not a nonce)", async () => {
      const ahead = String(Math.floor(Date.now() / 1000) + (WINDOW_SECONDS + 60));
      const res = await POST(
        signedRequest(JSON.stringify({ type: 1 }), { timestamp: ahead }),
      );
      expect(res.status).toBe(401);
    });

    it("rejects a non-numeric timestamp instead of reading it as 0 or NaN", async () => {
      const res = await POST(
        signedRequest(JSON.stringify({ type: 1 }), { timestamp: "not-a-number" }),
      );
      expect(res.status).toBe(401);
    });

    it("ACCEPTS a fresh interaction (the window is not a blanket refusal)", async () => {
      const res = await POST(signedRequest(JSON.stringify({ type: 1 })));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ type: 1 });
    });

    it("ACCEPTS a slightly-late-but-inside-the-window interaction", async () => {
      const recent = String(Math.floor(Date.now() / 1000) - (WINDOW_SECONDS - 30));
      const res = await POST(
        signedRequest(JSON.stringify({ type: 1 }), { timestamp: recent }),
      );
      expect(res.status).toBe(200);
    });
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

  // ─── Reject button → reason modal ─────────────────────────────────────────

  describe("reject button (type 3) → reason modal (type 9)", () => {
    it("responds with the full MODAL payload and records NO decision", async () => {
      postFindUnique.mockResolvedValueOnce({ status: "PENDING_APPROVAL" });
      const body = JSON.stringify({
        type: 3,
        data: { custom_id: "reject:post-99" },
        member: { user: { id: "u-2", username: "bob" } },
        channel_id: "chan-A",
        guild_id: "guild-1",
      });
      const res = await POST(signedRequest(body));
      expect(res.status).toBe(200);

      const json = await res.json();
      // Response type 9 = MODAL (verified against current Discord docs).
      expect(json.type).toBe(9);
      expect(json.data.custom_id).toBe("reject_modal:post-99");
      expect(json.data.title).toBe("Reject post");
      // One Label-wrapped (type 18) optional paragraph text input (type 4,
      // style 2) with custom_id `reason`, max 1000 chars.
      expect(json.data.components).toHaveLength(1);
      const label = json.data.components[0];
      expect(label.type).toBe(18);
      expect(label.label).toBeTruthy();
      expect(label.label.length).toBeLessThanOrEqual(45);
      const input = label.component;
      expect(input).toMatchObject({
        type: 4,
        custom_id: "reason",
        style: 2,
        required: false,
        max_length: 1000,
      });

      // The decision happens on MODAL_SUBMIT, never on the button click.
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("already-decided post → ephemeral 'already' notice, NO modal, NO decision", async () => {
      postFindUnique.mockResolvedValueOnce({ status: "REJECTED" });
      const body = JSON.stringify({
        type: 3,
        data: { custom_id: "reject:post-99" },
        member: { user: { id: "u-2", username: "bob" } },
        channel_id: "chan-A",
      });
      const res = await POST(signedRequest(body));
      const json = await res.json();
      expect(json.type).toBe(4);
      expect(json.data.flags).toBe(64);
      expect(json.data.content).toMatch(/already REJECTED/);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("missing post → ephemeral notice, NO modal", async () => {
      postFindUnique.mockResolvedValueOnce(null);
      const body = JSON.stringify({
        type: 3,
        data: { custom_id: "reject:ghost" },
        member: { user: { id: "u-2", username: "bob" } },
      });
      const res = await POST(signedRequest(body));
      const json = await res.json();
      expect(json.type).toBe(4);
      expect(json.data.flags).toBe(64);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });
  });

  // ─── Modal submit (type 5) ────────────────────────────────────────────────

  describe("reject-reason modal submit (type 5)", () => {
    it("records the REJECTED decision WITH the reason + origin, responds UPDATE_MESSAGE quoting the reason", async () => {
      handleApprovalDecision.mockResolvedValueOnce({ success: true });
      const res = await POST(signedRequest(modalSubmitBody("post-99", "Too dark,\nplease re-shoot")));
      expect(res.status).toBe(200);

      expect(handleApprovalDecision).toHaveBeenCalledTimes(1);
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-99",
        "DISCORD",
        "REJECTED",
        "u-2",
        "bob",
        { channelId: "chan-A", guildId: "guild-1" },
        { reason: "Too dark,\nplease re-shoot" },
      );

      const json = await res.json();
      expect(json.type).toBe(7); // UPDATE_MESSAGE — buttons cleared in place
      expect(json.data.components).toEqual([]);
      const embed = json.data.embeds[0];
      expect(embed.title).toBe("Rejected");
      // The reason is block-quoted (every line `> `-prefixed) in the embed.
      expect(embed.description).toContain("> Too dark,");
      expect(embed.description).toContain("> please re-shoot");
      expect(embed.description).toContain("bob");
    });

    it("supports the legacy Action-Row component layout too", async () => {
      handleApprovalDecision.mockResolvedValueOnce({ success: true });
      await POST(
        signedRequest(modalSubmitBody("post-7", "old layout", { layout: "actionRow" })),
      );
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-7",
        "DISCORD",
        "REJECTED",
        "u-2",
        "bob",
        expect.anything(),
        { reason: "old layout" },
      );
    });

    it("empty reason → decision proceeds with reason null", async () => {
      handleApprovalDecision.mockResolvedValueOnce({ success: true });
      const res = await POST(signedRequest(modalSubmitBody("post-99", "   ")));
      expect(res.status).toBe(200);
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-99",
        "DISCORD",
        "REJECTED",
        "u-2",
        "bob",
        { channelId: "chan-A", guildId: "guild-1" },
        { reason: null },
      );
      const json = await res.json();
      expect(json.type).toBe(7);
      expect(json.data.embeds[0].description).not.toContain(">");
    });

    it("missing input entirely → reason null (no crash on a sparse payload)", async () => {
      handleApprovalDecision.mockResolvedValueOnce({ success: true });
      const body = JSON.stringify({
        type: 5,
        data: { custom_id: "reject_modal:post-99" },
        member: { user: { id: "u-2", username: "bob" } },
        channel_id: "chan-A",
      });
      const res = await POST(signedRequest(body));
      expect(res.status).toBe(200);
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-99",
        "DISCORD",
        "REJECTED",
        "u-2",
        "bob",
        { channelId: "chan-A", guildId: undefined },
        { reason: null },
      );
    });

    it("401s a tampered signature on type 5 exactly like type 3 (never decides)", async () => {
      const res = await POST(
        signedRequest(modalSubmitBody("post-99", "evil"), { badSig: true }),
      );
      expect(res.status).toBe(401);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("channel-binding enforced on the modal-submit path: wrong channel → ephemeral refusal, post untouched", async () => {
      // The dispatcher (real implementation, covered by its own suite) refuses
      // a wrong-channel origin; here we assert the route THREADS the modal's
      // channel and surfaces the refusal without an UPDATE_MESSAGE.
      handleApprovalDecision.mockResolvedValueOnce({
        success: false,
        error: "Approval channel mismatch — this decision is not authorized for this post.",
      });
      const res = await POST(
        signedRequest(modalSubmitBody("post-99", "nope", { channelId: "wrong-chan" })),
      );
      const json = await res.json();
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-99",
        "DISCORD",
        "REJECTED",
        "u-2",
        "bob",
        { channelId: "wrong-chan", guildId: "guild-1" },
        { reason: "nope" },
      );
      expect(json.type).toBe(4); // ephemeral, NOT an UPDATE_MESSAGE
      expect(json.data.flags).toBe(64);
      expect(json.data.content).toMatch(/mismatch/i);
    });

    it("modal submit for an already-decided post → graceful ephemeral notice", async () => {
      handleApprovalDecision.mockResolvedValueOnce({
        success: false,
        error: "Post is already REJECTED",
      });
      const res = await POST(signedRequest(modalSubmitBody("post-99", "late")));
      const json = await res.json();
      expect(json.type).toBe(4);
      expect(json.data.flags).toBe(64);
      expect(json.data.content).toContain("already");
      // Exactly one (refused) attempt — no double decision, no second email
      // (emails are enqueued by the dispatcher's atomic-claim WINNER only).
      expect(handleApprovalDecision).toHaveBeenCalledTimes(1);
    });

    it("unrecognized modal custom_id → ephemeral ack, no decision", async () => {
      const body = JSON.stringify({
        type: 5,
        data: { custom_id: "other_modal:post-1", components: [] },
      });
      const res = await POST(signedRequest(body));
      expect(res.status).toBe(200);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });
  });
});
