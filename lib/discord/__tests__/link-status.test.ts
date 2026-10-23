/**
 * lib/discord/link-status.ts — the redirect outcomes, as copy.
 *
 * The properties worth locking:
 *  - the statuses are EXACTLY the ones the callback can emit (a status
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

describe("the redirect notices", () => {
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
    // 9 original outcomes + the two the automatic guild join added + not_entitled.
    expect(emitted.size).toBe(12);
    expect([...emitted].sort()).toEqual([...DISCORD_LINK_STATUSES].sort());
  });

  it("gives every status its own distinct title and message", () => {
    const notices = allDiscordLinkNotices();
    expect(notices).toHaveLength(12);
    expect(new Set(notices.map((n) => n.title)).size).toBe(12);
    expect(new Set(notices.map((n) => n.message)).size).toBe(12);
  });

  it("offers no retry where retrying cannot help", () => {
    // Success needs no retry, and `not_configured` is OUR credentials being
    // absent: a retry button would blame the user and then fail identically.
    // `linked_join_blocked` is the same class — our bot is missing a Discord
    // permission, so a retry would fail identically and read as their fault.
    const UNFIXABLE_BY_RETRY = ["linked", "not_configured", "linked_join_blocked", "not_entitled"];
    for (const s of UNFIXABLE_BY_RETRY) {
      expect(
        describeDiscordLinkStatus(s as (typeof DISCORD_LINK_STATUSES)[number]).retryLabel,
        s,
      ).toBeNull();
    }
    // Everything else is retryable, including already_linked, whose retry is
    // explicitly labelled as needing a DIFFERENT account.
    for (const s of DISCORD_LINK_STATUSES) {
      if (UNFIXABLE_BY_RETRY.includes(s)) continue;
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

  it("keeps the LINK and the SERVER JOIN as two separate statements", () => {
    // The join is best effort and the link is not, so a failed join must never
    // read as a failed connection. Both join outcomes have to say, out loud,
    // that the connection itself is saved.
    for (const s of ["linked_join_failed", "linked_join_blocked"] as const) {
      const n = describeDiscordLinkStatus(s);
      expect(n.message.toLowerCase(), s).toContain("connected");
      expect(n.message.toLowerCase(), s).toContain("saved");
      // And each one has to point at the manual invite, which still works.
      expect(n.message.toLowerCase(), s).toContain("invite");
    }
    // Whose fault it is, said plainly and differently.
    expect(describeDiscordLinkStatus("linked_join_blocked").message).toMatch(
      /on us, not you/i,
    );
    expect(describeDiscordLinkStatus("linked_join_blocked").message).toMatch(
      /trying again will not help/i,
    );
    expect(describeDiscordLinkStatus("linked_join_failed").retryLabel).toBe("Try again");
  });

  it("tells a free-tier member the link is saved and the fix is upgrading", () => {
    const n = describeDiscordLinkStatus("not_entitled");
    expect(n.title).toBe("Discord is for members");
    expect(n.message.toLowerCase()).toContain("linked");
    expect(n.message.toLowerCase()).toContain("upgrade");
    expect(n.retryLabel).toBeNull();
  });

  it("does not let the success notice ASSERT a guild membership", () => {
    // The only thing that knows is the live membership check. A success message
    // that claimed the membership would be a second source of truth, and the
    // first one to be wrong.
    const n = describeDiscordLinkStatus("linked");
    expect(n.message).not.toMatch(/you (are|have been) (now )?(in|added to) the ripple server/i);
  });
});
