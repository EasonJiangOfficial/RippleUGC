/**
 * resolveDiscordBotToken — the live env token wins over the copy written onto
 * a CampaignMessaging row at install (2026-10-22: the copies went stale on a
 * rotation and every community Discord call got 401).
 */
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("@/lib/encrypt", () => ({
  decrypt: (s: string) => {
    if (!s.startsWith("enc(")) throw new Error("bad ciphertext");
    return s.slice(4, -1);
  },
}));

import { resolveDiscordBotToken, discordListError } from "@/lib/messaging/discord-bot-token";

afterEach(() => vi.unstubAllEnvs());

describe("resolveDiscordBotToken", () => {
  it("the env token wins over a stale stored copy", () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "live");
    expect(resolveDiscordBotToken("enc(stale)")).toBe("live");
  });

  it("trims the env token", () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "  live \n");
    expect(resolveDiscordBotToken("enc(stale)")).toBe("live");
  });

  it("falls back to the stored copy when env is unset or blank", () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", undefined);
    expect(resolveDiscordBotToken("enc(stored)")).toBe("stored");
    vi.stubEnv("DISCORD_BOT_TOKEN", "   ");
    expect(resolveDiscordBotToken("enc(stored)")).toBe("stored");
  });

  it("null when neither is usable", () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "");
    expect(resolveDiscordBotToken(null)).toBeNull();
    expect(resolveDiscordBotToken(undefined)).toBeNull();
    expect(resolveDiscordBotToken("not-ciphertext")).toBeNull();
  });
});

describe("discordListError", () => {
  it("maps 401 / 403 / anything else", () => {
    expect(discordListError({ status: 401 })).toBe("unauthorized");
    expect(discordListError({ status: 403 })).toBe("forbidden");
    expect(discordListError({ status: 500 })).toBe("unavailable");
    expect(discordListError(new Error("network"))).toBe("unavailable");
    expect(discordListError(null)).toBe("unavailable");
  });
});
