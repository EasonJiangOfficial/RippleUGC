/**
 * Discord env fail-closed — leftover edges.
 *
 * Missing required env and a bad webhook public key never verify. In a
 * prod-like runtime the health row is fail, not "cannot tell". Local/test
 * may omit Discord; the webhook still 401s if anything is posted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign } from "crypto";
import { NextRequest } from "next/server";

vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findUnique: vi.fn() },
    // Only the shutdown-mode case below gets past signature verification.
    siteSettings: { findUnique: vi.fn(async () => ({ maintenanceMode: true })) },
  },
}));

import { POST } from "@/app/api/webhooks/discord/route";
import {
  DISCORD_REQUIRED_ENV_VARS,
  getDiscordWebhookPublicKey,
  missingRequiredDiscordEnvVars,
} from "@/lib/discord/env";
import { runDiscordHealthChecks } from "@/lib/discord/health";

const NAMES = [
  ...DISCORD_REQUIRED_ENV_VARS,
  "VERCEL_ENV",
  "NODE_ENV",
  "DISCORD_COMMUNITY_INVITE_URL",
] as const;

const VALID_KEY = "a".repeat(64);

/** NODE_ENV is typed read-only on ProcessEnv; tests still have to flip it. */
const env = process.env as Record<string, string | undefined>;

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
/** Raw 32-byte Ed25519 key as hex (the DER SPKI ends with it). */
const PUBLIC_KEY_HEX = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const name of NAMES) {
    saved[name] = env[name];
    delete env[name];
  }
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => "",
    }),
  );
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  vi.unstubAllGlobals();
});

function webhookRow(checks: readonly { id: string }[]) {
  const row = checks.find((c) => c.id === "webhook-public-key");
  if (!row) throw new Error("missing webhook-public-key health row");
  return row as { id: string; state: string; detail: string };
}

describe("missing Discord env", () => {
  it("names every required var when nothing is set", () => {
    expect(missingRequiredDiscordEnvVars()).toEqual([
      "DISCORD_BOT_TOKEN",
      "DISCORD_PUBLIC_KEY",
      "DISCORD_COMMUNITY_GUILD_ID",
    ]);
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "missing" });
  });

  it("blank and whitespace public keys are missing, not malformed", () => {
    env.DISCORD_PUBLIC_KEY = "   ";
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "missing" });
  });

  it("prod-like missing webhook key is a health fail (fail closed)", async () => {
    env.VERCEL_ENV = "production";
    const report = await runDiscordHealthChecks();
    const row = webhookRow(report.checks);
    expect(row.state).toBe("fail");
    expect(row.detail).toMatch(/fails closed/i);
  });

  it("local missing webhook key is unknown — laptop without Discord is expected", async () => {
    env.NODE_ENV = "test";
    const report = await runDiscordHealthChecks();
    const row = webhookRow(report.checks);
    expect(row.state).toBe("unknown");
  });

  it("the interactions route 401s when the public key is unset", async () => {
    delete env.DISCORD_PUBLIC_KEY;
    const req = new NextRequest("https://app/api/webhooks/discord", {
      method: "POST",
      headers: {
        "x-signature-ed25519": "ab".repeat(32),
        "x-signature-timestamp": String(Math.floor(Date.now() / 1000)),
      },
      body: JSON.stringify({ type: 1 }),
    });
    const denied = await POST(req);
    expect(denied.status).toBe(401);
  });
});

describe("bad webhook", () => {
  it("wrong length or non-hex is malformed (never passed to WebCrypto)", () => {
    env.DISCORD_PUBLIC_KEY = "abcd";
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
    env.DISCORD_PUBLIC_KEY = "g".repeat(64);
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
    env.DISCORD_PUBLIC_KEY = "a".repeat(63);
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
    expect(missingRequiredDiscordEnvVars()).toContain("DISCORD_PUBLIC_KEY");
  });

  it("a malformed key is a health fail in every runtime, including local", async () => {
    env.NODE_ENV = "test";
    env.DISCORD_PUBLIC_KEY = "not-a-64-char-hex-key";
    const report = await runDiscordHealthChecks();
    const row = webhookRow(report.checks);
    expect(row.state).toBe("fail");
    expect(row.detail).toMatch(/fails closed/i);
  });

  it("the interactions route 401s on a malformed key and never answers PING", async () => {
    env.DISCORD_PUBLIC_KEY = "not-a-64-char-hex-key";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({ type: 1 });
    const msg = Buffer.concat([Buffer.from(timestamp), Buffer.from(body)]);
    const sigHex = sign(null, msg, privateKey).toString("hex");
    const res = await POST(
      new NextRequest("https://app/api/webhooks/discord", {
        method: "POST",
        headers: {
          "x-signature-ed25519": sigHex,
          "x-signature-timestamp": timestamp,
        },
        body,
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("a usable 64-char hex key is the only ok lookup", () => {
    env.DISCORD_PUBLIC_KEY = `  ${VALID_KEY}  `;
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: true, key: VALID_KEY });
  });
});

describe("shutdown mode", () => {
  function signed(body: object): NextRequest {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const raw = JSON.stringify(body);
    const sig = sign(null, Buffer.concat([Buffer.from(timestamp), Buffer.from(raw)]), privateKey).toString("hex");
    return new NextRequest("https://app/api/webhooks/discord", {
      method: "POST",
      headers: { "x-signature-ed25519": sig, "x-signature-timestamp": timestamp },
      body: raw,
    });
  }

  it("answers every command with the shutdown message, and still PONGs", async () => {
    env.DISCORD_PUBLIC_KEY = PUBLIC_KEY_HEX;
    const pong = await POST(signed({ type: 1 }));
    expect(await pong.json()).toEqual({ type: 1 });
    const res = await POST(signed({ type: 2, id: "i1", data: { name: "goal" }, member: { user: { id: "d1" } } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { content: "Ripple has shut down." } });
  });
});
