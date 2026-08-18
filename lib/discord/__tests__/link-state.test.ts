/**
 * lib/discord/link-state — signed, purpose-tagged per-user Discord link state.
 *
 * The security-relevant assertions, not a happy-path smoke test:
 *   · a tampered body or signature verifies as null;
 *   · a BRAND bot-install state (lib/messaging/oauth-state, same secret) does
 *     NOT verify here — the purpose tag is what makes cross-flow replay
 *     impossible, so it is tested against the REAL other minter;
 *   · expiry is enforced.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createDiscordLinkState, verifyDiscordLinkState, isSnowflake } from "../link-state";
import { createBrandOAuthState } from "@/lib/messaging/oauth-state";

describe("lib/discord/link-state", () => {
  beforeEach(() => {
    process.env.NEXTAUTH_SECRET = "test-secret-for-link-state";
  });
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.NEXTAUTH_SECRET;
  });

  it("round-trips the userId", () => {
    const state = createDiscordLinkState("user-abc");
    expect(verifyDiscordLinkState(state)).toBe("user-abc");
  });

  it("returns null for a tampered signature", () => {
    const state = createDiscordLinkState("user-abc");
    const dot = state.lastIndexOf(".");
    const tampered = `${state.slice(0, dot)}.${state.slice(dot + 1).replace(/^./, (c) => (c === "a" ? "b" : "a"))}`;
    expect(verifyDiscordLinkState(tampered)).toBeNull();
  });

  it("returns null for a tampered body (a different userId re-encoded)", () => {
    const state = createDiscordLinkState("user-abc");
    const sig = state.slice(state.lastIndexOf(".") + 1);
    const forgedBody = Buffer.from(
      JSON.stringify({ p: "discord-link", u: "user-victim", n: "00", t: Date.now() }),
      "utf8",
    ).toString("base64url");
    expect(verifyDiscordLinkState(`${forgedBody}.${sig}`)).toBeNull();
  });

  it("REFUSES a brand bot-install state signed with the same secret (purpose tag)", () => {
    // Cross-flow replay is the whole reason the purpose tag exists. Minted by
    // the REAL other minter, not a hand-rolled imitation of it.
    const brandState = createBrandOAuthState("brand-1");
    expect(verifyDiscordLinkState(brandState)).toBeNull();
  });

  it("expires after 10 minutes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-09T00:00:00Z"));
    const state = createDiscordLinkState("user-abc");
    vi.setSystemTime(new Date("2026-08-09T00:09:00Z"));
    expect(verifyDiscordLinkState(state)).toBe("user-abc");
    vi.setSystemTime(new Date("2026-08-09T00:11:00Z"));
    expect(verifyDiscordLinkState(state)).toBeNull();
  });

  it("returns null on junk input instead of throwing", () => {
    for (const junk of [null, undefined, "", "no-dot", ".", "a.b", "\u0000"]) {
      expect(verifyDiscordLinkState(junk as string | null)).toBeNull();
    }
  });

  it("returns null (never throws) when NEXTAUTH_SECRET is unset", () => {
    const state = createDiscordLinkState("user-abc");
    delete process.env.NEXTAUTH_SECRET;
    expect(() => verifyDiscordLinkState(state)).not.toThrow();
    expect(verifyDiscordLinkState(state)).toBeNull();
  });

  it("isSnowflake accepts 17-20 digits and rejects everything else", () => {
    expect(isSnowflake("123456789012345678")).toBe(true);
    expect(isSnowflake("12345678901234567")).toBe(true);
    expect(isSnowflake("12345678901234567890")).toBe(true);
    expect(isSnowflake("1234567890123456")).toBe(false); // 16
    expect(isSnowflake("123456789012345678901")).toBe(false); // 21
    expect(isSnowflake("12345678901234567a")).toBe(false);
    expect(isSnowflake(123456789012345678)).toBe(false);
    expect(isSnowflake(null)).toBe(false);
  });
});
