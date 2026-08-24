/**
 * GET /api/posts/[id]/insights
 *
 * Returns Instagram insights (reach, views, likes, comments, saves, shares,
 * total interactions, avg watch time) for a single ScheduledPost's published
 * Instagram target.
 *
 * Auth: requireSession — caller must own the ScheduledPost.
 * Status codes:
 *   200 { insights: MediaInsights }   — success
 *   200 { insights: null }            — not yet published / no IG target / not yet populated
 *   401 unauthorized
 *   404 post not found / no IG target
 *   503 Graph API rate-limited or temporarily unavailable
 */
import { NextResponse } from "next/server";

import { resolveActingUserId } from "@/lib/community";
import {
  scopeRowAdmission,
  connectedAccountScopeWhere,
} from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import {
  fetchMediaInsights,
  type MediaInsights,
} from "@/lib/instagram/insights";
import { holdsPlaceholderToken } from "@/lib/providers/placeholder-token";

type Params = { params: Promise<{ id: string }> };

interface InsightsResponse {
  readonly insights: MediaInsights | null;
  readonly error?: string;
}

export async function GET(_req: Request, { params }: Params): Promise<NextResponse<InsightsResponse>> {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error as NextResponse<InsightsResponse>;

  const { id } = await params;

  // REASSIGNMENT ESCAPE (codex F3-r4): the post's campaign is tenant-scoped
  // below, but the IG target is picked from `targets` and its connectedAccount's
  // accessToken is DECRYPTED and used to call the IG Graph API — returning that
  // account's insights (reach/views/likes/…). If the target's connectedAccount
  // was REASSIGNED to another org's campaign after the post's guard passed, a
  // View-as leader would trigger a call with a foreign token and receive foreign
  // metrics. Embed the scope as a RELATION predicate on the target's
  // connectedAccount so the account's CURRENT campaign is read ATOMICALLY with the
  // target row (no snapshot-set check/use race): a reassigned/detached account is
  // never even selected (→ "No Instagram target" 404, never a decrypt). No-op /
  // byte-identical off-impersonation.
  const accountScopeWhere = impersonating
    ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
    : null;

  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: {
      id: true,
      status: true,
      // Impersonation scoping reconciles the post's campaign against the bound
      // org; never serialized (the response is `{ insights }`).
      campaignId: true,
      targets: {
        where: {
          connectedAccount: {
            platform: "INSTAGRAM",
            disconnectedAt: null,
            ...(accountScopeWhere ?? {}),
          },
        },
        select: {
          platformPostId: true,
          status: true,
          connectedAccount: {
            select: {
              id: true,
              platformUserId: true,
              accessToken: true,
              // Needed to tell a real Graph token from an aggregator PLACEHOLDER.
              provider: true,
            },
          },
        },
      },
    },
  });

  if (!post) {
    return NextResponse.json({ insights: null, error: "Post not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" M may not read IG
  // insights for a post whose campaign is owned by ANOTHER brand M belongs to.
  // Admit iff the post's campaign is owned by the bound org (`scopeOrgId`); a
  // 404 to hide existence, matching this route's not-found style. No-op for self.
  if (impersonating) {
    // Campaignless posts follow the SHARED rule (`scopeRowAdmission`): admitted
    // under a COMMUNITY scope, denied under a BRAND one — the same answer the
    // list surfaces give, so a post the leader can SEE listed never 404s here.
    const admission = await scopeRowAdmission(scopeOrgId!, [post.campaignId]);
    if (!admission.admits(post.campaignId)) {
      return NextResponse.json(
        { insights: null, error: "Post not found" },
        { status: 404 },
      );
    }
  }

  if (post.targets.length === 0) {
    return NextResponse.json(
      { insights: null, error: "No Instagram target on this post" },
      { status: 404 },
    );
  }

  // Pick the first IG target that has actually been published (has a platformPostId)
  const publishedTarget = post.targets.find(
    (t) => !!t.platformPostId && t.status === "PUBLISHED",
  );

  if (!publishedTarget || !publishedTarget.platformPostId) {
    // Not yet published — return 200 with null insights so the client can render
    // a friendly "insights are populating" empty state.
    return NextResponse.json({ insights: null });
  }

  // Look up the PlatformPost to get media type (reels vs feed)
  const platformPost = await prisma.platformPost.findFirst({
    where: {
      connectedAccountId: publishedTarget.connectedAccount.id,
      platformPostId: publishedTarget.platformPostId,
      platform: "INSTAGRAM",
    },
    select: { mediaType: true },
  });

  // Aggregator providers (lib/providers/placeholder-token.ts) store a
  // PLACEHOLDER accessToken, so the Graph call below can only ever 401. The
  // placeholder DECRYPTS FINE, so the catch beneath never fires and the creator
  // was shown "Reconnect this account" — advice that rewrites the same
  // placeholder and can never help. Answer 200 with null insights, the same
  // shape the not-yet-published branch uses.
  if (holdsPlaceholderToken(publishedTarget.connectedAccount.provider)) {
    return NextResponse.json({
      insights: null,
      error:
        "Instagram insights are not available for this account. We publish it " +
        "through a posting service that does not report per post metrics.",
    });
  }

  let decryptedToken: string;
  try {
    decryptedToken = decrypt(publishedTarget.connectedAccount.accessToken);
  } catch {
    return NextResponse.json(
      { insights: null, error: "Could not decrypt access token. Reconnect this account." },
      { status: 500 },
    );
  }

  const insights = await fetchMediaInsights(
    publishedTarget.platformPostId,
    platformPost?.mediaType ?? "VIDEO",
    decryptedToken,
  );

  if (insights === null) {
    return NextResponse.json(
      {
        insights: null,
        error:
          "Instagram Graph API did not return data. You may be rate-limited. Try again in a few minutes.",
      },
      { status: 503 },
    );
  }

  return NextResponse.json({ insights });
}
