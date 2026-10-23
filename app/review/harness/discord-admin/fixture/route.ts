/**
 * Dev-only fixture feed for `/review/harness/discord-admin`.
 *
 * The two cards on that page are the REAL components, so they fetch. Neither
 * of their production endpoints is reachable from a harness capture (both are
 * behind `requireAdmin()`, and the harness runs with no session at all), and
 * the health panel's interesting states need a genuinely broken Discord guild
 * to reproduce — which is not something you can arrange for a screenshot.
 *
 * So: fixed JSON, no network, no database, no auth, and `notFound()` in
 * production. Nothing here can be reached by a deployed build.
 *
 *   ?kind=health   → a DiscordHealthReport with all three states present
 *   ?state=list-error → connected, but Discord refused the channel listing
 *   ?state=list-error-saved → the same, with a channel already saved
 *   (anything else) → a connected trending-feed config
 */
import { NextRequest, NextResponse } from "next/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

const HEALTH = {
  checkedAt: "2026-08-15T02:00:00.000Z",
  environment: "development",
  rateLimited: false,
  checks: [
    {
      id: "bot-token",
      label: "Bot token valid",
      state: "pass",
      detail: "Signed in as Ripple, application id 1521288799999999999.",
    },
    {
      id: "guild-membership",
      label: "Bot is a member of the configured server",
      state: "fail",
      detail:
        "Discord answered 404 Unknown Guild for 1521288715736055808. That means THE BOT IS NOT IN THIS SERVER. It does NOT mean the id is wrong: a bot token can only see servers it has been invited to, so a perfectly correct id answers 404 until the bot is added.",
      fix: "Invite the bot to the server with an OAuth2 URL using the bot and applications.commands scopes, then re-run. Do not change the server id.",
    },
    {
      id: "role-editor",
      label: "Editor role: bot ranks above it",
      state: "fail",
      detail:
        'Bot\'s highest role is at position 2; "Editor" is ALSO at position 2. Equal is NOT above, and Discord refuses the grant with a 403.',
      fix: 'In Discord: Server Settings, Roles, drag the bot\'s own role ABOVE "Editor". Position must be strictly greater, not equal.',
    },
    {
      id: "category-editor",
      label: "Ripple editor category resolves and is readable",
      state: "fail",
      detail:
        "1537693667828047902 exists but Discord answered 403 on a DIRECT read. The category can still appear in the server's channel list while denying the bot access, which is exactly the failure that stays hidden until provisioning runs.",
      fix: "Open the category in Discord, Edit Category, Permissions, and give the bot's role View Channel and Manage Channels on THIS category.",
    },
    {
      id: "server-members-intent",
      label: "SERVER MEMBERS intent enabled",
      state: "unknown",
      detail:
        "Could not tell. Discord rate limited this check (retry after about 3s).",
      fix: "Re-run in a moment.",
    },
    {
      id: "role-creator",
      label: "Creator role: bot ranks above it",
      state: "pass",
      detail:
        'Bot\'s highest role is at position 3; "UGC Creator" is at position 1. Above, so the grant works.',
    },
    {
      id: "staff-roles",
      label: "Staff-read roles resolve",
      state: "pass",
      detail: '1 configured: "Admin" (1521700785514086561).',
    },
    {
      id: "staff-read-scope",
      label: "Staff-read list holds no narrower role",
      state: "pass",
      detail:
        "No role with a narrower job is in the staff-read list. Everyone in that list can read every creator's private channel, forever, so keeping it small is the point.",
    },
    {
      id: "category-creator-support",
      label: "Creator support category resolves and is readable",
      state: "pass",
      detail:
        '"Ripple-Creator" (1538082222425251910) reads back directly and is a category. Holds a creator\'s private support channel.',
    },
    // ── THE INVITE ROW, IN EVERY STATE IT CAN TAKE ──────────────────────
    // Four rows for one check, because the two FAILURES read completely
    // differently and both have to be judged by eye: an expired link announces
    // itself, while a link to the WRONG server lets creators join
    // successfully and looks fine to everybody. Real reports carry exactly one
    // `community-invite` row; the suffixed ids exist only so this harness can
    // show them side by side.
    {
      id: "community-invite",
      label: "Community invite link works and leads to this server",
      state: "fail",
      detail:
        "This link comes from the built-in default in lib/discord/community-config.ts — DISCORD_COMMUNITY_INVITE_URL is NOT set in this environment. Discord answered code 50270: THE INVITE IS EXPIRED. Every creator sent to it right now hits a dead link, and joining Discord is a MANDATORY onboarding step, so they cannot finish onboarding at all.",
      fix: "In Discord: right-click the channel, Invite People, Edit invite link, set Expire after: Never and Max uses: No limit, copy the link, then set DISCORD_COMMUNITY_INVITE_URL to it and re-run. The invite built into the code (DEFAULT_DISCORD_COMMUNITY_INVITE_URL in lib/discord/community-config.ts) is a FALLBACK ONLY and must not be relied on: rotating it needs a deploy, and when it dies every creator's mandatory Discord onboarding step dies with it.",
    },
    {
      id: "community-invite-wrong-server",
      label: "Community invite link works and leads to this server (fixture: wrong server)",
      state: "fail",
      detail:
        'This link comes from DISCORD_COMMUNITY_INVITE_URL. THE INVITE LEADS TO A DIFFERENT SERVER. It resolves to "Some Other Server" (999999999999999999, 4 members), but DISCORD_COMMUNITY_GUILD_ID is 1521288715736055808. Creators who follow it JOIN SUCCESSFULLY — into the wrong server — so nothing looks broken to them, while membership checks, role grants and private channels all keep missing them. That is worse than a dead link, which at least announces itself.',
      fix: "Point DISCORD_COMMUNITY_INVITE_URL at an invite for server 1521288715736055808, or, if 999999999999999999 is now the real Ripple server, change DISCORD_COMMUNITY_GUILD_ID to it. Do not leave the two disagreeing.",
    },
    {
      id: "community-invite-unknown",
      label: "Community invite link works and leads to this server (fixture: cannot tell)",
      state: "unknown",
      detail:
        "This link comes from DISCORD_COMMUNITY_INVITE_URL. Could not tell whether the invite still works. Discord could not be reached at all (network error, DNS failure, timeout or abort).",
      fix: "Re-run in a moment. Nothing is known to be misconfigured from this row — do not change any setting because of it.",
    },
    {
      id: "community-invite-pass",
      label: "Community invite link works and leads to this server (fixture: healthy)",
      state: "pass",
      detail:
        'This link comes from DISCORD_COMMUNITY_INVITE_URL. It resolves to "RippleUGC" (1521288715736055808, 48 members, 14 online), which is the configured server. It never expires.',
    },
    {
      id: "category-creator-editor-chat",
      label: "Creator editor-chat category resolves and is readable",
      state: "unknown",
      detail:
        "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID is not set, so a creator's private editing channel has nowhere to be filed and provisioning refuses rather than dropping it at the server root.",
      fix: "Set DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID to the category id (right-click the category, Copy Channel ID).",
    },
  ],
  envVars: [
    { name: "DISCORD_BOT_TOKEN", set: true },
    { name: "DISCORD_APP_ID", set: true },
    { name: "DISCORD_CLIENT_ID", set: true },
    { name: "DISCORD_CLIENT_SECRET", set: true },
    { name: "DISCORD_PUBLIC_KEY", set: true },
    { name: "DISCORD_STAFF_ROLE_IDS", set: true },
    { name: "DISCORD_COMMUNITY_GUILD_ID", set: true },
    { name: "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID", set: true },
    { name: "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID", set: false },
    { name: "DISCORD_EDITOR_CATEGORY_ID", set: true },
    { name: "DISCORD_COMMUNITY_STAFF_ROLE_IDS", set: true },
    { name: "DISCORD_CREATOR_ROLE_ID", set: true },
    { name: "DISCORD_EDITOR_ROLE_ID", set: true },
    { name: "DISCORD_OWNER_ALERT_CHANNEL_ID", set: false },
    { name: "DISCORD_OWNER_USER_ID", set: false },
    { name: "DISCORD_COMMUNITY_INVITE_URL", set: false },
  ],
};

const TRENDING_FEED = {
  connected: true,
  channels: [
    { id: "1538103069068501122", name: "editor-chats" },
    { id: "1538082222425251910", name: "ripple-creator" },
  ],
  config: {
    id: "fixture",
    channelId: "1538103069068501122",
    channelName: "editor-chats",
    enabled: false,
    cadence: "DAILY",
    maxPerDrop: 3,
    recencyDays: 14,
    blockedAt: null,
    blockedReason: null,
    blockedDeliveryCount: 0,
  },
};

/** ?state=list-error: Discord refused the listing (the stale-token 401). */
const TRENDING_FEED_LIST_ERROR = { connected: true, channels: [], listError: "unauthorized", config: null };
const TRENDING_FEED_LIST_ERROR_SAVED = { ...TRENDING_FEED_LIST_ERROR, config: TRENDING_FEED.config };

export async function GET(req: NextRequest) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = req.nextUrl.searchParams;
  if (params.get("kind") === "health") return NextResponse.json(HEALTH);
  const state = params.get("state");
  if (state === "list-error") return NextResponse.json(TRENDING_FEED_LIST_ERROR);
  if (state === "list-error-saved") return NextResponse.json(TRENDING_FEED_LIST_ERROR_SAVED);
  return NextResponse.json(TRENDING_FEED);
}
