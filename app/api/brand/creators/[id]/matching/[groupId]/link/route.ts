/**
 * POST /api/brand/creators/[id]/matching/[groupId]/link — brand adds one of a
 * creator's posts to an existing UnifiedVideo group (fills a missing-platform
 * slot in the match panel).
 *
 * Brand-side mirror of POST /api/unified-videos/[id]/link with BRAND authz:
 *  - requireBrandSession (owner or team manager);
 *  - the creator must be a member of the brand's program;
 *  - the GROUP must be the creator's and every current member must be on the
 *    brand's campaign (fail closed — a corrupted cross-campaign group is
 *    treated as not-found rather than widened);
 *  - the INCOMING post must belong to the creator's accounts on the brand's
 *    campaign (404 otherwise, no existence leak).
 *
 * Because both the group and the incoming post are pinned to the brand's
 * single campaign, the same-campaign invariant holds by construction. The
 * group-shape invariants mirror the creator route: one post per platform,
 * max 3, re-verified INSIDE the transaction (concurrent unmatch/link safe),
 * 409 on conflicts. Exclusions between the incoming post and the group's
 * current members are deleted under the CREATOR's userId — a deliberate
 * manual add supersedes a prior unmatch. The link is manualOverride=true.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { guardBrandMatchingCreator } from "../../_guard";

const schema = z.object({
  platformPostId: z.string().min(1),
});

/** Thrown inside the link transaction to surface a 409 to the caller. */
class LinkConflict extends Error {}

type Params = { params: Promise<{ id: string; groupId: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: creatorId, groupId } = await params;
  const guard = await guardBrandMatchingCreator(brandId!, creatorId);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  // Parse + validate the body — bad input → 400, never an uncaught ZodError.
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const body = parsed.data;

  // The group must belong to the target creator, and (fail closed) every
  // current member must live on the brand's campaign.
  const uv = await prisma.unifiedVideo.findUnique({
    where: { id: groupId },
    include: {
      links: {
        include: {
          platformPost: {
            select: {
              platform: true,
              connectedAccount: { select: { campaignId: true } },
            },
          },
        },
      },
    },
  });
  if (
    !uv ||
    uv.userId !== creatorId ||
    uv.links.some(
      (l) => l.platformPost.connectedAccount.campaignId !== guard.campaignId,
    )
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // The incoming post must be the creator's AND on the brand's campaign.
  const platformPost = await prisma.platformPost.findUnique({
    where: { id: body.platformPostId },
    include: {
      connectedAccount: { select: { userId: true, campaignId: true } },
    },
  });
  if (
    !platformPost ||
    platformPost.connectedAccount.userId !== creatorId ||
    platformPost.connectedAccount.campaignId !== guard.campaignId
  ) {
    return NextResponse.json(
      { error: "Platform post not found" },
      { status: 404 },
    );
  }

  // Friendly pre-checks (the transaction below re-verifies all of them).
  const existingLink = await prisma.unifiedVideoLink.findUnique({
    where: { platformPostId: body.platformPostId },
  });
  if (existingLink) {
    return NextResponse.json(
      { error: "This post is already linked to a group" },
      { status: 409 },
    );
  }

  const existingPlatforms = new Set(
    uv.links.map((l) => l.platformPost.platform),
  );
  if (existingPlatforms.has(platformPost.platform)) {
    return NextResponse.json(
      {
        error:
          "This group already has a post from that platform — one post per platform",
      },
      { status: 409 },
    );
  }
  if (uv.links.length >= 3) {
    return NextResponse.json(
      { error: "A unified video can hold at most 3 posts" },
      { status: 409 },
    );
  }

  // Re-verify the group invariants INSIDE a transaction and insert the link
  // atomically — a concurrent unmatch or another link request can invalidate
  // the snapshot reads above between the read and the insert.
  let link;
  try {
    link = await prisma.$transaction(async (tx) => {
      const currentLinks = await tx.unifiedVideoLink.findMany({
        where: { unifiedVideoId: groupId },
        select: {
          platformPostId: true,
          platformPost: { select: { platform: true } },
        },
      });
      // Re-check: post not claimed elsewhere since the snapshot.
      const claimed = await tx.unifiedVideoLink.findUnique({
        where: { platformPostId: body.platformPostId },
        select: { id: true },
      });
      if (claimed) {
        throw new LinkConflict("This post is already linked to a group");
      }
      // Re-check one-per-platform + max-3.
      if (
        currentLinks.some(
          (l) => l.platformPost.platform === platformPost.platform,
        )
      ) {
        throw new LinkConflict(
          "This group already has a post from that platform — one post per platform",
        );
      }
      if (currentLinks.length >= 3) {
        throw new LinkConflict("A unified video can hold at most 3 posts");
      }
      // All invariants hold — clear any manual-unmatch exclusions between the
      // incoming post and the group's CURRENT members, under the CREATOR's
      // userId (the id the per-creator auto-matcher checks). Runs AFTER the
      // conflict checks so a rejected add never deletes an exclusion.
      if (currentLinks.length > 0) {
        const pairs = currentLinks.map((l) => {
          const [a, b] =
            body.platformPostId < l.platformPostId
              ? [body.platformPostId, l.platformPostId]
              : [l.platformPostId, body.platformPostId];
          return { platformPostIdA: a, platformPostIdB: b };
        });
        await tx.matchExclusion.deleteMany({
          where: { userId: creatorId, OR: pairs },
        });
      }
      return tx.unifiedVideoLink.create({
        data: {
          unifiedVideoId: groupId,
          platformPostId: body.platformPostId,
          manualOverride: true,
        },
      });
    });
  } catch (err) {
    if (err instanceof LinkConflict) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }

  return NextResponse.json(link, { status: 201 });
}
