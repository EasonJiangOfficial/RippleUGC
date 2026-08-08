/**
 * lib/discord/link-status — the nine `?discord=` outcomes must READ DIFFERENTLY.
 *
 * Before this module `/settings` ignored the parameter entirely, so a creator
 * who cancelled Discord's consent screen and a creator who hit an
 * unconfigured deployment saw the SAME thing: nothing. The property these
 * tests pin is that the nine are distinguishable — not merely present — and
 * that the two failure FAMILIES are structurally different, not just worded
 * differently:
 *
 *   - a fault of OURS (`not_configured`) offers no retry, because retrying
 *     cannot help and a button that re-fails identically is a lie; and
 *   - `denied` (the creator pressed Cancel) is not treated as an error at all.
 */
import { describe, it, expect } from "vitest";
import {
  DISCORD_LINK_STATUSES,
  DISCORD_LINK_START_PATH,
  allDiscordLinkNotices,
  describeDiscordLinkStatus,
  parseDiscordLinkStatus,
} from "../link-status";
import { DISCORD_LINK_PATH } from "../auto-edit-gate";

describe("the status set matches the callback route", () => {
  it("covers exactly the nine values the callback can redirect with", () => {
    // Derived from the route source, NOT from a copy of this list — if the
    // callback grows a tenth status this fails instead of silently ignoring it.
    const src = require("fs").readFileSync(
      require("path").join(process.cwd(), "app/api/oauth/discord/link/callback/route.ts"),
      "utf8",
    );
    // Blank comments first: the docblock quotes `discord=already_linked`, and
    // prose has outranked real code in this repo before.
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l: string) => l.replace(/(^|[^:])\/\/.*$/, "$1"))
      .join("\n");
    const emitted = new Set<string>();
    for (const m of code.matchAll(/settingsRedirect\(\s*baseUrl\s*,\s*"([a-z_]+)"\s*\)/g)) {
      emitted.add(m[1]);
    }
    expect(emitted.size).toBeGreaterThan(0);
    expect([...emitted].sort()).toEqual([...DISCORD_LINK_STATUSES].sort());
  });

  it("shares ONE link path with the server gate module", () => {
    // The client-safe copy and the server copy must be the same string, or a
    // Connect button quietly points at a 404.
    expect(DISCORD_LINK_START_PATH).toBe(DISCORD_LINK_PATH);
    expect(DISCORD_LINK_START_PATH).toBe("/api/oauth/discord/link");
  });
});

describe("parseDiscordLinkStatus", () => {
  it("accepts every real status", () => {
    for (const s of DISCORD_LINK_STATUSES) {
      expect(parseDiscordLinkStatus(s)).toBe(s);
    }
  });

  it("rejects anything hand-typed, absent, or the wrong type", () => {
    for (const junk of ["", "LINKED", "linked ", "lol", "denied;", "__proto__"]) {
      expect(parseDiscordLinkStatus(junk)).toBeNull();
    }
    expect(parseDiscordLinkStatus(null)).toBeNull();
    expect(parseDiscordLinkStatus(undefined)).toBeNull();
    expect(parseDiscordLinkStatus(123 as unknown as string)).toBeNull();
  });
});

describe("the nine notices are actually distinguishable", () => {
  const notices = allDiscordLinkNotices();

  it("gives every status its own copy", () => {
    expect(notices).toHaveLength(DISCORD_LINK_STATUSES.length);
    expect(new Set(notices.map((n) => n.title)).size).toBe(notices.length);
    expect(new Set(notices.map((n) => n.message)).size).toBe(notices.length);
  });

  it("writes a real sentence for each — never a placeholder", () => {
    for (const n of notices) {
      expect(n.title.length, n.status).toBeGreaterThan(8);
      expect(n.message.length, n.status).toBeGreaterThan(40);
      expect(n.message, n.status).toMatch(/\.$/);
      // Sentence case, not caps — the typography rule applies to copy too.
      expect(n.title, n.status).not.toBe(n.title.toUpperCase());
    }
  });

  it("keeps `denied` and `not_configured` genuinely different — the owner's ask", () => {
    const denied = describeDiscordLinkStatus("denied");
    const unconfigured = describeDiscordLinkStatus("not_configured");
    expect(denied.message).not.toBe(unconfigured.message);
    expect(denied.title).not.toBe(unconfigured.title);
    // Structurally different, not just worded differently.
    expect(denied.tone).not.toBe(unconfigured.tone);
    expect(denied.retryLabel).not.toBeNull();
    expect(unconfigured.retryLabel).toBeNull();
    // A cancelled consent screen is not an error, and is not our fault.
    expect(denied.tone).toBe("info");
    expect(unconfigured.tone).toBe("danger");
  });

  it("never offers a retry that cannot help", () => {
    // `linked` succeeded; `not_configured` will fail identically every time.
    expect(describeDiscordLinkStatus("linked").retryLabel).toBeNull();
    expect(describeDiscordLinkStatus("not_configured").retryLabel).toBeNull();
    // Everything else is worth another go.
    for (const s of DISCORD_LINK_STATUSES) {
      if (s === "linked" || s === "not_configured") continue;
      expect(describeDiscordLinkStatus(s).retryLabel, s).not.toBeNull();
    }
  });

  it("does not blame the creator for an operator failure", () => {
    // The four outcomes the creator cannot possibly have caused.
    for (const s of ["not_configured", "exchange_failed", "identify_failed", "save_failed"] as const) {
      const n = describeDiscordLinkStatus(s);
      expect(n.message.toLowerCase(), s).not.toMatch(/you (?:did not|didn't|failed|forgot)/);
    }
    expect(describeDiscordLinkStatus("not_configured").message).toMatch(/nothing you did/i);
  });

  it("tells the truth about `already_linked`: it is SOMEONE ELSE's account", () => {
    // The callback emits this only when the Discord id belongs to a DIFFERENT
    // Ripple user (User.discordUserId is @unique). Reading it as "you already
    // linked" would send the creator to look for a link they do not have.
    const n = describeDiscordLinkStatus("already_linked");
    expect(n.title.toLowerCase()).toContain("another ripple account");
    expect(n.message).toMatch(/different Discord account/i);
    expect(n.retryLabel).toMatch(/different/i);
  });

  it("states plainly, on EVERY failing outcome, that nothing happened", () => {
    // The failure mode this prevents: a creator reading "we couldn't finish the
    // handshake" and assuming a half-link exists that they now have to undo.
    for (const s of DISCORD_LINK_STATUSES) {
      if (s === "linked") continue;
      const n = describeDiscordLinkStatus(s);
      expect(n.message, s).toMatch(/nothing (?:was|to|you)/i);
      // …and none of them may claim the connection succeeded.
      expect(n.message, s).not.toMatch(/your Discord account is connected/i);
      expect(n.title, s).not.toMatch(/^Discord connected$/i);
    }
  });

  it("only `linked` is a success", () => {
    for (const n of notices) {
      expect(n.tone === "success", n.status).toBe(n.status === "linked");
    }
  });

  it("never leaks a token, code or state value into the copy", () => {
    for (const n of notices) {
      const blob = `${n.title} ${n.message} ${n.retryLabel ?? ""}`;
      expect(blob, n.status).not.toMatch(/client_secret|access_token|NEXTAUTH_SECRET|\bstate=/i);
    }
  });
});
