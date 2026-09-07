/**
 * lib/discord/env — fail-closed Discord env the product already expects.
 *
 * Edges this leftover owns: missing env, a bad webhook public key, and
 * local vs prod-like. It does not invent a new Discord product.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDiscordWebhookPublicKey,
  isProdLikeDiscordRuntime,
  missingRequiredDiscordEnvVars,
} from "../env";

const VALID_KEY = "a".repeat(64);
const GUILD = "1521288715736055808";

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("DISCORD_BOT_TOKEN", "");
  vi.stubEnv("DISCORD_PUBLIC_KEY", "");
  vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", "");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("NODE_ENV", "test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isProdLikeDiscordRuntime", () => {
  it("is prod-like on Vercel production", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NODE_ENV", "development");
    expect(isProdLikeDiscordRuntime()).toBe(true);
  });

  it("is prod-like on Vercel preview", () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NODE_ENV", "production");
    expect(isProdLikeDiscordRuntime()).toBe(true);
  });

  it("is local on Vercel development even when NODE_ENV is production", () => {
    vi.stubEnv("VERCEL_ENV", "development");
    vi.stubEnv("NODE_ENV", "production");
    expect(isProdLikeDiscordRuntime()).toBe(false);
  });

  it("is prod-like on a Railway worker (NODE_ENV=production, no VERCEL_ENV)", () => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(isProdLikeDiscordRuntime()).toBe(true);
  });

  it("is local in test / unset NODE_ENV", () => {
    vi.stubEnv("NODE_ENV", "test");
    expect(isProdLikeDiscordRuntime()).toBe(false);
    vi.stubEnv("NODE_ENV", "");
    expect(isProdLikeDiscordRuntime()).toBe(false);
  });
});

describe("getDiscordWebhookPublicKey", () => {
  it("missing / blank / whitespace ⇒ missing (fail closed)", () => {
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "missing" });
    vi.stubEnv("DISCORD_PUBLIC_KEY", "   ");
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "missing" });
  });

  it("wrong length or non-hex ⇒ malformed (bad webhook, fail closed)", () => {
    vi.stubEnv("DISCORD_PUBLIC_KEY", "abcd");
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
    vi.stubEnv("DISCORD_PUBLIC_KEY", "g".repeat(64));
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
    vi.stubEnv("DISCORD_PUBLIC_KEY", "a".repeat(63));
    expect(getDiscordWebhookPublicKey()).toEqual({ ok: false, reason: "malformed" });
  });

  it("accepts a 64-char hex key and trims it", () => {
    vi.stubEnv("DISCORD_PUBLIC_KEY", `  ${VALID_KEY}  `);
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
    vi.stubEnv("DISCORD_BOT_TOKEN", "tok");
    vi.stubEnv("DISCORD_PUBLIC_KEY", "not-a-key");
    vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", GUILD);
    expect(missingRequiredDiscordEnvVars()).toEqual(["DISCORD_PUBLIC_KEY"]);
  });

  it("counts a non-snowflake guild id as missing", () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "tok");
    vi.stubEnv("DISCORD_PUBLIC_KEY", VALID_KEY);
    vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", "RippleUGC");
    expect(missingRequiredDiscordEnvVars()).toEqual(["DISCORD_COMMUNITY_GUILD_ID"]);
  });

  it("is empty when every required var is usable", () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "tok");
    vi.stubEnv("DISCORD_PUBLIC_KEY", VALID_KEY);
    vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", GUILD);
    expect(missingRequiredDiscordEnvVars()).toEqual([]);
  });
});
