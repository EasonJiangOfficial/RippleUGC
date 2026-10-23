/**
 * lib/discord/__tests__/editor-invite.test.ts — ONE GUILD, TWO INVITES.
 *
 * ⛔ THE BUG THIS LOCKS DOWN. Every "join the Discord" link in the app used to
 * be `discordCommunityInviteUrl()`. That invite is NOT role-neutral: joining
 * through it grants **UGC Creator**. So an editor — someone whose whole reason
 * for being in the guild is payouts and edit jobs — landed as a creator, and
 * was only corrected ~10 minutes later by the provisioning sweep, and ONLY if
 * they had linked their Discord. An editor who joined and never linked kept
 * the wrong role forever.
 *
 * The fix is a second invite that grants **Editor**, and a rule about who
 * picks it:
 *
 *   THE INVITE IS CHOSEN BY AUDIENCE, NEVER BY COMPONENT. A gate whose only
 *   audience IS editors (`toEditorPayoutGate`) picks it once, at the source.
 *   A surface reached by both (`resolveSupportDestination`, and the shared
 *   `gateActionHref`) is TOLD which link to use and never decides.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";

import {
  DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
  DEFAULT_DISCORD_EDITOR_INVITE_URL,
  discordCommunityInviteUrl,
  discordEditorInviteUrl,
} from "../community-config";
import { toEditorPayoutGate } from "../payout-gate";
import { toGateResult } from "../auto-edit-gate";
import { toCreatorJoinGate } from "../creator-join-gate";
import { resolveSupportDestination } from "../support-link";
import { gateActionHref } from "@/components/discord/AutoEditGateNotice";

const ORIGINAL_COMMUNITY = process.env.DISCORD_COMMUNITY_INVITE_URL;
const ORIGINAL_EDITOR = process.env.DISCORD_EDITOR_INVITE_URL;

function clearInviteEnv(): void {
  delete process.env.DISCORD_COMMUNITY_INVITE_URL;
  delete process.env.DISCORD_EDITOR_INVITE_URL;
}

beforeEach(clearInviteEnv);

afterAll(() => {
  if (ORIGINAL_COMMUNITY === undefined) delete process.env.DISCORD_COMMUNITY_INVITE_URL;
  else process.env.DISCORD_COMMUNITY_INVITE_URL = ORIGINAL_COMMUNITY;
  if (ORIGINAL_EDITOR === undefined) delete process.env.DISCORD_EDITOR_INVITE_URL;
  else process.env.DISCORD_EDITOR_INVITE_URL = ORIGINAL_EDITOR;
});

describe("the two invites are two different links", () => {
  it("ships distinct real discord.gg defaults", () => {
    expect(DEFAULT_DISCORD_EDITOR_INVITE_URL).toMatch(/^https:\/\/discord\.gg\/[A-Za-z0-9-]+$/);
    expect(DEFAULT_DISCORD_EDITOR_INVITE_URL).not.toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("falls back to its documented default when the env var is unset", () => {
    expect(discordEditorInviteUrl()).toBe(DEFAULT_DISCORD_EDITOR_INVITE_URL);
    expect(discordCommunityInviteUrl()).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("follows DISCORD_EDITOR_INVITE_URL without disturbing the community one", () => {
    process.env.DISCORD_EDITOR_INVITE_URL = "https://discord.gg/rotated-editor";
    expect(discordEditorInviteUrl()).toBe("https://discord.gg/rotated-editor");
    expect(discordCommunityInviteUrl()).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("rotating the community invite does not drag the editor invite with it", () => {
    process.env.DISCORD_COMMUNITY_INVITE_URL = "https://discord.gg/rotated-community";
    expect(discordCommunityInviteUrl()).toBe("https://discord.gg/rotated-community");
    expect(discordEditorInviteUrl()).toBe(DEFAULT_DISCORD_EDITOR_INVITE_URL);
  });

  it("treats a blank or whitespace-only override as unset, for both", () => {
    process.env.DISCORD_EDITOR_INVITE_URL = "   ";
    process.env.DISCORD_COMMUNITY_INVITE_URL = "";
    expect(discordEditorInviteUrl()).toBe(DEFAULT_DISCORD_EDITOR_INVITE_URL);
    expect(discordCommunityInviteUrl()).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });
});

describe("an EDITOR is shown the editor invite", () => {
  // Every payout-gate reason, not just the blocked ones: `joinUrl` is
  // documented as ALWAYS present, so the wrong link on the `member` branch
  // would still reach an editor through the roadmap's "done" step.
  const REASONS = [
    "member",
    "not_linked",
    "not_in_guild",
    "not_configured",
    "bot_misconfigured",
    "rate_limited",
    "unreachable",
  ] as const;

  it.each(REASONS)("toEditorPayoutGate(%s).joinUrl is the editor invite", (reason) => {
    const gate = toEditorPayoutGate({ member: reason === "member", reason });
    expect(gate.joinUrl).toBe(DEFAULT_DISCORD_EDITOR_INVITE_URL);
    expect(gate.joinUrl).not.toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("follows the editor env var when an operator rotates it", () => {
    process.env.DISCORD_EDITOR_INVITE_URL = "https://discord.gg/rotated-editor";
    expect(toEditorPayoutGate({ member: false, reason: "not_in_guild" }).joinUrl).toBe(
      "https://discord.gg/rotated-editor",
    );
  });
});

describe("a CREATOR keeps the community invite", () => {
  it("the auto-editing gate still sends creators to the community invite", () => {
    expect(toGateResult({ member: false, reason: "not_in_guild" }).joinUrl).toBe(
      DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
    );
  });

  it("the creator join gate still sends creators to the community invite", () => {
    expect(toCreatorJoinGate({ member: false, reason: "not_in_guild" }, "unknown").joinUrl).toBe(
      DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
    );
  });
});

describe("a SHARED surface renders the link its caller passes", () => {
  const LINKED_NO_CHANNEL = { linked: true, guildId: null, supportChannelId: null };

  it("/support's destination uses the invite handed to it, editor or community", () => {
    expect(
      resolveSupportDestination(LINKED_NO_CHANNEL, DEFAULT_DISCORD_EDITOR_INVITE_URL).primary.href,
    ).toBe(DEFAULT_DISCORD_EDITOR_INVITE_URL);
    expect(
      resolveSupportDestination(LINKED_NO_CHANNEL, DEFAULT_DISCORD_COMMUNITY_INVITE_URL).primary
        .href,
    ).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("defaults to the community invite, so no existing caller changed meaning", () => {
    expect(resolveSupportDestination(LINKED_NO_CHANNEL).primary.href).toBe(
      DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
    );
  });

  it("gateActionHref quotes gate.joinUrl verbatim and picks no invite of its own", () => {
    // The one shared body renders both audiences' gates. Given an editor gate
    // it must produce the editor link; given a creator gate, the community one.
    const editorGate = toEditorPayoutGate({ member: false, reason: "not_in_guild" });
    const creatorGate = toGateResult({ member: false, reason: "not_in_guild" });
    expect(gateActionHref(editorGate)).toBe(DEFAULT_DISCORD_EDITOR_INVITE_URL);
    expect(gateActionHref(creatorGate)).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });
});
