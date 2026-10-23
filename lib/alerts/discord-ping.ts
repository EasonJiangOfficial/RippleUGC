/**
 * Manual "Ping Discord" for a creator trend alert — the Phase 1 fallback.
 *
 * A brand/community member clicks "Ping Discord" on an alert card, picks a
 * channel, and this posts a small informational embed (no buttons) to that
 * channel via the org's connected Discord bot. Shared by the brand
 * (`/api/brand/alerts/[id]/ping-discord`) and community
 * (`/api/community/alerts/[id]/ping-discord`) routes, keyed on the
 * session-resolved org id — never a client-supplied one (no IDOR).
 *
 * MONEY-FREE (hard requirement): the embed renders alert content ONLY —
 * creator name, the alert title/message, and the view/engagement/cadence
 * metric chip. It selects and sends NO pay columns.
 *
 * Best-effort transport: every failure is a typed result, never a throw, so
 * the route turns it into a clean status + toast.
 */
import { prisma } from "@/lib/prisma";
import { resolveDiscordBotToken } from "@/lib/messaging/discord-bot-token";
import * as discord from "@/lib/messaging/discord";
import { describeDiscordSendError } from "./discord-error";
import { extractAlertPostId, resolveAlertPostMedia } from "./post-media";
import { TREND_ALERT_GROUP } from "./creator-trends/catalog";
import { alertChipText } from "./creator-trends/chip";
import type { CreatorTrendAlertType } from "./creator-trends/types";

/** Discord embed colours — emerald for wins, amber for needs-attention. */
const WIN_COLOR = 0x57f287;
const ATTENTION_COLOR = 0xfaa61a;

export type PingAlertResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * Post one alert to a chosen Discord channel on the org's connection.
 *
 * @param orgId     session-resolved org id (brandId / communityId) — scopes
 *                  BOTH the alert lookup and the Discord connection lookup.
 * @param alertId   the CreatorTrendAlert id (from the route param).
 * @param channelId the target channel id (from the card's channel picker).
 */
export async function pingAlertToDiscord(
  orgId: string,
  alertId: string,
  channelId: string,
): Promise<PingAlertResult> {
  if (typeof channelId !== "string" || channelId.trim().length === 0) {
    return { ok: false, status: 400, error: "A Discord channel is required" };
  }

  // Alert must belong to this org AND to a CURRENT member (mirrors the list /
  // read / dismiss scope) — a foreign or aged-out id looks exactly like a
  // missing one (404, no existence leak). Select alert CONTENT only, no pay.
  const alert = await prisma.creatorTrendAlert.findFirst({
    where: {
      id: alertId,
      brandId: orgId,
      creator: { creatorMemberships: { some: { brandId: orgId } } },
    },
    select: {
      alertType: true,
      title: true,
      message: true,
      context: true,
      // `creatorId` is the alert's SUBJECT creator — used to scope any
      // post-preview media to that creator's OWN post (no cross-creator leak).
      creatorId: true,
      creator: { select: { name: true } },
    },
  });
  if (!alert) return { ok: false, status: 404, error: "Alert not found" };

  // The org's Discord connection hangs off its master campaign (userId==orgId),
  // exactly like the available-channels route resolves it.
  const connection = await prisma.campaignMessaging.findFirst({
    where: { platform: "DISCORD", campaign: { brandId: orgId, userId: orgId } },
    select: { botAccessToken: true, guildId: true },
  });
  if (!connection?.botAccessToken || !connection.guildId) {
    return { ok: false, status: 400, error: "Discord is not connected" };
  }

  const token = resolveDiscordBotToken(connection.botAccessToken);
  if (!token) {
    return { ok: false, status: 500, error: "Discord credentials unreadable" };
  }

  // The target channel MUST be one the connected bot can see in THIS guild —
  // never an arbitrary id. Guards against pinging a channel outside the org's
  // own server even if the picker is tampered with.
  try {
    const channels = await discord.fetchChannels(token, connection.guildId);
    if (!channels.some((c) => c.id === channelId)) {
      return { ok: false, status: 400, error: "Unknown Discord channel" };
    }
  } catch {
    return {
      ok: false,
      status: 502,
      error: "Could not reach Discord to verify the channel",
    };
  }

  const group =
    TREND_ALERT_GROUP[alert.alertType as CreatorTrendAlertType] ??
    "NEEDS_ATTENTION";
  const chip = alertChipText({
    alertType: alert.alertType as CreatorTrendAlertType,
    context: (alert.context ?? null) as ChipContext,
  });

  const embed: discord.DiscordEmbed = {
    title: clamp(alert.title, 256),
    description: clamp(alert.message || "(no detail)", 4096),
    color: group === "WINS" ? WIN_COLOR : ATTENTION_COLOR,
    fields: [
      {
        name: "Creator",
        value: clamp(alert.creator.name ?? "Unknown creator", 1024),
        inline: true,
      },
      ...(chip ? [{ name: "Metric", value: clamp(chip, 1024), inline: true }] : []),
    ],
    footer: { text: "RippleUGC alert" },
  };

  // Post-referencing alerts (BREAKOUT_POST stores context.postId) carry the
  // post's OWN preview media: a playable source video when we have one under
  // Discord's upload cap, else the post thumbnail, else nothing. MONEY-FREE
  // (media is the post's own video/thumbnail; the embed already shows
  // views/multiplier only — no earnings) and BEST-EFFORT (resolveAlertPostMedia
  // never throws, so media never gates the send).
  const postId = extractAlertPostId(alert.context);
  const media = postId
    ? await resolveAlertPostMedia(postId, orgId, alert.creatorId)
    : ({ kind: "none" } as const);

  let embedToSend = embed;
  let file: discord.DiscordFileAttachment | undefined;
  if (media.kind === "video") {
    file = {
      filename: media.filename,
      bytes: media.bytes,
      contentType: media.contentType,
    };
  } else if (media.kind === "thumbnail") {
    embedToSend = { ...embed, image: { url: media.imageUrl } };
  }

  try {
    await discord.sendDigestMessage(
      { botAccessToken: token, channelId },
      embedToSend,
      file,
    );
    return { ok: true };
  } catch (err) {
    // Surface the REAL reason (the caught error carries Discord's HTTP status).
    // The common case is a 403 on a PRIVATE channel the bot can't access — map
    // it to actionable copy instead of a generic "Discord rejected" (owner-hit).
    const { status, error } = describeDiscordSendError(err);
    return { ok: false, status, error };
  }
}

/** The `context` snapshot shape the chip reads (money-free numerics/strings). */
type ChipContext = Record<string, number | string | null> | null;

/** Truncate to Discord's field limits without throwing on odd input. */
function clamp(value: string, max: number): string {
  if (typeof value !== "string") return "";
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
