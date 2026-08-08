/**
 * lib/discord/link-state — the signed state for the per-user Discord link.
 *
 * The interesting case is DOMAIN SEPARATION. The repo now has two Discord
 * OAuth flows that both round-trip a `state` through discord.com and both land
 * on a route that trusts what it recovers. Without a purpose tag, a token
 * minted by the BRAND bot-install flow could be replayed into this callback,
 * which would hand a brandId to code that writes it as a userId.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createDiscordLinkState, verifyDiscordLinkState } from "../link-state";
import { createBrandOAuthState } from "@/lib/messaging/oauth-state";

let savedSecret: string | undefined;

beforeEach(() => {
  savedSecret = process.env.NEXTAUTH_SECRET;
  process.env.NEXTAUTH_SECRET = "test-secret-for-state-signing";
});
afterEach(() => {
  if (savedSecret === undefined) delete process.env.NEXTAUTH_SECRET;
  else process.env.NEXTAUTH_SECRET = savedSecret;
});

describe("round trip", () => {
  it("recovers the userId it was minted for", () => {
    expect(verifyDiscordLinkState(createDiscordLinkState("user-1"))).toBe("user-1");
  });

  it("mints a different token each time (nonce)", () => {
    expect(createDiscordLinkState("user-1")).not.toBe(createDiscordLinkState("user-1"));
  });
});

describe("forgery and replay", () => {
  it("rejects a tampered payload", () => {
    const token = createDiscordLinkState("user-1");
    const [body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ p: "discord-link", u: "user-2", t: Date.now() }))
      .toString("base64url");
    expect(verifyDiscordLinkState(`${forged}.${sig}`)).toBeNull();
    expect(body.length).toBeGreaterThan(0);
  });

  it("rejects a token signed with a DIFFERENT secret", () => {
    const token = createDiscordLinkState("user-1");
    process.env.NEXTAUTH_SECRET = "a-different-secret";
    expect(verifyDiscordLinkState(token)).toBeNull();
  });

  it("REJECTS a brand bot-install state replayed into the link callback", () => {
    // Same secret, same HMAC scheme, same shape — only the purpose tag differs.
    // Without it this would return "brand-7" and bind a Discord account to a
    // user id that is really a brand id.
    const brandState = createBrandOAuthState("brand-7");
    expect(verifyDiscordLinkState(brandState)).toBeNull();
  });

  it("rejects malformed / empty / dotless input without throwing", () => {
    for (const bad of ["", "no-dot", ".", "a.b.c", null, undefined]) {
      expect(verifyDiscordLinkState(bad as string)).toBeNull();
    }
  });

  it("rejects a token whose signature length differs (no timingSafeEqual throw)", () => {
    const token = createDiscordLinkState("user-1");
    expect(verifyDiscordLinkState(`${token.split(".")[0]}.short`)).toBeNull();
  });

  it("rejects an EXPIRED token (10 minute window)", () => {
    const stale = Buffer.from(
      JSON.stringify({ p: "discord-link", u: "user-1", n: "aa", t: Date.now() - 11 * 60_000 }),
    ).toString("base64url");
    // Sign it properly so only the age can be what rejects it.
    const { createHmac } = require("crypto") as typeof import("crypto");
    const sig = createHmac("sha256", process.env.NEXTAUTH_SECRET as string)
      .update(stale)
      .digest("base64url");
    expect(verifyDiscordLinkState(`${stale}.${sig}`)).toBeNull();
  });

  it("accepts a properly-signed token that is still inside the window", () => {
    const fresh = Buffer.from(
      JSON.stringify({ p: "discord-link", u: "user-1", n: "aa", t: Date.now() - 60_000 }),
    ).toString("base64url");
    const { createHmac } = require("crypto") as typeof import("crypto");
    const sig = createHmac("sha256", process.env.NEXTAUTH_SECRET as string)
      .update(fresh)
      .digest("base64url");
    expect(verifyDiscordLinkState(`${fresh}.${sig}`)).toBe("user-1");
  });
});

describe("missing secret", () => {
  it("throws on MINT (the flow must not start unsigned)", () => {
    delete process.env.NEXTAUTH_SECRET;
    expect(() => createDiscordLinkState("user-1")).toThrow(/NEXTAUTH_SECRET/);
  });

  it("returns null on VERIFY rather than throwing into a request", () => {
    const token = createDiscordLinkState("user-1");
    delete process.env.NEXTAUTH_SECRET;
    expect(verifyDiscordLinkState(token)).toBeNull();
  });
});
