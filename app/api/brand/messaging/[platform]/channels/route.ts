/**
 * Per-creator approval channel mapping — brand-only (R1, R4).
 *
 *   GET    /api/brand/messaging/[platform]/channels
 *            → { creators, mappings, connected } for the platform's connection
 *   PUT    /api/brand/messaging/[platform]/channels
 *            body { creatorUserId, channelId, channelName? } → upsert a mapping
 *   DELETE /api/brand/messaging/[platform]/channels
 *            body { creatorUserId } → remove a mapping (falls back to default)
 *
 * Authorization (IDOR-safe, R4): brand owner / team member ONLY
 * (requireBrandSession). A creator gets 403. The route resolves the caller's
 * brandId server-side, finds the CampaignMessaging connection that hangs off
 * THIS brand's master campaign, and verifies the target creator is in the
 * brand's roster before any write. A creator can never read or write another
 * creator's mapping; the brand can never map a non-member user.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import {
  listBrandCreators,
  getOwnedMessagingId,
  isBrandCreator,
  upsertCreatorChannel,
  removeCreatorChannel,
  listCreatorChannels,
} from "@/lib/approval/channels";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Platform = "DISCORD" | "SLACK";

function parsePlatform(raw: string): Platform | null {
  const upper = raw.toUpperCase();
  return upper === "DISCORD" || upper === "SLACK" ? (upper as Platform) : null;
}

/** Resolve the brand's connection id for a platform, or null if not connected. */
async function resolveConnectionId(
  brandId: string,
  platform: Platform,
): Promise<string | null> {
  const row = await prisma.campaignMessaging.findFirst({
    where: {
      platform,
      campaign: { brandId, userId: brandId },
    },
    select: { id: true },
  });
  return row?.id ?? null;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { platform: rawPlatform } = await params;
  const platform = parsePlatform(rawPlatform);
  if (!platform) {
    return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
  }

  const connectionId = await resolveConnectionId(brandId, platform);
  const [creators, mappings] = await Promise.all([
    listBrandCreators(brandId),
    connectionId ? listCreatorChannels(connectionId) : Promise.resolve([]),
  ]);

  return NextResponse.json({
    connected: !!connectionId,
    creators,
    mappings,
  });
}

async function putHandler(
  req: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { platform: rawPlatform } = await params;
  const platform = parsePlatform(rawPlatform);
  if (!platform) {
    return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const creatorUserId =
    typeof body?.creatorUserId === "string" ? body.creatorUserId : "";
  const channelId = typeof body?.channelId === "string" ? body.channelId : "";
  const channelName =
    typeof body?.channelName === "string" ? body.channelName : null;

  if (!creatorUserId || !channelId) {
    return NextResponse.json(
      { error: "creatorUserId and channelId are required" },
      { status: 400 },
    );
  }

  const connectionId = await resolveConnectionId(brandId, platform);
  if (!connectionId) {
    return NextResponse.json(
      { error: `No ${platform} workspace connected` },
      { status: 404 },
    );
  }

  // Defense in depth: confirm the connection is genuinely owned by this brand.
  const owned = await getOwnedMessagingId(connectionId, brandId);
  if (!owned) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // The target must be a creator in THIS brand's roster — never an arbitrary id.
  if (!(await isBrandCreator(brandId, creatorUserId))) {
    return NextResponse.json(
      { error: "Creator is not a member of this brand" },
      { status: 403 },
    );
  }

  await upsertCreatorChannel({
    campaignMessagingId: connectionId,
    creatorUserId,
    channelId,
    channelName,
  });

  return NextResponse.json({ ok: true });
}

export const PUT = withJsonErrorBoundary("brand/messaging/[platform]/channels PUT", putHandler);

async function deleteHandler(
  req: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { platform: rawPlatform } = await params;
  const platform = parsePlatform(rawPlatform);
  if (!platform) {
    return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const creatorUserId =
    typeof body?.creatorUserId === "string" ? body.creatorUserId : "";
  if (!creatorUserId) {
    return NextResponse.json(
      { error: "creatorUserId is required" },
      { status: 400 },
    );
  }

  const connectionId = await resolveConnectionId(brandId, platform);
  if (!connectionId) {
    return NextResponse.json(
      { error: `No ${platform} workspace connected` },
      { status: 404 },
    );
  }
  const owned = await getOwnedMessagingId(connectionId, brandId);
  if (!owned) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // IDOR (Codex F4): the target MUST be a creator in THIS brand's roster —
  // same membership check PUT does. Without it, a brand could delete a mapping
  // keyed to an arbitrary userId under its own (validly owned) connection,
  // probing user existence / tampering with rows it has no business touching.
  // The mapping is keyed (connectionId, creatorUserId); gating on membership
  // keeps DELETE symmetric with PUT.
  if (!(await isBrandCreator(brandId, creatorUserId))) {
    return NextResponse.json(
      { error: "Creator is not a member of this brand" },
      { status: 403 },
    );
  }

  await removeCreatorChannel({
    campaignMessagingId: connectionId,
    creatorUserId,
  });

  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary(
  "brand/messaging/[platform]/channels DELETE",
  deleteHandler,
);
