/**
 * POST /api/brand/creators/[id]/matching/[groupId]/link — brand adds one of a
 * creator's posts to an existing UnifiedVideo group (fills a missing-platform
 * slot in the match panel).
 *
 * Brand-side mirror of POST /api/unified-videos/[id]/link with BRAND authz:
 *  - requireBrandSession (owner or team manager);
 *  - the creator must be a member of the brand's program;
 *  - the GROUP must be the creator's and every current member must be on the
 *    brand's campaigns (fail closed — a corrupted cross-brand group is
 *    treated as not-found rather than widened);
 *  - the INCOMING post must belong to the creator's accounts on the brand's
 *    campaigns (404 otherwise, no existence leak).
 *
 * Because both the group and the incoming post are pinned to the brand,
 * the same-brand invariant holds by construction. The
 * group-shape invariants mirror the creator route: one post per platform,
 * max 4, re-verified INSIDE the transaction (concurrent unmatch/link safe),
 * 409 on conflicts. Exclusions between the incoming post and the group's
 * current members are deleted under the CREATOR's userId — a deliberate
 * manual add supersedes a prior unmatch. The link is manualOverride=true.
 *
 * Race safety: the in-tx re-checks alone are NOT serialized under READ
 * COMMITTED (two concurrent adds could both pass them and produce a 5-post
 * or duplicate-platform group), so the transaction first takes a row-level
 * lock on the UnifiedVideo (SELECT ... FOR UPDATE). Concurrent adds to the
 * SAME group queue behind the lock and the loser's re-checks see the
 * winner's committed link → 409. A group dissolved while waiting for the
 * lock surfaces as 404. A claim race against the CREATE route (which holds
 * no group lock) is settled by the UnifiedVideoLink.platformPostId unique
 * constraint — its P2002 is mapped to the same 409, never a 500.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { guardBrandMatchingCreator } from "../../_guard";
import { isUniqueConstraintViolation } from "../../_prisma-errors";
import {
  isMatchablePlatform,
  unsupportedMatchPlatformMessage,
} from "@/lib/matching/platforms";

const schema = z.object({
  platformPostId: z.string().min(1),
});

/** Thrown inside the link transaction to surface a 409 to the caller. */
class LinkConflict extends Error {}

/** Thrown when the group vanished (dissolved) before the lock — a 404. */
class GroupGone extends Error {}

/** Thrown when a flag landed under the lock (concurrent mark) — a 400. */
class FlaggedConflict extends Error {}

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
  // current member must live on the brand's campaigns.
  const uv = await prisma.unifiedVideo.findUnique({
    where: { id: groupId },
    include: {
      links: {
        include: {
          platformPost: {
            select: {
              platform: true,
              markedIrrelevantAt: true,
              connectedAccount: {
                select: {
                  campaignId: true,
                  campaign: { select: { brandId: true } },
                },
              },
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
      (l) => l.platformPost.connectedAccount.campaign?.brandId !== guard.brandId,
    )
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // The incoming post must be the creator's AND on the brand's campaigns.
  const platformPost = await prisma.platformPost.findUnique({
    where: { id: body.platformPostId },
    include: {
      connectedAccount: {
        select: {
          userId: true,
          campaignId: true,
          campaign: { select: { brandId: true } },
        },
      },
    },
  });
  if (
    !platformPost ||
    platformPost.connectedAccount.userId !== creatorId ||
    platformPost.connectedAccount.campaign?.brandId !== guard.brandId
  ) {
    return NextResponse.json(
      { error: "Platform post not found" },
      { status: 404 },
    );
  }

  // Matching spans the four matchable platforms (IG / TikTok / YouTube /
  // Facebook) — a post on any future non-matchable Platform enum value is
  // rejected with an explicit 400 instead of silently joining a group. Runs
  // AFTER the ownership 404 so it never leaks a foreign post's existence.
  if (!isMatchablePlatform(platformPost.platform)) {
    return NextResponse.json(
      { error: unsupportedMatchPlatformMessage(platformPost.platform) },
      { status: 400 },
    );
  }

  // "Mark Irrelevant" (brand lens): a disowned post can't be pulled into an
  // EXISTING group either — same guard (and error shape) as the create route.
  // Letting it join would flag-orphan its new siblings: the irrelevant flag
  // propagates per-group at toggle time, so an already-flagged post slipping
  // in leaves the rest of the group unflagged and their views still counting
  // in brand-scoped stats. Runs AFTER the ownership 404 so it never leaks a
  // foreign post's existence.
  if (platformPost.markedIrrelevantAt != null) {
    return NextResponse.json(
      {
        error:
          "One or more posts are marked irrelevant. Undo the flag before matching",
      },
      { status: 400 },
    );
  }

  // …and the mirror image: a RELEVANT post can't join a group that already
  // has flagged members. The flag propagates per-group at toggle time, so a
  // clean post slipping into a disowned group would create a MIXED group —
  // its unflagged platforms' views would keep counting in brand-scoped stats
  // while the group is conceptually irrelevant. Same error shape as above.
  if (uv.links.some((l) => l.platformPost.markedIrrelevantAt != null)) {
    return NextResponse.json(
      {
        error:
          "One or more posts are marked irrelevant. Undo the flag before matching",
      },
      { status: 400 },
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
          "This group already has a post from that platform. One post per platform",
      },
      { status: 409 },
    );
  }
  if (uv.links.length >= 4) {
    return NextResponse.json(
      { error: "A unified video can hold at most 4 posts" },
      { status: 409 },
    );
  }

  // Re-verify the group invariants INSIDE a transaction and insert the link
  // atomically — a concurrent unmatch or another link request can invalidate
  // the snapshot reads above between the read and the insert.
  let link;
  try {
    link = await prisma.$transaction(async (tx) => {
      // Serialize concurrent adds to this group: take a row-level lock on
      // the UnifiedVideo BEFORE the invariant re-checks. Without it, two
      // concurrent adds under READ COMMITTED can both pass the re-checks and
      // commit a >4 or duplicate-platform group. The second add blocks here
      // until the first commits, then its re-checks see the new link → 409.
      const lockedGroup = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${groupId} FOR UPDATE
      `;
      // Dissolved by a concurrent unmatch while we waited — gone is gone.
      if (lockedGroup.length === 0) {
        throw new GroupGone("Not found");
      }
      const currentLinks = await tx.unifiedVideoLink.findMany({
        where: { unifiedVideoId: groupId },
        select: {
          platformPostId: true,
          platformPost: { select: { platform: true } },
        },
      });
      // Re-check the irrelevant flags UNDER THE LOCK — the pre-checks above
      // run before this transaction, so a concurrent mark-irrelevant (which
      // takes this same group lock before propagating) can land in between.
      // Both the incoming post and every current member must be unflagged.
      const flagged = await tx.platformPost.findMany({
        where: {
          id: {
            in: [
              body.platformPostId,
              ...currentLinks.map((l) => l.platformPostId),
            ],
          },
          markedIrrelevantAt: { not: null },
        },
        select: { id: true },
      });
      if (flagged.length > 0) {
        throw new FlaggedConflict(
          "One or more posts are marked irrelevant. Undo the flag before matching",
        );
      }
      // Re-check: post not claimed elsewhere since the snapshot.
      const claimed = await tx.unifiedVideoLink.findUnique({
        where: { platformPostId: body.platformPostId },
        select: { id: true },
      });
      if (claimed) {
        throw new LinkConflict("This post is already linked to a group");
      }
      // Re-check one-per-platform + max-4.
      if (
        currentLinks.some(
          (l) => l.platformPost.platform === platformPost.platform,
        )
      ) {
        throw new LinkConflict(
          "This group already has a post from that platform. One post per platform",
        );
      }
      if (currentLinks.length >= 4) {
        throw new LinkConflict("A unified video can hold at most 4 posts");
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
    if (err instanceof FlaggedConflict) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof GroupGone) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    // A lost race on the platformPostId unique constraint (e.g. against the
    // create route, which doesn't hold this group's lock) is the SAME
    // conflict the in-tx re-check reports — 409, never an opaque 500.
    if (isUniqueConstraintViolation(err)) {
      return NextResponse.json(
        { error: "This post is already linked to a group" },
        { status: 409 },
      );
    }
    throw err;
  }

  return NextResponse.json(link, { status: 201 });
}
