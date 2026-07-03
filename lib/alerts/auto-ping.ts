/**
 * Discord alert AUTO-PING transport (Phase 2 routing wiring).
 *
 * The routing config lives on `CampaignMessaging.alertRouting` (see
 * `./alert-routing.ts` for the pure resolver + defaults). This module turns a
 * resolved `{ autoPing, target }` into an actual Discord send, org-scoped and
 * money-safe:
 *
 *   - `autoPingCreatorAlert` — a creator-directed alert (roadmap/todo/campaign
 *     change) fans out to EACH org the creator belongs to whose routing
 *     auto-pings that type, landing in the creator's OWN channel (or the
 *     configured channel). The creator only ever sees their own data.
 *   - `autoPingWin` — a WIN (view milestone, "got paid") posts to ONE org's
 *     shared "Wins" channel. Shared-channel sends carry alert content ONLY —
 *     NEVER an earnings/pay amount (the payout WIN names the creator + "got
 *     paid", never the number).
 *
 * Every function is BEST-EFFORT: it wraps all I/O in try/catch and never throws,
 * so a Discord outage can never break a notification, a milestone email, or a
 * payout. Every DB lookup is scoped to the org's OWN master-campaign Discord
 * connection (userId == orgId) — no IDOR, no cross-org sends.
 */
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import * as discord from "@/lib/messaging/discord";
import {
  resolveAlertTarget,
  type RoutableAlertType,
  type AlertRouteConfig,
} from "./alert-routing";

/** Emerald for wins, indigo for creator-directed alerts. */
const WIN_COLOR = 0x57f287;
const CREATOR_COLOR = 0x5865f2;

/** Safety cap on how many orgs one creator alert fans out to. */
const MAX_CREATOR_ORGS = 25;

/** The org's own master-campaign Discord connection (userId == orgId → no IDOR). */
interface OrgDiscordConnection {
  id: string;
  guildId: string | null;
  channelId: string | null;
  botAccessToken: string | null;
  winsChannelId: string | null;
  alertRouting: unknown;
}

async function orgDiscordConnection(
  orgId: string,
): Promise<OrgDiscordConnection | null> {
  return prisma.campaignMessaging.findFirst({
    where: { platform: "DISCORD", campaign: { brandId: orgId, userId: orgId } },
    select: {
      id: true,
      guildId: true,
      channelId: true,
      botAccessToken: true,
      winsChannelId: true,
      alertRouting: true,
    },
  });
}

/** Truncate to Discord's field limits without throwing on odd input. */
function clamp(value: string, max: number): string {
  if (typeof value !== "string") return "";
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Post one pre-built embed to a channel on a connection. Best-effort. */
async function send(
  connection: OrgDiscordConnection,
  channelId: string,
  embed: discord.DiscordEmbed,
): Promise<boolean> {
  if (!connection.botAccessToken) return false;
  let token: string;
  try {
    token = decrypt(connection.botAccessToken);
  } catch {
    return false;
  }
  try {
    await discord.sendDigestMessage({ botAccessToken: token, channelId }, embed);
    return true;
  } catch {
    return false;
  }
}

// ─── WINS (shared channel) ───────────────────────────────────────────────────

export interface AutoPingWinParams {
  /** The org whose Wins channel receives the celebration (brandId == userId). */
  orgId: string;
  alertType: RoutableAlertType;
  /** Embed title — MONEY-FREE (never an amount). */
  title: string;
  /** Embed body — MONEY-FREE (a payout WIN names the creator, NEVER the sum). */
  body: string;
  /** Optional metric chips (views/tier). NEVER pay data. */
  fields?: ReadonlyArray<{ name: string; value: string; inline?: boolean }>;
}

/**
 * Post a WIN to the org's shared Wins channel when routing auto-pings that type
 * to "wins" (or a specific channel). MONEY-SAFE: this posts to a channel every
 * creator on the org can read, so callers MUST pass earnings-free copy — this
 * function selects no pay data and blindly renders what it's handed, so the
 * money-free discipline is the caller's contract (documented at both call
 * sites). Returns true when a message was sent.
 */
export async function autoPingWin(params: AutoPingWinParams): Promise<boolean> {
  try {
    const connection = await orgDiscordConnection(params.orgId);
    if (!connection) return false;
    return await winOnConnection(connection, params);
  } catch {
    return false;
  }
}

/** Post a WIN to ONE resolved connection when its routing auto-pings the type. */
async function winOnConnection(
  connection: OrgDiscordConnection,
  params: Omit<AutoPingWinParams, "orgId">,
): Promise<boolean> {
  if (!connection.guildId || !connection.botAccessToken) return false;
  const route = resolveAlertTarget(connection.alertRouting, params.alertType);
  if (!route || !route.autoPing) return false;

  const channelId = winTargetChannel(route, connection);
  if (!channelId) return false;

  const embed: discord.DiscordEmbed = {
    title: clamp(params.title, 256),
    description: clamp(params.body, 4096),
    color: WIN_COLOR,
    ...(params.fields && params.fields.length
      ? {
          fields: params.fields.map((f) => ({
            name: clamp(f.name, 256),
            value: clamp(f.value, 1024),
            inline: f.inline,
          })),
        }
      : {}),
    footer: { text: "RippleUGC win" },
  };
  return await send(connection, channelId, embed);
}

export interface AutoPingCreatorWinParams {
  /** The creator whose achievement is being celebrated. */
  creatorUserId: string;
  alertType: RoutableAlertType;
  /** Embed title — MONEY-FREE (views/tier only). */
  title: string;
  /** Embed body — MONEY-FREE (views/tier only). */
  body: string;
  /** Optional metric chips (views/tier). NEVER pay data. */
  fields?: ReadonlyArray<{ name: string; value: string; inline?: boolean }>;
}

/**
 * Fan a creator's WIN (e.g. a view milestone) out to the shared Wins channel of
 * EACH org the creator belongs to whose routing auto-pings that type. Used by
 * emit sites that only know the creator (the milestone worker), not one org.
 * MONEY-SAFE: shared-channel copy, views/tier only — never pay. Best-effort per
 * org; returns the number of orgs pinged.
 */
export async function autoPingCreatorWin(
  params: AutoPingCreatorWinParams,
): Promise<number> {
  let pinged = 0;
  try {
    const memberships = await prisma.brandMembership.findMany({
      where: { creatorId: params.creatorUserId },
      select: { brandId: true },
      take: MAX_CREATOR_ORGS,
    });
    if (!memberships || memberships.length === 0) return 0;

    for (const m of memberships) {
      const connection = await orgDiscordConnection(m.brandId);
      if (!connection) continue;
      if (await winOnConnection(connection, params)) pinged += 1;
    }
  } catch {
    // best-effort — swallow everything
  }
  return pinged;
}

/** Where a WIN goes: the Wins channel, or an explicitly-configured channel id. */
function winTargetChannel(
  route: AlertRouteConfig,
  connection: OrgDiscordConnection,
): string | null {
  if (route.target === "wins") return connection.winsChannelId ?? null;
  // "creators" makes no sense for a broadcast win → skip; any other value is a
  // specific channel id.
  if (route.target === "creators") return null;
  return route.target || null;
}

// ─── Creator-directed (per-creator channel) ─────────────────────────────────

export interface AutoPingCreatorAlertParams {
  /** The recipient creator's User id. */
  recipientUserId: string;
  alertType: RoutableAlertType;
  /** Embed title — MONEY-FREE for the supported creator types. */
  title: string;
  /** Embed body — MONEY-FREE for the supported creator types. */
  body: string;
  linkUrl?: string;
}

/**
 * Fan a creator-directed alert out to every org the creator belongs to whose
 * routing auto-pings that type. Each send lands in that creator's OWN channel
 * (per-creator mapping → org fallback channel → the routing's explicit
 * channel), so the creator only ever sees their own data and no cross-creator
 * data leaks. Best-effort per org; returns the number of orgs pinged.
 */
export async function autoPingCreatorAlert(
  params: AutoPingCreatorAlertParams,
): Promise<number> {
  let pinged = 0;
  try {
    const memberships = await prisma.brandMembership.findMany({
      where: { creatorId: params.recipientUserId },
      select: { brandId: true },
      take: MAX_CREATOR_ORGS,
    });
    if (!memberships || memberships.length === 0) return 0;

    const linkNote = params.linkUrl
      ? [{ name: "Open", value: clamp(params.linkUrl, 1024), inline: false }]
      : undefined;

    for (const m of memberships) {
      const connection = await orgDiscordConnection(m.brandId);
      if (!connection || !connection.guildId || !connection.botAccessToken) {
        continue;
      }
      const route = resolveAlertTarget(connection.alertRouting, params.alertType);
      if (!route || !route.autoPing) continue;

      const channelId = await creatorTargetChannel(
        route,
        connection,
        params.recipientUserId,
      );
      if (!channelId) continue;

      const embed: discord.DiscordEmbed = {
        title: clamp(params.title, 256),
        description: clamp(params.body, 4096),
        color: CREATOR_COLOR,
        ...(linkNote ? { fields: linkNote } : {}),
        footer: { text: "RippleUGC alert" },
      };
      if (await send(connection, channelId, embed)) pinged += 1;
    }
  } catch {
    // best-effort — swallow everything
  }
  return pinged;
}

/**
 * Resolve the destination channel for a creator-directed alert:
 *   "creators" → the creator's per-creator channel, else the org fallback
 *   "wins"     → the org's Wins channel (unusual, but money-free copy is safe)
 *   <id>       → the explicitly configured channel
 */
async function creatorTargetChannel(
  route: AlertRouteConfig,
  connection: OrgDiscordConnection,
  creatorUserId: string,
): Promise<string | null> {
  if (route.target === "wins") return connection.winsChannelId ?? null;
  if (route.target !== "creators") return route.target || null;

  const mapping = await prisma.creatorApprovalChannel.findUnique({
    where: {
      campaignMessagingId_creatorUserId: {
        campaignMessagingId: connection.id,
        creatorUserId,
      },
    },
    select: { channelId: true },
  });
  return mapping?.channelId ?? connection.channelId ?? null;
}
