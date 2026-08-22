/**
 * lib/discord/link-status.ts — the nine redirect outcomes, as copy.
 *
 * The properties worth locking:
 *  - the nine statuses are EXACTLY the ones the callback can emit (a status
 *    added to the route with no copy here would render a blank notice),
 *  - no two of them read the same, which is the whole point of the module,
 *  - the outcomes retrying cannot fix carry NO retry button,
 *  - an unknown or hand-typed `?discord=` value parses to null and is never
 *    echoed back into the page,
 *  - no em dashes and no protocol jargon in anything a person reads.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import {
  DISCORD_LINK_STATUSES,
  DISCORD_LINK_START_PATH,
  allDiscordLinkNotices,
  describeDiscordLinkStatus,
  parseDiscordLinkStatus,
} from "../link-status";

describe("parseDiscordLinkStatus", () => {
  it("accepts every real status", () => {
    for (const s of DISCORD_LINK_STATUSES) {
      expect(parseDiscordLinkStatus(s)).toBe(s);
    }
  });

  it("rejects anything hand-typed, absent, or the wrong type", () => {
    for (const bad of ["lol", "", "LINKED", " linked", null, undefined, 5, {}]) {
      expect(parseDiscordLinkStatus(bad as string | null)).toBeNull();
    }
  });
});

describe("the nine notices", () => {
  it("covers exactly the statuses the OAuth callback can redirect with", () => {
    // Read the route rather than restating the list: if someone adds a tenth
    // settingsRedirect(...) status there, this fails instead of shipping a
    // status with no copy.
    const route = readFileSync(
      join(
        process.cwd(),
        "app/api/oauth/discord/link/callback/route.ts",
      ),
      "utf8",
    );
    const emitted = new Set(
      [...route.matchAll(/settingsRedirect\(\s*baseUrl\s*,\s*"([a-z_]+)"\s*\)/g)].map(
        (m) => m[1],
      ),
    );
    expect(emitted.size).toBe(9);
    expect([...emitted].sort()).toEqual([...DISCORD_LINK_STATUSES].sort());
  });

  it("gives every status its own distinct title and message", () => {
    const notices = allDiscordLinkNotices();
    expect(notices).toHaveLength(9);
    expect(new Set(notices.map((n) => n.title)).size).toBe(9);
    expect(new Set(notices.map((n) => n.message)).size).toBe(9);
  });

  it("offers no retry where retrying cannot help", () => {
    // Success needs no retry, and `not_configured` is OUR credentials being
    // absent: a retry button would blame the user and then fail identically.
    expect(describeDiscordLinkStatus("linked").retryLabel).toBeNull();
    expect(describeDiscordLinkStatus("not_configured").retryLabel).toBeNull();
    // Everything else is retryable, including already_linked, whose retry is
    // explicitly labelled as needing a DIFFERENT account.
    for (const s of DISCORD_LINK_STATUSES) {
      if (s === "linked" || s === "not_configured") continue;
      expect(describeDiscordLinkStatus(s).retryLabel).toBeTruthy();
    }
    expect(describeDiscordLinkStatus("already_linked").retryLabel).toMatch(
      /different account/i,
    );
  });

  it("tells the user their Discord account is taken, not that they already linked it", () => {
    // The callback emits this ONLY when the snowflake belongs to a DIFFERENT
    // Ripple user, so the copy must not read as "you did this already".
    const n = describeDiscordLinkStatus("already_linked");
    expect(n.tone).toBe("warning");
    expect(`${n.title} ${n.message}`.toLowerCase()).toContain("another ripple account");
    expect(n.message.toLowerCase()).toContain("disconnect");
  });

  it("separates a cancelled consent screen from a broken deployment", () => {
    expect(describeDiscordLinkStatus("denied").tone).toBe("info");
    expect(describeDiscordLinkStatus("denied").message).toMatch(/cancel/i);
    expect(describeDiscordLinkStatus("not_configured").tone).toBe("danger");
    expect(describeDiscordLinkStatus("not_configured").message).toMatch(
      /trying again will not help/i,
    );
  });

  it("uses no em dashes in anything a person reads", () => {
    for (const n of allDiscordLinkNotices()) {
      expect(n.title).not.toMatch(/[—–]/);
      expect(n.message).not.toMatch(/[—–]/);
      expect(n.retryLabel ?? "").not.toMatch(/[—–]/);
    }
  });

  it("uses no protocol jargon", () => {
    // Every one of these appeared in the first draft. A person who cancelled a
    // Discord screen does not know what an authorization code exchange is.
    const jargon =
      /\b(oauth|authorization code|authorisation code|handshake|snowflake|csrf|state token|redirect uri|http|4\d\d)\b/i;
    for (const n of allDiscordLinkNotices()) {
      expect(`${n.title} ${n.message}`).not.toMatch(jargon);
    }
  });

  it("points Connect at the route that mints the signed state, not at discord.com", () => {
    // The client must never build the authorize URL itself: the state is signed
    // server-side and bound to the session user.
    expect(DISCORD_LINK_START_PATH).toBe("/api/oauth/discord/link");
    expect(DISCORD_LINK_START_PATH).not.toMatch(/discord\.com/);
  });
});
