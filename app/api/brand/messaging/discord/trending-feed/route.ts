/**
 * Discord trending-video-drops feed config for the org's connection (U9 of
 * tmp/PLAN-discord-trending-drops.md, §9.1). The sibling of
 * `../wins-channel/route.ts` and `../alert-routing/route.ts`, sharing their
 * org-scoping and channel-validation shape.
 *
 *   GET → { connected, channels, config }
 *           `config` is the org's ONE DiscordTrendingFeedConfig row (there is
 *           no UI for more than one — a brand that wants a second feed on a
 *           different channel is not a v1 scenario, plan §12), or null.
 *   PUT   body { channelId, channelName?, enabled?, cadence?, maxPerDrop?,
 *                recencyDays? }
 *           Create or update the org's config. `channelId` must be a
 *           postable channel in the org's OWN guild (fetchChannels already
 *           filters to GUILD_TEXT/GUILD_ANNOUNCEMENT, which is exactly the
 *           set a thread can be started from) and must not already belong
 *           to a DIFFERENT config (409 — the DB's own `@@unique([channelId])`
 *           is the actual guard; this route surfaces it readably).
 *
 * Auth: `requireBrandSession()` — matching the sibling Discord routes, NOT
 * `requireBrandManager()`. `requireOrgSession` already restricts to
 * OWNER/MANAGER team roles, so an EDITOR/VA seat is refused without a
 * stricter gate (plan I-7 — flagged there as the one area where a tighter
 * gate is arguably warranted, since this setting causes PUBLIC posts into a
 * customer's server; consistency with the sibling routes won).
 *
 * MONEY-FREE. Shared by BOTH brand and community orgs, exactly like the
 * sibling routes — a community org authenticates as a BRAND-role user.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { decrypt } from "@/lib/encrypt";
import * as discord from "@/lib/messaging/discord";

export const runtime = "nodejs";

const VALID_CADENCES = new Set(["DAILY", "WEEKDAYS", "WEEKLY"]);
const MAX_PER_DROP_CEILING = 10;
const RECENCY_DAYS_CEILING = 90;

async function resolveDiscordConnection(brandId: string) {
  return prisma.campaignMessaging.findFirst({
    where: { platform: "DISCORD", campaign: { brandId, userId: brandId } },
    select: { id: true, guildId: true, botAccessToken: true },
  });
}

function serializeConfig(
  config: {
    id: string;
    channelId: string;
    channelName: string | null;
    enabled: boolean;
    cadence: string;
    maxPerDrop: number;
    recencyDays: number;
    blockedAt: Date | null;
    blockedReason: string | null;
  },
  blockedDeliveryCount: number,
) {
  return {
    id: config.id,
    channelId: config.channelId,
    channelName: config.channelName,
    enabled: config.enabled,
    cadence: config.cadence,
    maxPerDrop: config.maxPerDrop,
    recencyDays: config.recencyDays,
    blockedAt: config.blockedAt ? config.blockedAt.toISOString() : null,
    blockedReason: config.blockedReason,
    // Inventory-leak fix (codex stop-gate, 2026-08-14): `blockedAt` is the
    // ORG-level circuit breaker, set ONLY on a 401 (bad token). A plain
    // 403/404 on ONE delivery (e.g. the bot lost SEND_MESSAGES_IN_THREADS in
    // this specific channel) sets that delivery's status to
    // BLOCKED_PERMISSION WITHOUT ever touching `blockedAt` — so a "Retry
    // now" button gated on `blockedAt` alone would never show for the most
    // common permission failure, even though the retry endpoint already
    // handles it (it re-enqueues every BLOCKED_PERMISSION row for this
    // config regardless of `blockedAt`). This count is what the UI gates on
    // instead.
    blockedDeliveryCount,
  };
}

export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const [connection, config] = await Promise.all([
    resolveDiscordConnection(brandId),
    prisma.discordTrendingFeedConfig.findFirst({ where: { brandId } }),
  ]);

  const blockedDeliveryCount = config
    ? await prisma.discordTrendDelivery.count({
        where: { feedConfigId: config.id, status: "BLOCKED_PERMISSION" },
      })
    : 0;
  const configJson = config ? serializeConfig(config, blockedDeliveryCount) : null;

  if (!connection?.botAccessToken || !connection.guildId) {
    return NextResponse.json({ connected: false, channels: [], config: configJson });
  }

  try {
    const channels = await discord.fetchChannels(
      decrypt(connection.botAccessToken),
      connection.guildId,
    );
    return NextResponse.json({ connected: true, channels, config: configJson });
  } catch (err) {
    console.error("[brand/messaging/discord/trending-feed] list failed:", err);
    return NextResponse.json({ connected: true, channels: [], config: configJson });
  }
}

interface PutBody {
  channelId?: unknown;
  channelName?: unknown;
  enabled?: unknown;
  cadence?: unknown;
  maxPerDrop?: unknown;
  recencyDays?: unknown;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export async function PUT(req: NextRequest): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const connection = await resolveDiscordConnection(brandId);
  if (!connection?.botAccessToken || !connection.guildId) {
    return NextResponse.json(
      { error: "Connect Discord before configuring a trending-drops feed" },
      { status: 400 },
    );
  }

  const body = (await req.json().catch(() => ({}))) as PutBody;
  const channelId = typeof body.channelId === "string" ? body.channelId.trim() : "";
  if (channelId.length === 0) {
    return NextResponse.json({ error: "channelId is required" }, { status: 400 });
  }

  const cadence = typeof body.cadence === "string" ? body.cadence : "DAILY";
  if (!VALID_CADENCES.has(cadence)) {
    return NextResponse.json(
      { error: `cadence must be one of ${[...VALID_CADENCES].join(", ")}` },
      { status: 400 },
    );
  }

  const maxPerDrop =
    typeof body.maxPerDrop === "number" && Number.isInteger(body.maxPerDrop)
      ? body.maxPerDrop
      : 3;
  if (maxPerDrop < 1 || maxPerDrop > MAX_PER_DROP_CEILING) {
    return NextResponse.json(
      { error: `maxPerDrop must be between 1 and ${MAX_PER_DROP_CEILING}` },
      { status: 400 },
    );
  }

  const recencyDays =
    typeof body.recencyDays === "number" && Number.isInteger(body.recencyDays)
      ? body.recencyDays
      : 14;
  if (recencyDays < 1 || recencyDays > RECENCY_DAYS_CEILING) {
    return NextResponse.json(
      { error: `recencyDays must be between 1 and ${RECENCY_DAYS_CEILING}` },
      { status: 400 },
    );
  }

  const enabled = typeof body.enabled === "boolean" ? body.enabled : false;
  const channelName = typeof body.channelName === "string" ? body.channelName : null;

  // The channel must be a postable channel in THIS org's own guild —
  // fetchChannels is already guild-scoped (the cross-guild IDOR guard
  // alert-routing/route.ts also relies on) AND already filters to
  // GUILD_TEXT/GUILD_ANNOUNCEMENT, which is precisely the set a thread can
  // be started from a message in (plan §9.1) — forum/media channels are
  // rejected as a side effect of already being absent from this list.
  let ownChannels: readonly discord.DiscordChannel[];
  try {
    ownChannels = await discord.fetchChannels(
      decrypt(connection.botAccessToken),
      connection.guildId,
    );
  } catch (err) {
    console.error("[brand/messaging/discord/trending-feed] channel validation failed:", err);
    return NextResponse.json(
      { error: "Could not verify the target channel. Try again" },
      { status: 502 },
    );
  }
  const match = ownChannels.find((c) => c.id === channelId);
  if (!match) {
    return NextResponse.json(
      { error: "That channel isn't a postable text/announcement channel in this workspace" },
      { status: 400 },
    );
  }

  const existing = await prisma.discordTrendingFeedConfig.findFirst({ where: { brandId } });

  try {
    const saved = existing
      ? await prisma.discordTrendingFeedConfig.update({
          where: { id: existing.id },
          data: {
            channelId,
            channelName: channelName ?? match.name,
            enabled,
            cadence,
            maxPerDrop,
            recencyDays,
          },
        })
      : await prisma.discordTrendingFeedConfig.create({
          data: {
            brandId,
            channelId,
            channelName: channelName ?? match.name,
            enabled,
            cadence,
            maxPerDrop,
            recencyDays,
          },
        });
    const blockedDeliveryCount = await prisma.discordTrendDelivery.count({
      where: { feedConfigId: saved.id, status: "BLOCKED_PERMISSION" },
    });
    return NextResponse.json({ success: true, config: serializeConfig(saved, blockedDeliveryCount) });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json(
        { error: "That channel already has a trending-drops feed configured" },
        { status: 409 },
      );
    }
    throw err;
  }
}
