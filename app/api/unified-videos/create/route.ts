/**
 * POST /api/unified-videos/create — manually create a unified video group
 * from 2 to 4 platform posts, one per platform (Instagram / TikTok /
 * YouTube / Facebook). A unified group holds at most one post per platform.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";
import {
  isMatchablePlatform,
  unsupportedMatchPlatformMessage,
} from "@/lib/matching/platforms";
import {
  findBrandLockGroupConflict,
  BRAND_LOCKED_OVERRIDE_MESSAGE,
} from "@/lib/override-source";

const schema = z.object({
  // 2 to 4 posts — one per platform (IG / TikTok / YouTube / Facebook).
  // Duplicate ids are rejected so a post can't be linked to itself.
  platformPostIds: z
    .array(z.string().min(1))
    .min(2)
    .max(4)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Duplicate platform post ids",
    }),
});

/** Thrown inside the create transaction to surface a 409 to the caller. */
class ConflictError extends Error {}

/**
 * Thrown inside the create transaction to surface a 403 to the caller when the
 * new group would erase a brand-set payout (money-safety, override attribution
 * round 4). Distinct from ConflictError so the catch maps it to 403, not 409.
 */
class BrandLockedGroupError extends Error {}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { allowed } = await checkRateLimit(`create-match:${userId}`, {
    maxRequests: 10,
    windowSec: 60,
  });
  if (!allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429 }
    );
  }

  // Parse + validate the body. Bad input → 400, never an uncaught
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

  // Fetch all requested platform posts with ownership info
  const posts = await prisma.platformPost.findMany({
    where: { id: { in: body.platformPostIds } },
    include: {
      connectedAccount: { select: { userId: true, campaignId: true } },
      unifiedVideoLink: { select: { id: true } },
    },
  });

  // Verify every requested post exists
  if (posts.length !== body.platformPostIds.length) {
    return NextResponse.json(
      { error: "One or more platform posts not found" },
      { status: 404 }
    );
  }

  // Verify every post belongs to the user
  for (const post of posts) {
    if (post.connectedAccount.userId !== userId) {
      return NextResponse.json(
        { error: "Platform post not found" },
        { status: 404 }
      );
    }
  }

  // Matching spans the four matchable platforms ("max 4 posts, one per
  // platform"). A post on any future non-matchable Platform enum value is
  // rejected with an explicit 400 instead of silently widening the group
  // invariant — the UI only offers the matchable platforms, but the API is
  // the contract. Runs AFTER the ownership 404s so it never leaks a foreign
  // post's existence, and BEFORE the shape checks so the error names the
  // real problem (the platform), not a side effect of it.
  const unsupported = posts.find((p) => !isMatchablePlatform(p.platform));
  if (unsupported) {
    return NextResponse.json(
      { error: unsupportedMatchPlatformMessage(unsupported.platform) },
      { status: 400 }
    );
  }

  // A unified group holds at most one post per platform — every post in the
  // request must be on a distinct platform (IG / TikTok / YouTube / FB).
  const platforms = new Set(posts.map((p) => p.platform));
  if (platforms.size !== posts.length) {
    return NextResponse.json(
      { error: "Each post must be from a different platform" },
      { status: 400 }
    );
  }

  // Verify none is already linked to a unified group
  for (const post of posts) {
    if (post.unifiedVideoLink) {
      return NextResponse.json(
        { error: "One or more posts are already linked to a group" },
        { status: 409 }
      );
    }
  }

  // Same-campaign rule. A UnifiedVideo only ever holds posts from ONE
  // campaign — finances/route.ts resolves the whole group's campaign from
  // posts[0] and applies one campaign's pay rate to every member. Without
  // this check the manual-create path could co-group cross-campaign posts
  // (the auto-matchers in match.ts / caption-match.ts / link-scheduled.ts
  // all enforce it). A null campaignId never groups.
  const campaignIds = new Set(
    posts.map((p) => p.connectedAccount.campaignId),
  );
  if (campaignIds.has(null)) {
    return NextResponse.json(
      {
        error:
          "Posts without a campaign can't be grouped. Assign the account to a campaign first.",
      },
      { status: 409 }
    );
  }
  if (campaignIds.size !== 1) {
    return NextResponse.json(
      {
        error:
          "All posts must belong to the same campaign: a unified video can only hold posts from one campaign.",
      },
      { status: 409 }
    );
  }

  // Build the canonically-sorted pairs for every post combination in the
  // request. MatchExclusion rows for these pairs (written by a previous
  // manual unmatch) are CLEARED below: a deliberate manual match overrides
  // a prior unmatch decision — the user explicitly changed their mind. The
  // exclusion only ever existed to stop the AUTO-matchers from re-linking;
  // it must never block an explicit manual action.
  const requestedPairs: { a: string; b: string }[] = [];
  for (let i = 0; i < posts.length; i++) {
    for (let j = i + 1; j < posts.length; j++) {
      const [a, b] =
        posts[i].id < posts[j].id
          ? [posts[i].id, posts[j].id]
          : [posts[j].id, posts[i].id];
      requestedPairs.push({ a, b });
    }
  }

  // Create the unified video with all links in a transaction. The post set
  // is re-verified inside the transaction so a concurrent link/match that
  // claims one of these posts between the checks above and the write can't
  // produce a post in two groups (UnifiedVideoLink.platformPostId is @unique
  // — a concurrent claim would otherwise surface as an opaque 500).
  let group;
  try {
    group = await prisma.$transaction(async (tx) => {
      // Lock the candidate rows (sorted — stable order avoids deadlocks with
      // a concurrent create over an overlapping set) so the flag propagation
      // below serializes with the brand mark-irrelevant route, whose
      // updateMany takes these same row locks. Without the lock, a mark
      // could commit between the flag read and the group insert, leaving a
      // mixed group. Mirrors the brand create route's locked re-check.
      await tx.$queryRaw`
        SELECT "id" FROM "PlatformPost"
        WHERE "id" = ANY(${[...body.platformPostIds].sort()}) ORDER BY "id" FOR UPDATE
      `;
      const claimed = await tx.unifiedVideoLink.findMany({
        where: { platformPostId: { in: body.platformPostIds } },
        select: { id: true },
      });
      if (claimed.length > 0) {
        throw new ConflictError(
          "One or more posts are already linked to a group",
        );
      }
      // MONEY-SAFETY (override attribution round 4): re-read the members' pay
      // flags UNDER the row lock and refuse to form a group that would erase a
      // brand-set payout. Group pay is `.some()`, so grouping a brand-locked
      // video with a dirty sibling (irrelevant / excluded / self-override) —
      // or letting the irrelevant-spread below stamp the brand-locked row —
      // silently zeroes or shadows the amount the brand decided. The re-read
      // (not the pre-transaction `posts` snapshot) closes the TOCTOU with a
      // concurrent brand override/mark, which serializes on this same lock.
      const memberFlags = await tx.platformPost.findMany({
        where: { id: { in: body.platformPostIds } },
        select: {
          manualEarningsOverride: true,
          overrideSource: true,
          // Distinguish distinct brand decisions from replicas of one.
          overrideReason: true,
          markedIrrelevantAt: true,
          excludeFromEarnings: true,
        },
      });
      if (findBrandLockGroupConflict(memberFlags)) {
        throw new BrandLockedGroupError(BRAND_LOCKED_OVERRIDE_MESSAGE);
      }
      // Clear any manual-unmatch exclusions between the posts being grouped.
      // The user is now deliberately matching them, which supersedes any
      // earlier unmatch — leaving the rows would let the auto-matchers keep
      // treating this (now manually-grouped) pair as "must stay apart".
      if (requestedPairs.length > 0) {
        await tx.matchExclusion.deleteMany({
          where: {
            userId: userId!,
            OR: requestedPairs.map((p) => ({
              platformPostIdA: p.a,
              platformPostIdB: p.b,
            })),
          },
        });
      }
      const created = await tx.unifiedVideo.create({
        data: {
          userId,
          links: {
            create: posts.map((post) => ({
              platformPostId: post.id,
              manualOverride: true,
            })),
          },
        },
        include: { links: true },
      });
      // "Mark Irrelevant" propagation (brand lens): the flag is group-wide —
      // if ANY of the grouped posts is flagged, the whole new group must be
      // flagged, or its unflagged platforms keep counting in brand-scoped
      // stats (mixed group). Creators can't SEE the flag, so unlike the brand
      // matching routes (which 400 — the brand can undo first) we never block
      // here: the clean members inherit the flag. The ORIGINAL stamp
      // (earliest at/by) is preserved as the audit source.
      const earliestFlag = await tx.platformPost.findFirst({
        where: {
          id: { in: body.platformPostIds },
          markedIrrelevantAt: { not: null },
        },
        select: { markedIrrelevantAt: true, markedIrrelevantBy: true },
        orderBy: { markedIrrelevantAt: "asc" },
      });
      if (earliestFlag) {
        await tx.platformPost.updateMany({
          where: {
            id: { in: body.platformPostIds },
            markedIrrelevantAt: null,
          },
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
    if (err instanceof ConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }

  return NextResponse.json(group, { status: 201 });
}
