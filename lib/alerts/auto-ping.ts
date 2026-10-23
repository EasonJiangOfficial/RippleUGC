/**
 * Discord alert AUTO-PING transport (Phase 2 routing wiring).
 *
 * The routing config lives on `CampaignMessaging.alertRouting` (see
 * `./alert-routing.ts` for the pure resolver + defaults). This module turns a
 * resolved `{ autoPing, target }` into an actual Discord send, org-scoped and
 * money-safe:
 *
 *   - `autoPingCreatorAlert` — a creator-directed alert (roadmap/todo/campaign
 *     change) posts to the ONE source org the entity belongs to (never the
 *     creator's other orgs), and ONLY into that creator's own per-creator
 *     channel. No source org, no per-creator channel, or a shared-channel target
 *     ⇒ it sends nothing. A creator's private alert never leaves their own
 *     channel and never crosses into an unrelated org.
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
import { resolveDiscordBotToken } from "@/lib/messaging/discord-bot-token";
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
    // ⛳ THE SAME PICK `resolveOrgDiscordConnection` MAKES, and it must be:
    // one question, one answer. This `findFirst` had NO `archivedAt` filter and
    // NO `orderBy`, while lib/community/discord-digest.ts calls its own
    // `archivedAt: null` + oldest-first form "the deterministic oldest-live-
    // master pick". An org whose original master campaign was archived and
    // re-created therefore has TWO DISCORD rows, and the two resolvers named
    // DIFFERENT ones: the nightly digest kept arriving through the live
    // connection while every creator auto-ping went to the archived one.
    //
    // Archiving is how a connection is ROTATED, so the archived row commonly
    // holds a token the current ENCRYPTION_KEY no longer decrypts — and
    // `send()` above swallows that (`catch { return false; }`). The symptom is
    // therefore total silence on to-do / roadmap / campaign-change pings with
    // a digest that still works, which reads like a routing bug and is not.
    where: {
      platform: "DISCORD",
      campaign: { brandId: orgId, userId: orgId, archivedAt: null },
    },
    orderBy: { campaign: { createdAt: "asc" } },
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
  const token = resolveDiscordBotToken(connection.botAccessToken);
  if (!token) return false;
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
  /** Optional link — makes the embed title clickable (e.g. the video's post URL). */
  url?: string;
  /** Optional preview image — a publicly-fetchable https URL Discord loads
   *  (e.g. the video's thumbnail). NEVER pay data. */
  imageUrl?: string;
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
    // A link makes the title clickable — clicking the "X hit N views" heading
    // opens the actual video on the platform.
    ...(params.url ? { url: params.url } : {}),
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
    // A preview image (the video's thumbnail) renders a clickable-looking card.
    ...(params.imageUrl ? { image: { url: params.imageUrl } } : {}),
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
  /** Optional link — makes the embed title clickable (e.g. the video's post URL). */
  url?: string;
  /** Optional preview image — the video's thumbnail (public https URL). NEVER pay. */
  imageUrl?: string;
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
  /**
   * The SOURCE org (brand/community) the alerted entity belongs to — the
   * roadmap's/todo's/campaign's owning brandId. REQUIRED to send: the ping
   * resolves ONLY this org's Discord + this org's per-creator channel. When
   * ABSENT we send NOTHING (fail safe) rather than fanning the alert out to
   * EVERY org the creator is in (which would leak an org-A alert into org B).
   */
  orgId?: string;
  alertType: RoutableAlertType;
  /** Embed title — MONEY-FREE for the supported creator types. */
  title: string;
  /** Embed body — MONEY-FREE for the supported creator types. */
  body: string;
  linkUrl?: string;
}

/**
 * Post a creator-directed alert (roadmap/todo/campaign change) into the SOURCE
 * org's per-creator Discord channel — and ONLY there. Isolation guarantees:
 *
 *   - SOURCE-ORG ONLY: resolves the single `orgId` the entity belongs to (never
 *     the creator's other orgs), after verifying the creator is a member of it.
 *     No `orgId` → sends nothing (an org-A alert can never reach org B).
 *   - OWN-CHANNEL ONLY: lands strictly in the creator's own per-creator channel
 *     (a `CreatorApprovalChannel` mapping). With no mapping — or a routing
 *     target of a shared/explicit channel — it skips (never falls back to the
 *     Wins channel, the org default channel, or any shared channel), so a
 *     creator's private alert never leaks to a channel other creators can read.
 *
 * Best-effort / never throws. Returns 1 when a message was sent, else 0.
 */
export async function autoPingCreatorAlert(
  params: AutoPingCreatorAlertParams,
): Promise<number> {
  // FAIL SAFE: without a source org we don't know which org's Discord this
  // alert belongs to — do NOT fan out to every org the creator is a member of.
  if (!params.orgId) return 0;
  try {
    // The creator must actually be a member of the SOURCE org (own-data scope).
    const membership = await prisma.brandMembership.findFirst({
      where: { brandId: params.orgId, creatorId: params.recipientUserId },
      select: { brandId: true },
    });
    if (!membership) return 0;

    const connection = await orgDiscordConnection(params.orgId);
    if (!connection || !connection.guildId || !connection.botAccessToken) {
      return 0;
    }
    const route = resolveAlertTarget(connection.alertRouting, params.alertType);
    if (!route || !route.autoPing) return 0;

    const channelId = await creatorTargetChannel(
      route,
      connection,
      params.recipientUserId,
    );
    if (!channelId) return 0;

    const linkNote = params.linkUrl
      ? [{ name: "Open", value: clamp(params.linkUrl, 1024), inline: false }]
      : undefined;

    const embed: discord.DiscordEmbed = {
      title: clamp(params.title, 256),
      description: clamp(params.body, 4096),
      color: CREATOR_COLOR,
      ...(linkNote ? { fields: linkNote } : {}),
      footer: { text: "RippleUGC alert" },
    };
    return (await send(connection, channelId, embed)) ? 1 : 0;
  } catch {
    // best-effort — swallow everything
    return 0;
  }
}

/**
 * Resolve the destination channel for a creator-directed alert. It is ONLY ever
 * the creator's OWN per-creator channel — a `CreatorApprovalChannel` mapping for
 * this creator on this org's connection. A routing target of the shared Wins
 * channel ("wins") or an explicit channel id is a SHARED channel, so it is
 * rejected (returns null) — a creator's private alert must never leave their own
 * channel. No per-creator mapping ⇒ null (skip; no org-default fallback).
 */
async function creatorTargetChannel(
  route: AlertRouteConfig,
  connection: OrgDiscordConnection,
  creatorUserId: string,
): Promise<string | null> {
  // Only the "creators" (per-creator) target is a private destination; any
  // shared/explicit target is disallowed for creator-directed alerts.
  if (route.target !== "creators") return null;

  const mapping = await prisma.creatorApprovalChannel.findUnique({
    where: {
      campaignMessagingId_creatorUserId: {
        campaignMessagingId: connection.id,
        creatorUserId,
      },
    },
    select: { channelId: true },
  });
  return mapping?.channelId ?? null;
}
