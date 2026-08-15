/**
 * POST /api/webhooks/discord — the SLASH-COMMAND branches (types 2 and 4).
 *
 * Same posture as the existing button/modal route test: a REAL Ed25519 keypair
 * is minted so a tampered signature genuinely 401s. That matters more here than
 * anywhere else in this lane — a slash command WRITES private org data, so
 * "would an unsigned APPLICATION_COMMAND be executed?" is the question worth
 * answering with real crypto rather than a mock.
 *
 * The command handlers themselves are mocked; their behaviour is tested in
 * lib/discord/commands/__tests__/handle.test.ts. What is tested HERE is the
 * routing contract: the right handler for the right type, the signature gate in
 * front of both, and no regression to the PING / button / modal branches that
 * were already live.
 *
 * NOTHING in this file calls Discord: `fetch` is not used, and the route never
 * performs HTTP.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generateKeyPairSync, sign } from "crypto";
import { NextRequest } from "next/server";

const handleApprovalDecision = vi.fn();
vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: (...args: unknown[]) => handleApprovalDecision(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { scheduledPost: { findUnique: vi.fn() } },
}));

const handleDiscordCommand = vi.fn();
const handleDiscordAutocomplete = vi.fn();
vi.mock("@/lib/discord/commands/handle", () => ({
  handleDiscordCommand: (...a: unknown[]) => handleDiscordCommand(...a),
  handleDiscordAutocomplete: (...a: unknown[]) => handleDiscordAutocomplete(...a),
}));

import { POST } from "../route";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const spki = publicKey.export({ type: "spki", format: "der" });
const PUBLIC_KEY_HEX = Buffer.from(spki.subarray(spki.length - 32)).toString("hex");

/**
 * ⚠️ The timestamp defaults to NOW: it is inside the signed payload and the
 * route rejects a stale one (replay defence, see ../route.ts). A frozen
 * constant here would make every request in this file look like a replay.
 */
function signedRequest(body: string, opts?: { badSig?: boolean }): NextRequest {
  const timestamp = String(Math.floor(Date.now() / 1000));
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

const COMMAND_BODY = JSON.stringify({
  type: 2,
  data: {
    name: "note",
    options: [
      { name: "creator", type: 3, value: "org-1:cre-1" },
      { name: "text", type: 3, value: "hello" },
    ],
  },
  member: { user: { id: "123456789012345678" } },
  channel_id: "chan-A",
  guild_id: "guild-1",
});

const AUTOCOMPLETE_BODY = JSON.stringify({
  type: 4,
  data: {
    name: "remind",
    options: [{ name: "creator", type: 3, value: "sa", focused: true }],
  },
  member: { user: { id: "123456789012345678" } },
});

describe("POST /api/webhooks/discord — slash commands", () => {
  beforeEach(() => {
    process.env.DISCORD_PUBLIC_KEY = PUBLIC_KEY_HEX;
    handleApprovalDecision.mockReset();
    handleDiscordCommand
      .mockReset()
      .mockResolvedValue({ type: 4, data: { flags: 64, content: "ok" } });
    handleDiscordAutocomplete
      .mockReset()
      .mockResolvedValue({ type: 8, data: { choices: [] } });
  });
  afterEach(() => {
    delete process.env.DISCORD_PUBLIC_KEY;
  });

  it("routes APPLICATION_COMMAND (type 2) to the command dispatcher", async () => {
    const res = await POST(signedRequest(COMMAND_BODY));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 4, data: { flags: 64, content: "ok" } });
    expect(handleDiscordCommand).toHaveBeenCalledTimes(1);
    // The WHOLE parsed interaction is handed over — options included.
    const passed = handleDiscordCommand.mock.calls[0][0];
    expect(passed.data.name).toBe("note");
    expect(passed.data.options).toHaveLength(2);
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("routes AUTOCOMPLETE (type 4) to the autocomplete handler", async () => {
    const res = await POST(signedRequest(AUTOCOMPLETE_BODY));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 8, data: { choices: [] } });
    expect(handleDiscordAutocomplete).toHaveBeenCalledTimes(1);
    expect(handleDiscordCommand).not.toHaveBeenCalled();
  });

  it("401s a TAMPERED slash command and never reaches the dispatcher", async () => {
    // The signature gate must sit in FRONT of the write path, not beside it.
    const res = await POST(signedRequest(COMMAND_BODY, { badSig: true }));
    expect(res.status).toBe(401);
    expect(handleDiscordCommand).not.toHaveBeenCalled();
  });

  it("401s a tampered autocomplete too (roster names are private)", async () => {
    const res = await POST(signedRequest(AUTOCOMPLETE_BODY, { badSig: true }));
    expect(res.status).toBe(401);
    expect(handleDiscordAutocomplete).not.toHaveBeenCalled();
  });

  it("401s a slash command with NO signature headers at all", async () => {
    const req = new NextRequest("https://app/api/webhooks/discord", {
      method: "POST",
      body: COMMAND_BODY,
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(handleDiscordCommand).not.toHaveBeenCalled();
  });

  it("401s when DISCORD_PUBLIC_KEY is unset (no unverified command runs)", async () => {
    delete process.env.DISCORD_PUBLIC_KEY;
    const res = await POST(signedRequest(COMMAND_BODY));
    expect(res.status).toBe(401);
    expect(handleDiscordCommand).not.toHaveBeenCalled();
  });

  it("a signed but non-JSON body is a 400, not a dispatch", async () => {
    const res = await POST(signedRequest("not json"));
    expect(res.status).toBe(400);
    expect(handleDiscordCommand).not.toHaveBeenCalled();
  });

  it("still answers PING with PONG (the existing branches are untouched)", async () => {
    const res = await POST(signedRequest(JSON.stringify({ type: 1 })));
    expect(await res.json()).toEqual({ type: 1 });
    expect(handleDiscordCommand).not.toHaveBeenCalled();
    expect(handleDiscordAutocomplete).not.toHaveBeenCalled();
  });

  it("still routes a button (type 3) to handleApprovalDecision, not the dispatcher", async () => {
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
    expect(handleDiscordCommand).not.toHaveBeenCalled();
  });

  it("an unrecognised interaction type is still a bare PONG ack", async () => {
    const res = await POST(signedRequest(JSON.stringify({ type: 99 })));
    expect(await res.json()).toEqual({ type: 1 });
    expect(handleDiscordCommand).not.toHaveBeenCalled();
    expect(handleDiscordAutocomplete).not.toHaveBeenCalled();
  });

  it("never calls Discord — the route performs no HTTP of its own", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await POST(signedRequest(COMMAND_BODY));
    await POST(signedRequest(AUTOCOMPLETE_BODY));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
