/**
 * Per-creator rows for the Alerts page's "Manage per creator" Daily Discord
 * digest list — the expandable detail behind the bulk toggle at
 * /api/brand/alerts/digest (which only returns aggregate counts).
 *
 *  - GET /api/brand/alerts/digest/creators → { creators: [{ id, name, email,
 *    image, discordDigestEnabled, discord: {connected, channelMapped} }] }
 *
 * Org-kind-agnostic BY DESIGN, same as the bulk endpoint (see its docblock):
 * requireBrandSession resolves the acting org for BOTH brand and community
 * sessions, and blockIfCommunityOrg does not apply to the digest feature.
 *
 * Per-row PATCH is intentionally NOT here — the list reuses the existing
 * per-creator toggle endpoint (app/api/brand/creators/[id]/digest/route.ts,
 * itself org-kind-agnostic + IDOR-safe) that used to back the now-removed
 * CreatorDigestToggleCard on the creator-detail page.
 *
 * Cross-tenant safety: every query below is scoped `where: { brandId }`
 * resolved server-side from the session — no client-supplied org id exists
 * on this route.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { resolveDigestDiscordStatusForCreators } from "@/lib/community/discord-digest";
import { resolveDisplayImage } from "@/lib/resolve-image";

interface CreatorDigestRow {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  discordDigestEnabled: boolean;
  discord: { connected: boolean; channelMapped: boolean };
}

export async function GET() {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const memberships = await prisma.brandMembership.findMany({
    where: { brandId: brandId! },
    orderBy: { joinedAt: "desc" },
    select: {
      creatorId: true,
      discordDigestEnabled: true,
      creator: { select: { id: true, name: true, email: true, image: true } },
    },
  });

  if (memberships.length === 0) {
    return NextResponse.json({ creators: [] });
  }

  const creatorIds = memberships.map((m) => m.creatorId);
  const [statusByCreator, resolvedImages] = await Promise.all([
    resolveDigestDiscordStatusForCreators(brandId!, creatorIds),
    Promise.all(memberships.map((m) => resolveDisplayImage(m.creator.image))),
  ]);

  const creators: CreatorDigestRow[] = memberships.map((m, i) => ({
    id: m.creator.id,
    name: m.creator.name,
    email: m.creator.email,
    image: resolvedImages[i],
    discordDigestEnabled: m.discordDigestEnabled,
    discord: statusByCreator.get(m.creatorId) ?? {
      connected: false,
      channelMapped: false,
    },
  }));

  return NextResponse.json({ creators });
}
