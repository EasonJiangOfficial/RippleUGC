/**
 * POST /api/brand/pay-cycles/[id]/refresh-views — body { accountId }
 *
 * Brand-triggered, on-demand view refresh for ONE creator account in the
 * brand's pay lens for posts from the last 14 days, so a brand can pull fresh
 * views RIGHT BEFORE snapshotting a
 * pay cycle (owner complaint: "i'm snapshotting it and it's still not updating
 * the views ... 371k on Ripple but 420k on Insta"). The daily worker refresh is
 * the steady-state cadence; this is the manual "refresh now" button.
 *
 * Auth: requireBrandSession. The account must belong to THIS brand's pay lens
 * (on a campaign whose brandId === the caller's brand, not disconnected) — a
 * cross-tenant or personal-account id is a 404 (no existence leak, mirrors the
 * videos/roster lens). The cycle id in the path must also belong to the brand.
 *
 * Serverless-timeout-safe BY CONSTRUCTION: syncs exactly ONE account per call
 * (one feed drain), never the whole roster. The payments-page client iterates
 * accounts one-by-one. Rate-limited 5/hour per account, matching the creator-
 * side POST /api/accounts/[id]/sync guardrail (each sync is a full feed drain).
 */
import { isAxiosError } from "axios";
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { isPfm429, parseRetryAfterMs } from "@/lib/providers/pfm-backoff";
import { syncPostsForAccount } from "@/lib/providers";
import { checkRateLimit } from "@/lib/rate-limit";
import { ensureFreshAccountToken } from "@/lib/token-refresh";
import { createManualRefreshContext } from "@/lib/sync/manual-account-refresh";
import { orgViewRefreshCutoff } from "@/lib/sync/org-view-refresh";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: payCycleId } = await params;

  // Body: { accountId }. A missing/invalid body is a clean 400.
  let accountId: string | null = null;
  try {
    const body = (await req.json()) as { accountId?: unknown };
    if (typeof body?.accountId === "string" && body.accountId.length > 0) {
      accountId = body.accountId;
    }
  } catch {
    accountId = null;
  }
  if (!accountId) {
    return NextResponse.json({ error: "accountId is required" }, { status: 400 });
  }

  // The cycle must belong to the caller's brand (404 on foreign/unknown ids —
  // no existence leak, same guard as the snapshot/roster routes).
  const payCycle = await prisma.payCycle.findUnique({
    where: { id: payCycleId },
    select: { brandId: true, campaignId: true },
  });
  if (!payCycle || payCycle.brandId !== brandId!) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  // The account must be in THIS BRAND's pay lens: attached to a campaign owned
  // by the authenticated brand and currently connected — the SAME brand-wide
  // scope the roster route uses to list these accounts in the first place
  // (`campaign: { brandId }`, see roster/route.ts). It must NOT be scoped to
  // the cycle's own campaignId: pay cycles mint on the brand-owned MASTER
  // campaign (lib/brand-campaign.ts) while creator accounts attach only to
  // creator-owned REPLICA campaigns (attach-wizard-accounts refuses masters),
  // so `campaignId === payCycle.campaignId` could NEVER match and the button
  // 404'd for every real roster account. A creator's personal/no-campaign or
  // another brand's account still never matches → 404 (no cross-tenant sync,
  // no existence leak). The cycle already belongs to the caller's brand
  // (checked above).
  const account = await prisma.connectedAccount.findFirst({
    where: {
      id: accountId,
      campaign: { brandId: brandId! },
      disconnectedAt: null,
    },
  });
  if (!account) {
    return NextResponse.json(
      { error: "Account not found", code: "ACCOUNT_NOT_FOUND" },
      { status: 404 },
    );
  }

  // Spend guardrail: each refresh does a full feed drain (up to ~40 paid PFM
  // GETs / a RapidAPI scrape). Cap 5/hour per account — the same idiom as the
  // creator-side POST /api/accounts/[id]/sync.
  const rl = await checkRateLimit(`brand-refresh-views:${accountId}`, {
    maxRequests: 5,
    windowSec: 60 * 60,
    // Money-adjacent spend guardrail (each refresh = a full paid feed drain):
    // if Redis is unavailable, DENY rather than allow unbounded provider spend.
    failClosed: true,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error:
          "This account was refreshed a few times just now. Try again in a bit.",
      },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const postedSince = orgViewRefreshCutoff();
  try {
    // Direct-provider tokens can be stale (YouTube's expire after 1 hour) —
    // refresh before syncing so the pull actually works. PFM accounts pass
    // through unchanged.
    const freshAccount = await ensureFreshAccountToken(account);
    const result = await syncPostsForAccount(freshAccount, {
      manualContext: createManualRefreshContext(),
      postedSince,
    });

    // Report the freshest viewsSyncedAt stamped by the sync we just ran, so the
    // client can update the roster's "views last refreshed ~X ago" chip without
    // a full roster re-fetch.
    const fresh = await prisma.platformPost.aggregate({
      where: { connectedAccountId: accountId, postedAt: { gte: postedSince } },
      _max: { viewsSyncedAt: true },
    });

    return NextResponse.json({
      updatedPosts: result.synced,
      viewsSyncedAt: fresh._max.viewsSyncedAt
        ? fresh._max.viewsSyncedAt.toISOString()
        : null,
    });
  } catch (err: unknown) {
    console.error(
      `[brand refresh-views] error syncing account ${accountId}:`,
      err,
    );
    // Machine-readable taxonomy so the roster client can tell the operator
    // WHAT happened instead of a generic failure: the prod PFM key 429s
    // constantly, and a provider rate limit is "try again shortly", not
    // "refresh is broken". Pass the upstream Retry-After through (normalized
    // to delta-seconds) when PFM supplied one.
    if (isPfm429(err)) {
      const retryAfterMs = isAxiosError(err)
        ? parseRetryAfterMs(err.response?.headers?.["retry-after"], Date.now())
        : null;
      return NextResponse.json(
        {
          error: "The posting provider is rate-limiting right now. Try again shortly.",
          code: "PROVIDER_RATE_LIMITED",
        },
        {
          status: 429,
          ...(retryAfterMs !== null
            ? { headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } }
            : {}),
        },
      );
    }
    return NextResponse.json(
      { error: "Refresh failed", code: "SYNC_FAILED" },
      { status: 500 },
    );
  }
}
