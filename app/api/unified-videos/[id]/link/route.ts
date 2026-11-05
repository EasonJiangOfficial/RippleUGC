/**
 * POST /api/unified-videos/[id]/link — manually link a PlatformPost to a group
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  isMatchablePlatform,
  unsupportedMatchPlatformMessage,
} from "@/lib/matching/platforms";
import { fitsOneDeal } from "@/lib/matching/deal-rule";
import {
  findBrandLockGroupConflict,
  BRAND_LOCKED_OVERRIDE_MESSAGE,
} from "@/lib/override-source";

const schema = z.object({
  platformPostId: z.string().min(1),
});

/** Thrown inside the link transaction to surface a 409 to the caller. */
class LinkConflict extends Error {}

const DIFFERENT_DEAL_MESSAGE =
  "This post belongs to a different UGC deal than the group: a unified video can only hold posts from one UGC deal.";

/** Thrown when the group vanished (dissolved) before the lock — a 404. */
class GroupGone extends Error {}

/**
 * Thrown inside the link transaction to surface a 403 when the resulting group
 * would erase a brand-set payout (money-safety, override attribution round 4).
 */
class BrandLockedGroupError extends Error {}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Parse + validate the body — bad input → 400, never an uncaught
  // ZodError (which would surface as a 500 with a stack trace).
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
      { status: 400 }
    );
  }
  const body = parsed.data;

  // Verify the unified video belongs to the user and load its current
  // links (we need their platforms to enforce the one-per-platform cap,
  // and their deal to enforce the one-deal rule).
  const uv = await prisma.unifiedVideo.findUnique({
    where: { id },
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
  if (!uv || uv.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Verify the PlatformPost belongs to the user
  const platformPost = await prisma.platformPost.findUnique({
    where: { id: body.platformPostId },
    include: {
      connectedAccount: { select: { userId: true, campaignId: true } },
    },
  });
  if (!platformPost || platformPost.connectedAccount.userId !== userId) {
    return NextResponse.json(
      { error: "Platform post not found" },
      { status: 404 }
    );
  }

  // Matching spans the four matchable platforms (IG / TikTok / YouTube /
  // Facebook) — a post on any future non-matchable Platform enum value is
  // rejected with an explicit 400 instead of silently joining a group. Runs
  // AFTER the ownership 404 so it never leaks a foreign post's existence.
  if (!isMatchablePlatform(platformPost.platform)) {
    return NextResponse.json(
      { error: unsupportedMatchPlatformMessage(platformPost.platform) },
      { status: 400 }
    );
  }

  // One-deal rule (cross-feature P0-2; lib/matching/deal-rule.ts, the same
  // rule every auto-matcher uses). A group never spans two DIFFERENT UGC
  // deals: every earnings surface pays a group once, on its best copy's deal,
  // so a second deal would lose that video. A post on no deal fits any deal
  // and no deal — a no-deal copy never reaches pay. Checked against EVERY
  // member (a group's first link can be a no-deal post), and again under the
  // group lock below.
  const incomingCampaignId = platformPost.connectedAccount.campaignId;
  if (
    !fitsOneDeal([
      incomingCampaignId,
      ...uv.links.map((l) => l.platformPost.connectedAccount.campaignId),
    ])
  ) {
    return NextResponse.json(
      { error: DIFFERENT_DEAL_MESSAGE },
      { status: 409 },
    );
  }

  // Check if already linked somewhere
  const existingLink = await prisma.unifiedVideoLink.findUnique({
    where: { platformPostId: body.platformPostId },
  });
  if (existingLink) {
    return NextResponse.json(
      { error: "This post is already linked to a group" },
      { status: 409 }
    );
  }

  // A unified group holds at most one post per platform — reject a post
  // whose platform is already represented in the group, and reject a 5th
  // post (only IG + TikTok + YouTube + Facebook can ever co-exist).
  const existingPlatforms = new Set(
    uv.links.map((l) => l.platformPost.platform)
  );
  if (existingPlatforms.has(platformPost.platform)) {
    return NextResponse.json(
      {
        error:
          "This group already has a post from that platform. One post per platform",
      },
      { status: 409 }
    );
  }
  if (uv.links.length >= 4) {
    return NextResponse.json(
      { error: "A unified video can hold at most 4 posts" },
      { status: 409 }
    );
  }

  // Re-verify the group invariants INSIDE a transaction and insert the
  // link atomically. The checks above produce friendly 4xx errors, but
  // they read a snapshot — a concurrent unmatch (writes an exclusion +
  // possibly dissolves the group) or another link request can invalidate
  // them between the read and the insert. Re-checking inside the same
  // transaction makes the link a no-go the moment any invariant breaks.
  let link;
  try {
    link = await prisma.$transaction(async (tx) => {
      // F3c money-safety: lock the INCOMING post row FIRST (canonical PP→UV
      // order, matching updateGroupUnderLock / post-payment). This serializes
      // this add against a concurrent creator exclude / override / mark on the
      // SAME post (post-payment, /irrelevant), which also takes that row's
      // FOR UPDATE lock. Without it, the member re-read below could observe the
      // incoming post CLEAN while that exclude commits in the gap, leaving a
      // BRAND member beside a now-excluded one → the group pays $0.
      await tx.$queryRaw`
        SELECT "id" FROM "PlatformPost" WHERE "id" = ${body.platformPostId} FOR UPDATE
      `;
      // Serialize against concurrent adds AND the brand mark-irrelevant
      // route (which takes this same lock before its flag sweep): without
      // it, a mark could read the member list, then this link commits,
      // leaving the new post unflagged inside a flagged group. Same
      // SELECT ... FOR UPDATE the brand add-link route holds.
      const lockedGroup = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${id} FOR UPDATE
      `;
      // Dissolved by a concurrent unmatch while we waited — gone is gone.
      if (lockedGroup.length === 0) {
        throw new GroupGone("Not found");
      }
      const currentLinks = await tx.unifiedVideoLink.findMany({
        where: { unifiedVideoId: id },
        select: {
          platformPostId: true,
          platformPost: {
            select: {
              platform: true,
              connectedAccount: { select: { campaignId: true } },
            },
          },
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
      // Re-check the one-deal rule on the members AS THEY ARE under the lock:
      // "no deal fits any deal" is not transitive, so two concurrent adds of
      // a deal-A and a deal-B post into a no-deal group would each pass the
      // pre-read above.
      if (
        !fitsOneDeal([
          incomingCampaignId,
          ...currentLinks.map((l) => l.platformPost.connectedAccount.campaignId),
        ])
      ) {
        throw new LinkConflict(DIFFERENT_DEAL_MESSAGE);
      }
      // MONEY-SAFETY (override attribution round 4 + F3c): re-read the resulting
      // group's pay flags UNDER the locks and refuse to add a member if the group
      // would then contain a brand-locked payout alongside a dirty sibling
      // (irrelevant / excluded / self-override) or two distinct brand decisions.
      // Group pay is `.some()`, so otherwise the link — or the irrelevant-spread
      // below — silently zeroes or shadows the amount the brand set.
      //
      // The CURRENT members are re-read under the group lock (which serializes
      // brand override/mark writes on them). The INCOMING post is re-read as its
      // OWN unit FRESH under the incoming-post row lock taken above — the
      // pre-transaction `platformPost` snapshot is NOT trusted, so a concurrent
      // exclude/override/mark on the incoming post committed in the pre-read gap
      // is reflected here and blocks the add.
      const flagSelect = {
        manualEarningsOverride: true,
        overrideSource: true,
        // Distinguish distinct brand decisions from replicas of one.
        overrideReason: true,
        markedIrrelevantAt: true,
        excludeFromEarnings: true,
      } as const;
      const memberFlags =
        currentLinks.length === 0
          ? []
          : await tx.platformPost.findMany({
              where: { id: { in: currentLinks.map((l) => l.platformPostId) } },
              select: flagSelect,
            });
      const [incomingFreshRow] = await tx.platformPost.findMany({
        where: { id: { in: [body.platformPostId] } },
        select: flagSelect,
      });
      const incomingFlags = incomingFreshRow ?? null;
      if (
        findBrandLockGroupConflict([
          ...(incomingFlags ? [incomingFlags] : []),
          ...memberFlags,
        ])
      ) {
        throw new BrandLockedGroupError(BRAND_LOCKED_OVERRIDE_MESSAGE);
      }
      // All invariants hold — clear any manual-unmatch exclusions between the
      // incoming post and the group's CURRENT members. Adding the post
      // manually is a deliberate decision that supersedes a prior unmatch —
      // leaving the rows would let the auto-matchers keep treating this
      // now-grouped pair as "must stay apart". The exclusion check only ever
      // belonged on the auto-matchers, never on an explicit manual action.
      // This runs AFTER the conflict checks so a rejected add never deletes
      // an exclusion (and on a real Prisma tx a later throw rolls it back
      // anyway). Pairs are canonically sorted.
      if (currentLinks.length > 0) {
        const pairs = currentLinks.map((l) => {
          const [a, b] =
            body.platformPostId < l.platformPostId
              ? [body.platformPostId, l.platformPostId]
              : [l.platformPostId, body.platformPostId];
          return { platformPostIdA: a, platformPostIdB: b };
        });
        await tx.matchExclusion.deleteMany({
          where: { userId: userId!, OR: pairs },
        });
      }
      const created = await tx.unifiedVideoLink.create({
        data: {
          unifiedVideoId: id,
          platformPostId: body.platformPostId,
          manualOverride: true,
        },
      });
      // "Mark Irrelevant" propagation (brand lens): the flag is group-wide —
      // if the incoming post OR any current member is flagged, the WHOLE
      // resulting group must end up flagged, or its unflagged platforms keep
      // counting in brand-scoped stats (mixed group). Creators can't SEE the
      // flag, so unlike the brand matching routes (which 400 — the brand can
      // undo first) we never block here: the newcomer inherits the group's
      // state (or spreads its own). The ORIGINAL stamp (earliest at/by) is
      // preserved as the audit source.
      const groupIds = [
        body.platformPostId,
        ...currentLinks.map((l) => l.platformPostId),
      ];
      const earliestFlag = await tx.platformPost.findFirst({
        where: { id: { in: groupIds }, markedIrrelevantAt: { not: null } },
        select: { markedIrrelevantAt: true, markedIrrelevantBy: true },
        orderBy: { markedIrrelevantAt: "asc" },
      });
      if (earliestFlag) {
        await tx.platformPost.updateMany({
          where: { id: { in: groupIds }, markedIrrelevantAt: null },
          data: {
            markedIrrelevantAt: earliestFlag.markedIrrelevantAt,
            markedIrrelevantBy: earliestFlag.markedIrrelevantBy,
          },
        });
      }
      return created;
    });
  } catch (err) {
    if (err instanceof BrandLockedGroupError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof LinkConflict) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof GroupGone) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw err;
  }

  return NextResponse.json(link, { status: 201 });
}
