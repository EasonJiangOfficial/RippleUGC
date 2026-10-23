/**
 * ONE predicate: "is this channel id one the brand's OWN connected
 * guild/workspace can post to?"
 *
 * Why it has to exist. The Discord bot token stored on every CampaignMessaging
 * row is the SAME static process.env.DISCORD_BOT_TOKEN (lib/messaging/connect.ts)
 * — one bot that is a member of every customer's guild and of the Ripple
 * community server. So any route that persists a caller-supplied channel
 * snowflake and later sends to it with that token is a cross-tenant write
 * primitive: scoping the ROW to the brand is not enough, because the row's
 * token is not scoped to the brand at all. The CHANNEL must be checked too.
 * Without it an org can point another tenant's server at its own creators'
 * approval cards — signed raw-video links plus working Approve/Reject buttons.
 *
 * The check was written inline in several sibling routes
 * (discord/alert-routing, discord/trending-feed, discord/manual,
 * discord/wins-channel, lib/alerts/discord-ping). This is that same check,
 * hoisted so a new write path reuses it instead of growing yet another
 * slightly-different copy. Callers: the per-creator channel mapping PUT
 * (app/api/brand/messaging/[platform]/channels) and the shared feedback
 * channel PUT (.../feedback-channel).
 *
 * Slack is checked with the same predicate even though its token is per-
 * workspace: the list this validates against is exactly the list
 * /available-channels offers the picker, so a legitimate pick always passes.
 *
 * Fails CLOSED: an unreadable credential, a half-finished connection or an
 * unreachable API is a rejection, never a pass.
 */
import { decrypt } from "@/lib/encrypt";
import { resolveDiscordBotToken } from "@/lib/messaging/discord-bot-token";
import * as discord from "@/lib/messaging/discord";
import * as slack from "@/lib/messaging/slack";

export type MessagingPlatform = "DISCORD" | "SLACK";

/** The CampaignMessaging columns the guard reads (select these alongside `id`). */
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
 *
 * @param logTag route name used for the server-side error log.
 */
export async function findChannelScopeViolation(
  platform: MessagingPlatform,
  connection: WorkspaceChannelScope,
  channelId: string,
  logTag = "messaging/channel-guard",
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
      const token = resolveDiscordBotToken(connection.botAccessToken);
      if (!token) throw new Error("Discord bot token unavailable");
      visible = await discord.fetchChannels(token, connection.guildId);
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
    console.error(`[${logTag}] ${platform} channel validation failed:`, err);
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
