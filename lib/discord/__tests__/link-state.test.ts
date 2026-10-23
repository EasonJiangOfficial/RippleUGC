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

/**
 * ─── MERGE ADDENDUM (production -> V2 epic, 2026-08-10) ────────────────────
 * main's copy of this suite ended with:
 *
 *     it("isSnowflake accepts 17-20 digits and rejects everything else", ...)
 *
 * asserting a SECOND `isSnowflake` that main had defined inside link-state.ts.
 * That guard is not deleted here, it is RE-POINTED, because the merge
 * invalidated its subject rather than its intent:
 *
 *   · the epic already owns a canonical `isSnowflake` in
 *     lib/discord/community-config.ts (a file main does not have), and it
 *     deliberately accepts 15-21 digits so a valid-but-unusual id is never the
 *     reason a link is refused. main's 17-20 range CONTRADICTS that, so
 *     keeping main's assertion verbatim would re-litigate a V2 decision via a
 *     test. Its behavioural coverage lives in community-config.test.ts.
 *   · what is worth guarding after the merge is that the FORK does not return:
 *     two predicates with different ranges over the same value, which is what
 *     the merged callback route would otherwise have imported both of.
 */
describe("snowflake validation has exactly one owner (merge guard)", () => {
  it("link-state.ts does not export a second isSnowflake", async () => {
    const mod = await import("../link-state");
    expect(Object.keys(mod).sort()).toEqual([
      "createDiscordLinkState",
      "verifyDiscordLinkState",
      // Added 2026-08-27 for the signed `returnTo` (owner: *"joining the
      // discord should be in their settings too"* — an editor who connects
      // from /editor/settings must come back there). Still not a snowflake
      // predicate, which is what this guard is about.
      "verifyDiscordLinkStatePayload",
    ]);
  });

  it("the canonical predicate is community-config's, and it is more permissive than main's was", async () => {
    const { isSnowflake } = await import("../community-config");
    // main's range (17-20) — still accepted by the canonical one.
    expect(isSnowflake("12345678901234567")).toBe(true);
    expect(isSnowflake("12345678901234567890")).toBe(true);
    // the widening main's guard would have rejected (16 and 21 digits).
    expect(isSnowflake("1234567890123456")).toBe(true);
    expect(isSnowflake("123456789012345678901")).toBe(true);
    // …and the rejections main asserted are still rejections.
    expect(isSnowflake("12345678901234567a")).toBe(false);
    expect(isSnowflake(123456789012345678)).toBe(false);
    expect(isSnowflake(null)).toBe(false);
  });
});
