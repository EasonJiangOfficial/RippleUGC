/**
 * The ONE way to turn a CampaignMessaging DISCORD row's bot token into a
 * usable token.
 *
 * Ripple runs one static shared bot for every guild. Install writes an AES
 * copy of env DISCORD_BOT_TOKEN onto the row (lib/messaging/connect.ts), and
 * that copy goes stale the moment the bot token is rotated: every call that
 * decrypted it got 401 (2026-10-22, the community Inspo / trending-feed
 * pickers listed no channels). So the live env token wins; the stored copy is
 * only a fallback for a deployment without the env var.
 *
 * DISCORD only. Slack tokens are per-workspace and must keep decrypting
 * slackBotToken. Never log the return value.
 */
import { decrypt } from "@/lib/encrypt";

export function resolveDiscordBotToken(
  storedEncrypted: string | null | undefined,
): string | null {
  const live = process.env.DISCORD_BOT_TOKEN?.trim();
  if (live) return live;
  if (!storedEncrypted) return null;
  try {
    return decrypt(storedEncrypted);
  } catch {
    return null;
  }
}

export type DiscordListError = "unauthorized" | "forbidden" | "unavailable";

/**
 * Why a guild channel list failed, for a picker route to report instead of a
 * silent empty list. 401 = token rejected, 403 = bot lacks access, else down.
 */
export function discordListError(err: unknown): DiscordListError {
  const status = (err as { status?: unknown } | null)?.status;
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  return "unavailable";
}
