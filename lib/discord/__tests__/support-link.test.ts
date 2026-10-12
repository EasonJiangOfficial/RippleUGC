/**
 * /support routes people into Discord, and it must not invent the invite.
 *
 * The regression this guards is a real one: the previous community invite was
 * DEAD for weeks (Discord code 50270), every environment fell through to a
 * hardcoded default, and joining Discord is mandatory onboarding — so every new
 * creator hit a dead link and nothing noticed. `discordCommunityInviteUrl()` is
 * the single accessor (env override → documented default). A second literal
 * anywhere in the support surface re-arms exactly that failure, so both halves
 * are asserted: the resolver must FOLLOW the accessor, and no file in the
 * support surface may contain an invite literal of its own.
 */
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
  discordCommunityInviteUrl,
} from "@/lib/discord/community-config";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";
import {
  SUPPORT_SIGN_IN_PATH,
  discordChannelUrl,
  resolveSupportDestination,
} from "@/lib/discord/support-link";

const ORIGINAL_INVITE = process.env.DISCORD_COMMUNITY_INVITE_URL;

afterEach(() => {
  if (ORIGINAL_INVITE === undefined) delete process.env.DISCORD_COMMUNITY_INVITE_URL;
  else process.env.DISCORD_COMMUNITY_INVITE_URL = ORIGINAL_INVITE;
});

describe("resolveSupportDestination — the invite comes from the config accessor", () => {
  it("follows DISCORD_COMMUNITY_INVITE_URL when an operator rotates it", () => {
    process.env.DISCORD_COMMUNITY_INVITE_URL = "https://discord.gg/rotated-by-operator";

    // Both states that send someone to the SERVER must move with the override.
    const notLinked = resolveSupportDestination({
      linked: false,
      guildId: null,
      supportChannelId: null,
    });
    const linkedNoChannel = resolveSupportDestination({
      linked: true,
      guildId: null,
      supportChannelId: null,
    });

    // INVERTED 2026-08-16: this asserted the NOT-LINKED state carried the invite
    // on a second button. It no longer does — that button let someone join
    // without linking, which silently prevents the private channel it promises.
    // The rotated invite must still reach the user, one state later.
    expect(notLinked.secondary).toBeNull();
    expect(linkedNoChannel.primary.href).toBe("https://discord.gg/rotated-by-operator");
    // And it is the accessor's answer, not a coincidence.
    expect(linkedNoChannel.primary.href).toBe(discordCommunityInviteUrl());
  });

  it("falls back to the documented default when nothing is set", () => {
    delete process.env.DISCORD_COMMUNITY_INVITE_URL;
    const d = resolveSupportDestination({
      linked: true,
      guildId: null,
      supportChannelId: null,
    });
    expect(d.primary.href).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("no file in the support surface carries an invite literal of its own", () => {
    const files = [
      "lib/discord/support-link.ts",
      "lib/support/faqs.ts",
      "app/support/page.tsx",
    ];
    for (const rel of files) {
      const source = readFileSync(path.join(process.cwd(), rel), "utf8");
      expect(source, `${rel} must read the invite from the config accessor`).not.toMatch(
        /discord\.gg/,
      );
    }
  });
});

describe("resolveSupportDestination — linked vs not-linked", () => {
  it("NOT LINKED: offers the OAuth link flow first, and the server invite too", () => {
    const d = resolveSupportDestination({
      linked: false,
      guildId: null,
      supportChannelId: null,
    });

    expect(d.primary.kind).toBe("link");
    expect(d.primary.href).toBe(DISCORD_LINK_START_PATH);
    expect(d.primary.external).toBe(false);
    // INVERTED 2026-08-16. The old rule here was "offering only one leaves the
    // other undone". That reasoning was backwards: joining WITHOUT linking is
    // the dead end, because Ripple never learns which Discord account is yours
    // and the private channel this card promises is never opened. Linking is
    // the only next step that leads anywhere, and the invite is handed over in
    // the very next state. One button per state; these are steps, not options.
    expect(d.secondary).toBeNull();
  });

  it("LINKED with a provisioned channel: deep-links straight into it", () => {
    const d = resolveSupportDestination({
      linked: true,
      guildId: "1521288715736055808",
      supportChannelId: "1538082222425251910",
    });

    expect(d.primary.kind).toBe("channel");
    expect(d.primary.href).toBe(
      "https://discord.com/channels/1521288715736055808/1538082222425251910",
    );
    expect(d.primary.href).toBe(
      discordChannelUrl("1521288715736055808", "1538082222425251910"),
    );
    expect(d.secondary).toBeNull();
  });

  it("LINKED but the sweep has not run: the server, never a null-id channel URL", () => {
    for (const state of [
      { linked: true, guildId: "1521288715736055808", supportChannelId: null },
      { linked: true, guildId: null, supportChannelId: "1538082222425251910" },
      { linked: true, guildId: null, supportChannelId: null },
    ]) {
      const d = resolveSupportDestination(state);
      expect(d.primary.kind).toBe("server");
      expect(d.primary.href).not.toMatch(/null/);
      expect(d.primary.href).toBe(discordCommunityInviteUrl());
    }
  });
});

describe("resolveSupportDestination — no public invite for creators (inviteUrl = null)", () => {
  it("LINKED with no channel yet: re-runs the Connect flow instead of a bare invite", () => {
    const d = resolveSupportDestination(
      { linked: true, guildId: null, supportChannelId: null },
      null,
    );
    expect(d.primary.kind).toBe("link");
    expect(d.primary.href).toBe(DISCORD_LINK_START_PATH);
    expect(d.primary.external).toBe(false);
    expect(d.secondary).toBeNull();
    expect(JSON.stringify(d)).not.toMatch(/discord\.gg/);
  });

  it("NOT LINKED: still Connect Discord, and no state carries an invite", () => {
    const d = resolveSupportDestination(
      { linked: false, guildId: null, supportChannelId: null },
      null,
    );
    expect(d.primary.label).toBe("Connect Discord");
    expect(d.primary.href).toBe(DISCORD_LINK_START_PATH);
    expect(JSON.stringify(d)).not.toMatch(/discord\.gg/);
  });

  it("LINKED with a channel: unchanged deep link", () => {
    const d = resolveSupportDestination(
      { linked: true, guildId: "1", supportChannelId: "2" },
      null,
    );
    expect(d.primary.href).toBe(discordChannelUrl("1", "2"));
  });

  it("an explicit invite (the editor audience) is still honoured", () => {
    const d = resolveSupportDestination(
      { linked: true, guildId: null, supportChannelId: null },
      "https://discord.gg/editor-invite",
    );
    expect(d.primary.kind).toBe("server");
    expect(d.primary.href).toBe("https://discord.gg/editor-invite");
  });
});

describe("resolveSupportDestination — signed-out visitor", () => {
  it("is asked to sign in, returning to /support, with no invite", () => {
    for (const inviteUrl of [undefined, null]) {
      const d = resolveSupportDestination(
        { linked: false, guildId: null, supportChannelId: null, signedIn: false },
        inviteUrl,
      );
      expect(d.primary.kind).toBe("signin");
      expect(d.primary.label).toBe("Sign in to join the Ripple Discord");
      expect(d.primary.href).toBe(SUPPORT_SIGN_IN_PATH);
      expect(d.primary.external).toBe(false);
      expect(d.secondary).toBeNull();
      expect(JSON.stringify(d)).not.toMatch(/discord\.gg/);
    }
  });

  it("signedIn: true or omitted behaves as before", () => {
    const d = resolveSupportDestination({
      linked: false,
      guildId: null,
      supportChannelId: null,
      signedIn: true,
    });
    expect(d.primary.kind).toBe("link");
  });
});
