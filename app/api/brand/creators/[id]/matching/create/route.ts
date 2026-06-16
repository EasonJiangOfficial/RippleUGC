/**
 * POST /api/brand/creators/[id]/matching/create — brand manually groups 2 to
 * 4 of a creator's platform posts into one UnifiedVideo (one per platform).
 *
 * Brand-side mirror of POST /api/unified-videos/create with BRAND authz:
 *  - caller must be the brand owner or a team manager (requireBrandSession);
 *  - the target creator must be a current member of the brand's program;
 *  - EVERY post must belong to that creator's accounts on THIS brand's
 *    campaigns (404 otherwise — a post on the creator's own non-brand campaign
 *    is rejected exactly like a nonexistent one, no existence leak).
 *
 * Because every post is required to be on the same brand's campaigns, the
 * same-brand group invariant holds by construction (and null campaignIds
 * can never group). The remaining invariants mirror the creator route: 2-4
 * posts, one per platform, none already linked, transactional re-claim check
 * (409 on concurrent claims, never an opaque 500).
 *
 * Ownership: the created UnifiedVideo belongs to the CREATOR (userId =
 * creator's id) — groups are creator-owned data the brand merely manages.
 * Conflicting MatchExclusion rows are deleted under the CREATOR's userId, the
 * id the per-creator auto-matcher checks (see _guard.ts ownership note): a
 * deliberate brand match supersedes a prior unmatch, exactly like the creator
 * route. Links are created with manualOverride=true so auto-matchers never
 * touch them.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";
import { guardBrandMatchingCreator } from "../_guard";
import { isUniqueConstraintViolation } from "../_prisma-errors";
import {
  isMatchablePlatform,
  unsupportedMatchPlatformMessage,
} from "@/lib/matching/platforms";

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

/** Thrown when a flag landed under the lock (concurrent mark) — a 400. */
class FlaggedError extends Error {}

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;

  // Rate-limit per CALLER (the brand-side user), mirroring the creator
  // route's 10/min — a runaway client can't hammer group creation.
  const { allowed } = await checkRateLimit(`brand-create-match:${userId}`, {
    maxRequests: 10,
    windowSec: 60,
  });
  if (!allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id: creatorId } = await params;
  const guard = await guardBrandMatchingCreator(brandId!, creatorId);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  // Parse + validate the body. Bad input → 400, never an uncaught ZodError.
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

  // Fetch all requested platform posts with ownership info.
  const posts = await prisma.platformPost.findMany({
    where: { id: { in: body.platformPostIds } },
    include: {
      connectedAccount: {
        select: {
          userId: true,
          campaignId: true,
          campaign: { select: { brandId: true } },
        },
      },
      unifiedVideoLink: { select: { id: true } },
    },
  });

  if (posts.length !== body.platformPostIds.length) {
    return NextResponse.json(
      { error: "One or more platform posts not found" },
      { status: 404 },
    );
  }

  // Every post must belong to THE target creator AND live on THIS brand's
  // campaigns. Both failures are a 404 "not found" — a brand probing post ids
  // can't tell a foreign post from a nonexistent one. This also implies the
  // same-campaign invariant (all posts on one non-null campaign).
  for (const post of posts) {
    if (
      post.connectedAccount.userId !== creatorId ||
      post.connectedAccount.campaign?.brandId !== guard.brandId
    ) {
      return NextResponse.json(
        { error: "Platform post not found" },
        { status: 404 },
      );
    }
  }

  // Matching spans the four matchable platforms ("max 4 posts, one per
  // platform"). A post on any future non-matchable Platform enum value is
  // rejected with an explicit 400 instead of silently widening the group
  // invariant — the UI only offers the matchable platforms, but the API is
  // the contract. Runs AFTER the ownership 404s so it never leaks a foreign
  // post's existence.
  const unsupported = posts.find((p) => !isMatchablePlatform(p.platform));
  if (unsupported) {
    return NextResponse.json(
      { error: unsupportedMatchPlatformMessage(unsupported.platform) },
      { status: 400 },
    );
  }

  // "Mark Irrelevant" (brand lens): a disowned post can't be pulled into a
  // NEW manual match — the brand just removed it from its stats, silently
  // re-matching it would be inconsistent UX. (Existing UnifiedVideo groups
  // keep their links — the flag is NOT an unmatch.) Runs AFTER the ownership
  // 404s so it never leaks a foreign post's existence.
  const irrelevant = posts.find((p) => p.markedIrrelevantAt != null);
  if (irrelevant) {
    return NextResponse.json(
      {
        error:
          "One or more posts are marked irrelevant. Undo the flag before matching",
      },
      { status: 400 },
    );
  }

  // A unified group holds at most one post per platform.
  const platforms = new Set(posts.map((p) => p.platform));
  if (platforms.size !== posts.length) {
    return NextResponse.json(
      { error: "Each post must be from a different platform" },
      { status: 400 },
    );
  }

  // Verify none is already linked to a unified group.
  for (const post of posts) {
    if (post.unifiedVideoLink) {
      return NextResponse.json(
        { error: "One or more posts are already linked to a group" },
        { status: 409 },
      );
    }
  }

  // Canonically-sorted pairs for every post combination — the exclusion rows
  // to clear (a deliberate brand match supersedes a prior unmatch decision).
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

  // Create the group in a transaction with an in-tx re-claim check — a
  // concurrent link/match that claims one of these posts between the checks
  // above and the write surfaces as a 409, not an opaque unique-constraint 500.
  //
  // Race safety: unlike the add-link route there is no existing group row to
  // SELECT ... FOR UPDATE — the group is born here, its 2-4 posts are
  // validated upfront (one per platform, max 4 by schema), so the only
  // contended resource is the post claim itself. That race is settled by the
  // UnifiedVideoLink.platformPostId unique constraint: the in-tx re-check
  // catches stragglers that committed BEFORE this transaction started, and a
  // race lost AFTER it (concurrent claim commits between the re-check and
  // the insert) trips P2002, which the catch below maps to the same 409.
  let group;
  try {
    group = await prisma.$transaction(async (tx) => {
      // Lock the candidate rows (sorted — stable order avoids deadlocks with
      // a concurrent create over an overlapping set) and re-check the
      // irrelevant flags UNDER the lock: the pre-check above runs before this
      // transaction, and a concurrent mark-irrelevant takes these same row
      // locks via its updateMany — so whichever side commits first, the other
      // sees it (flagged → 400 here; created → the mark re-resolves the new
      // group and flags every member).
      const lockedIds = [...body.platformPostIds].sort();
      const lockedRows = await tx.$queryRaw<
        { id: string; markedIrrelevantAt: Date | null }[]
      >`
        SELECT "id", "markedIrrelevantAt" FROM "PlatformPost"
        WHERE "id" = ANY(${lockedIds}) ORDER BY "id" FOR UPDATE
      `;
      if (lockedRows.some((r) => r.markedIrrelevantAt != null)) {
        throw new FlaggedError(
          "One or more posts are marked irrelevant. Undo the flag before matching",
        );
      }
      const claimed = await tx.unifiedVideoLink.findMany({
        where: { platformPostId: { in: body.platformPostIds } },
        select: { id: true },
      });
      if (claimed.length > 0) {
        throw new ConflictError(
          "One or more posts are already linked to a group",
        );
      }
      // Exclusions live under the CREATOR's userId — the id the per-creator
      // auto-matcher checks. Deleting them here mirrors the creator route.
      if (requestedPairs.length > 0) {
        await tx.matchExclusion.deleteMany({
          where: {
            userId: creatorId,
            OR: requestedPairs.map((p) => ({
              platformPostIdA: p.a,
              platformPostIdB: p.b,
            })),
          },
        });
      }
      return tx.unifiedVideo.create({
        data: {
          // The group is the CREATOR's data — never the brand's.
          userId: creatorId,
          links: {
            create: posts.map((post) => ({
              platformPostId: post.id,
              manualOverride: true,
            })),
          },
        },
        include: { links: true },
      });
    });
  } catch (err) {
    if (err instanceof ConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof FlaggedError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    // Lost race on UnifiedVideoLink.platformPostId AFTER the in-tx re-check:
    // the unique constraint is the final arbiter — surface the promised 409,
    // never an uncaught P2002 500.
    if (isUniqueConstraintViolation(err)) {
      return NextResponse.json(
        { error: "One or more posts are already linked to a group" },
        { status: 409 },
      );
    }
    throw err;
  }

  return NextResponse.json(group, { status: 201 });
}
