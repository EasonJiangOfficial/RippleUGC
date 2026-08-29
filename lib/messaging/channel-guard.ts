/**
 * ONE predicate: "is this channel id one the brand's OWN connected workspace
 * can post to?"
 *
 * Why it has to exist. The Discord bot token stored on every CampaignMessaging
 * row is the SAME static process.env.DISCORD_BOT_TOKEN (lib/messaging/connect.ts)
 * — one bot that is a member of every customer's guild and of the Ripple
 * community server. So any route that persists a caller-supplied channel
 * snowflake and later sends to it with that token is a cross-tenant write
 * primitive: scoping the ROW to the brand is not enough, because the row's
 * token is not scoped to the brand at all. The CHANNEL must be checked too.
 *
 * Fails CLOSED: an unconnected platform, an unreadable channel list, or a
 * channel the bot cannot see all refuse the write. Never fail open.
 *
 * Slack is checked with the same predicate even though its token is per-
 * workspace: the list this validates against is exactly the list
 * /available-channels offers the picker, so a legitimate pick always passes.
 */
import { decrypt } from "@/lib/encrypt";
import * as discord from "./discord";
import * as slack from "./slack";

export type MessagingPlatform = "DISCORD" | "SLACK";

/** The connection columns the guard needs (select these alongside `id`). */
export interface MessagingConnectionTokens {
  readonly guildId?: string | null;
  readonly botAccessToken?: string | null;
  readonly slackBotToken?: string | null;
}

export type ChannelGuardResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 400 | 502; readonly error: string };

/**
 * Resolve the channels the connection's bot can actually post to, then require
 * `channelId` to be one of them.
 *
 * @param logTag route name used for the server-side error log.
 */
export async function assertChannelInWorkspace(
  platform: MessagingPlatform,
  connection: MessagingConnectionTokens,
  channelId: string,
  logTag: string,
): Promise<ChannelGuardResult> {
  const notConnected = {
    ok: false,
    status: 400,
    error: `Cannot target a specific channel until ${platform} is fully connected`,
  } as const;

  let visible: readonly { id: string }[];
  try {
    if (platform === "DISCORD") {
      if (!connection.botAccessToken || !connection.guildId) return notConnected;
      visible = await discord.fetchChannels(
        decrypt(connection.botAccessToken),
        connection.guildId,
      );
    } else {
      if (!connection.slackBotToken) return notConnected;
      visible = await slack.fetchChannels(decrypt(connection.slackBotToken));
    }
  } catch (err) {
    console.error(`[${logTag}] channel validation failed:`, err);
    return {
      ok: false,
      status: 502,
      error: "Could not verify the target channel — try again",
    };
  }

  if (!visible.some((c) => c.id === channelId)) {
    return {
      ok: false,
      status: 400,
      error: `Channel ${channelId} is not in this workspace`,
    };
  }
  return { ok: true };
}
