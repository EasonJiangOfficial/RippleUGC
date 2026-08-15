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

export async function GET(req: NextRequest) {
  if (process.env.NODE_ENV === "production") notFound();
  return NextResponse.json(
    req.nextUrl.searchParams.get("kind") === "health" ? HEALTH : TRENDING_FEED,
  );
}
