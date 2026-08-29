/**
 * Guild/workspace scoping for a caller-supplied channel id — ONE predicate.
 *
 * Every messaging write that persists a raw channel id must answer the same
 * question: is this id actually a channel of THIS connection's own workspace?
 * The Discord bot token is app-wide (`DISCORD_BOT_TOKEN`, see
 * app/api/oauth/discord/callback/route.ts), so a send succeeds against ANY
 * guild the bot has joined. Without this check an org can point its own
 * creators' approval cards — signed raw-video links plus working
 * Approve/Reject buttons — at a channel in someone else's server.
 *
 * The check was written inline in several sibling routes
 * (discord/alert-routing, discord/trending-feed, discord/manual,
 * lib/alerts/discord-ping). This is that same check, hoisted so a new write
 * path reuses it instead of growing a fifth slightly-different copy.
 *
 * Fail-closed: an unreadable credential, a half-finished connection or an
 * unreachable API is a rejection, never a pass.
 */
import { decrypt } from "@/lib/encrypt";
import * as discord from "@/lib/messaging/discord";
import * as slack from "@/lib/messaging/slack";

export type MessagingPlatform = "DISCORD" | "SLACK";

/** The CampaignMessaging columns the guard reads. */
export interface WorkspaceChannelScope {
  readonly guildId?: string | null;
  readonly botAccessToken?: string | null;
  readonly slackBotToken?: string | null;
}

/** A ready-to-return rejection: the HTTP status and the message to send. */
export interface ChannelScopeViolation {
  readonly status: 400 | 502;
  readonly error: string;
}

/**
 * `null` when `channelId` is a bot-visible channel in this connection's own
 * guild/workspace; a {@link ChannelScopeViolation} to answer with otherwise.
 */
export async function findChannelScopeViolation(
  platform: MessagingPlatform,
  connection: WorkspaceChannelScope,
  channelId: string,
): Promise<ChannelScopeViolation | null> {
  let visible: readonly { id: string }[];
  try {
    if (platform === "DISCORD") {
      if (!connection.botAccessToken || !connection.guildId) {
        return {
          status: 400,
          error: "Discord is not fully connected — reconnect the server",
        };
      }
      visible = await discord.fetchChannels(
        decrypt(connection.botAccessToken),
        connection.guildId,
      );
    } else {
      if (!connection.slackBotToken) {
        return {
          status: 400,
          error: "Slack is not fully connected — reconnect the workspace",
        };
      }
      // The Slack bot token IS workspace-scoped, so its channel list is already
      // this workspace's; the membership test still rejects an arbitrary id.
      visible = await slack.fetchChannels(decrypt(connection.slackBotToken));
    }
  } catch (err) {
    console.error(
      `[messaging/channel-guard] ${platform} channel validation failed:`,
      err,
    );
    return {
      status: 502,
      error: `Could not reach ${platform} to verify the channel — try again`,
    };
  }

  if (!visible.some((c) => c.id === channelId)) {
    return { status: 400, error: "Channel is not in this workspace" };
  }
  return null;
}
