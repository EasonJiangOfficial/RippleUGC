/**
 * lib/discord/env — fail-closed Discord env the product already expects.
 *
 * Edges this leftover owns: missing env, a bad webhook public key, and
 * local vs prod-like. It does not invent a new Discord product.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DISCORD_REQUIRED_ENV_VARS,
  getDiscordWebhookPublicKey,
  isProdLikeDiscordRuntime,
  missingRequiredDiscordEnvVars,
} from "../env";

const NAMES = [
  ...DISCORD_REQUIRED_ENV_VARS,
  "VERCEL_ENV",
  "NODE_ENV",
] as const;

const VALID_KEY = "a".repeat(64);
const GUILD = "1521288715736055808";

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const name of NAMES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("isProdLikeDiscordRuntime", () => {
  it("is prod-like on Vercel production", () => {
    process.env.VERCEL_ENV = "production";
    process.env.NODE_ENV = "development";
    expect(isProdLikeDiscordRuntime()).toBe(true);
  });

  it("is prod-like on Vercel preview", () => {
    process.env.VERCEL_ENV = "preview";
    process.env.NODE_ENV = "production";
    expect(isProdLikeDiscordRuntime()).toBe(true);
  });

  it("is local on Vercel development even when NODE_ENV is production", () => {
    process.env.VERCEL_ENV = "development";
    process.env.NODE_ENV = "production";
    expect(isProdLikeDiscordRuntime()).toBe(false);
  });

  it("is prod-like on a Railway worker (NODE_ENV=production, no VERCEL_ENV)", () => {
    process.env.NODE_ENV = "production";
    expect(isProdLikeDiscordRuntime()).toBe(true);
  });

  it("is local in test / unset NODE_ENV", () => {
    process.env.NODE_ENV = "test";
    expect(isProdLikeDiscordRuntime()).toBe(false);
    delete process.env.NODE_ENV;
    expect(isProdLikeDiscordRuntime()).toBe(false);
  });
});

describe("getDiscordWebhookPublicKey", () => {
  it("missing / blank / whitespace ⇒ missing (fail closed)", () => {
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "missing" });
    process.env.DISCORD_PUBLIC_KEY = "   ";
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "missing" });
  });

  it("wrong length or non-hex ⇒ malformed (bad webhook, fail closed)", () => {
    process.env.DISCORD_PUBLIC_KEY = "abcd";
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
    process.env.DISCORD_PUBLIC_KEY = "g".repeat(64);
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
    process.env.DISCORD_PUBLIC_KEY = "a".repeat(63);
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
  });

  it("accepts a 64-char hex key and trims it", () => {
    process.env.DISCORD_PUBLIC_KEY = `  ${VALID_KEY}  `;
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: true, key: VALID_KEY });
  });
});

describe("missingRequiredDiscordEnvVars", () => {
  it("names every required var when nothing is set", () => {
    expect(missingRequiredDiscordEnvVars()).toEqual([
      "DISCORD_BOT_TOKEN",
      "DISCORD_PUBLIC_KEY",
      "DISCORD_COMMUNITY_GUILD_ID",
    ]);
  });

  it("counts a malformed webhook key as missing DISCORD_PUBLIC_KEY", () => {
    process.env.DISCORD_BOT_TOKEN = "tok";
    process.env.DISCORD_PUBLIC_KEY = "not-a-key";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    expect(missingRequiredDiscordEnvVars()).toEqual(["DISCORD_PUBLIC_KEY"]);
  });

  it("counts a non-snowflake guild id as missing", () => {
    process.env.DISCORD_BOT_TOKEN = "tok";
    process.env.DISCORD_PUBLIC_KEY = VALID_KEY;
    process.env.DISCORD_COMMUNITY_GUILD_ID = "RippleUGC";
    expect(missingRequiredDiscordEnvVars()).toEqual(["DISCORD_COMMUNITY_GUILD_ID"]);
  });

  it("is empty when every required var is usable", () => {
    process.env.DISCORD_BOT_TOKEN = "tok";
    process.env.DISCORD_PUBLIC_KEY = VALID_KEY;
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    expect(missingRequiredDiscordEnvVars()).toEqual([]);
  });
});
