/**
 * ⛔ AN EDITOR MUST NOT BE HANDED THE CREATOR INVITE.
 *
 * There are two Discord invites and they grant DIFFERENT ROLES:
 *   · the community invite  -> "UGC Creator"
 *   · the editor invite     -> "Editor"
 * Both are correct for their own audience. Neither is a safe default for both.
 *
 * Until 2026-08-29 `DiscordConnectionCard` hard-coded the community invite, and
 * `/editor/settings` mounts that same card — so an editor joining from their own
 * settings page landed as a CREATOR. The provisioning sweep would eventually
 * correct the role, but ONLY for an editor who had also linked their account;
 * anyone who joined and never linked kept the wrong role indefinitely.
 *
 * The value cannot be read where it is used: `DISCORD_EDITOR_INVITE_URL` is a
 * SERVER env var and the card is a client component. So it is resolved in
 * app/editor/settings/page.tsx and threaded down. This test pins the thread —
 * a default that silently reappears is the whole bug.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("the Discord card offers the invite its audience needs", () => {
  it("the editor settings PAGE resolves the editor invite server-side", () => {
    const page = read("app/editor/settings/page.tsx");
    expect(page).toContain("discordEditorInviteUrl");
    expect(page).toMatch(/discordInviteUrl=\{discordEditorInviteUrl\(\)\}/);
  });

  it("the editor settings VIEW passes it to the card", () => {
    const view = read("components/editor/EditorSettingsView.tsx");
    expect(view).toMatch(/<DiscordConnectionCard[^>]*inviteUrl=\{discordInviteUrl\}/s);
  });

  it("the card renders the url it was given, not a hard-coded one", () => {
    const card = read("components/settings/DiscordConnectionCard.tsx");
    // The anchor must read the prop.
    expect(card).toMatch(/href=\{inviteUrl\}/);
    // And must NOT render the module constant directly at the anchor.
    expect(card).not.toMatch(/href=\{DISCORD_INVITE_URL\}/);
  });

  it("still defaults to the community invite, so creator surfaces are unchanged", () => {
    const card = read("components/settings/DiscordConnectionCard.tsx");
    expect(card).toMatch(/inviteUrl = DISCORD_INVITE_URL/);
  });

  it("the two invites are genuinely different links", () => {
    const cfg = read("lib/discord/community-config.ts");
    const community = cfg.match(/DEFAULT_DISCORD_COMMUNITY_INVITE_URL\s*=\s*"([^"]+)"/)?.[1];
    const editor = cfg.match(/DEFAULT_DISCORD_EDITOR_INVITE_URL\s*=\s*"([^"]+)"/)?.[1];
    expect(community).toBeTruthy();
    expect(editor).toBeTruthy();
    expect(editor).not.toBe(community);
  });
});
