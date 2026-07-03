/**
 * Discord alert ROUTING matrix for the org's connection — brand-only (Alerts
 * page). The sibling of `../wins-channel/route.ts`, sharing its org-scoping.
 *
 *   GET → { connected, channels, winsChannelId, winsChannelName, routing }
 *           `routing` is the COMPLETE per-alert-type matrix (every routable type
 *           present, stored overrides merged over the safe defaults) so the UI
 *           renders a full, editable grid + the picker's channel list.
 *   PATCH body { routing: { "<alertType>": { autoPing: boolean, target: string } } }
 *           a PARTIAL patch — only the sent alert types are updated; the rest of
 *           the stored `alertRouting` is preserved. Unknown alert types and
 *           malformed entries are rejected (400).
 *
 * This route persists routing config only; the actual auto-pings fire from the
 * emit sites (lib/notification-service.ts + worker/post-milestone-emails.ts).
 * MONEY-FREE — it stores alert-type → { autoPing, target } only.
 *
 * Shared by BOTH brand and community orgs (a community org authenticates as a
 * BRAND-role user, exactly like the sibling routes). The connection resolves via
 * the org's master campaign (userId==orgId), so a caller can only ever
 * read/write its OWN connection — no IDOR.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { decrypt } from "@/lib/encrypt";
import * as discord from "@/lib/messaging/discord";
import {
  buildRoutingMatrix,
  ROUTABLE_ALERT_TYPES,
  type RoutableAlertType,
} from "@/lib/alerts/alert-routing";

export const runtime = "nodejs";

async function resolveDiscordConnection(brandId: string) {
  return prisma.campaignMessaging.findFirst({
    where: { platform: "DISCORD", campaign: { brandId, userId: brandId } },
    select: {
      id: true,
      guildId: true,
      botAccessToken: true,
      winsChannelId: true,
      winsChannelName: true,
      alertRouting: true,
    },
  });
}

const ROUTABLE_SET: ReadonlySet<string> = new Set(ROUTABLE_ALERT_TYPES);

export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const connection = await resolveDiscordConnection(brandId);
  if (!connection) {
    return NextResponse.json({
      connected: false,
      channels: [],
      winsChannelId: null,
      winsChannelName: null,
      routing: buildRoutingMatrix(null),
    });
  }

  const saved = {
    winsChannelId: connection.winsChannelId ?? null,
    winsChannelName: connection.winsChannelName ?? null,
    routing: buildRoutingMatrix(connection.alertRouting),
  };

  if (!connection.botAccessToken || !connection.guildId) {
    return NextResponse.json({ connected: false, channels: [], ...saved });
  }

  try {
    const channels = await discord.fetchChannels(
      decrypt(connection.botAccessToken),
      connection.guildId,
    );
    return NextResponse.json({ connected: true, channels, ...saved });
  } catch (err) {
    console.error("[brand/messaging/discord/alert-routing] list failed:", err);
    return NextResponse.json({ connected: true, channels: [], ...saved });
  }
}

/** Validate + normalize one routing entry from the client. */
function normalizeEntry(
  raw: unknown,
): { autoPing: boolean; target: string } | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.autoPing !== "boolean") return null;
  if (typeof entry.target !== "string" || entry.target.trim().length === 0) {
    return null;
  }
  return { autoPing: entry.autoPing, target: entry.target.trim() };
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const connection = await resolveDiscordConnection(brandId);
  if (!connection) {
    return NextResponse.json(
      { error: "No Discord workspace connected" },
      { status: 404 },
    );
  }

  const body = await req.json().catch(() => ({}));
  const patch = body?.routing;
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    return NextResponse.json(
      { error: "routing must be an object" },
      { status: 400 },
    );
  }

  // Build the merged config: start from the existing stored blob (only if it's
  // a plain object) then apply each validated patch entry.
  const existing =
    connection.alertRouting !== null &&
    typeof connection.alertRouting === "object" &&
    !Array.isArray(connection.alertRouting)
      ? { ...(connection.alertRouting as Record<string, unknown>) }
      : {};

  const merged: Record<string, { autoPing: boolean; target: string }> = {};
  // Preserve prior entries that are themselves well-formed (drop garbage).
  for (const [key, value] of Object.entries(existing)) {
    if (ROUTABLE_SET.has(key)) {
      const norm = normalizeEntry(value);
      if (norm) merged[key] = norm;
    }
  }

  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (!ROUTABLE_SET.has(key)) {
      return NextResponse.json(
        { error: `Unknown alert type: ${key}` },
        { status: 400 },
      );
    }
    const norm = normalizeEntry(value);
    if (!norm) {
      return NextResponse.json(
        { error: `Invalid routing entry for ${key}` },
        { status: 400 },
      );
    }
    merged[key as RoutableAlertType] = norm;
  }

  await prisma.campaignMessaging.update({
    where: { id: connection.id },
    data: { alertRouting: merged },
  });

  return NextResponse.json({
    success: true,
    routing: buildRoutingMatrix(merged),
  });
}
