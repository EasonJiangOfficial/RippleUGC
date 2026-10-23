/**
 * GET /api/dashboard/posting-consistency
 *
 * Returns per-day post counts for the trailing window, plus derived
 * consistency stats (total / current streak / longest streak). Powers
 * the GitHub-style heatmap on the dashboard.
 *
 * Source of truth: PlatformPost — every row is one post that went live
 * on a connected account, regardless of whether RippleUGC scheduled it
 * or the creator posted manually outside the app and we synced it back
 * via the platform's feed API. We join through ConnectedAccount.userId
 * to filter to the current user.
 *
 * Counting semantics (user-requested):
 *   - Active day = a day with ≥1 PlatformPost across any platform.
 *   - Per-day count = number of DISTINCT platforms that fired that day.
 *     Cross-posting one piece of content to IG + TikTok + YouTube
 *     bumps the cell to "3"; posting twice to Instagram on the same
 *     day still counts as 1 for Instagram (so 1 total, not 2).
 *   - Streaks (current / longest) are measured in distinct days — any
 *     active day extends the streak by exactly 1, no matter how many
 *     platforms fired.
 *   - totalPosts = Σ per-day platform counts across the window. This
 *     is the "platform-day" count, not the raw PlatformPost row count —
 *     so multi-posting to the same platform on the same day doesn't
 *     inflate the stat.
 *
 * Date keys are local-server-time YYYY-MM-DD; the client maps to its
 * own week grid. Days with zero posts are returned as `count: 0` so the
 * client doesn't have to fill gaps.
 *
 * `?days=` (optional, additive): the heatmap's week-column count now grows
 * to fill wide viewports (owner: "the entire row is fully filled out"), which
 * on 1440px+/1920px+ cards needs MORE than 365 days of history to avoid
 * padding the extra columns with empty zero-state cells. The client measures
 * its own width and re-requests a wider window only when the fitted column
 * count needs it — omitted (the common case) is byte-identical to the
 * pre-widening 365-day response. Bounded to [WINDOW_DAYS, MAX_WINDOW_DAYS]:
 * missing/non-numeric/out-of-range values all fall back to the 365-day
 * default (`.catch`, same pattern as the `window` param below) rather than
 * clamping to the nearer bound — legitimate callers (the heatmap itself)
 * only ever request a value already inside the range.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveActingUserId } from "@/lib/community";
import { scopeRowAdmission } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import {
  WINDOW_DAYS,
  buildConsistencyResponse,
  type ConsistencyResponse,
} from "@/lib/dashboard/posting-consistency";

/** Hard ceiling on a widened window — ~2 years, keeps the query bounded. */
const MAX_WINDOW_DAYS = 730;
const daysSchema = z.coerce
  .number()
  .int()
  .min(WINDOW_DAYS)
  .max(MAX_WINDOW_DAYS)
  .catch(WINDOW_DAYS);

export async function GET(
  req?: NextRequest,
): Promise<NextResponse<ConsistencyResponse | { error: string }>> {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error as NextResponse<ConsistencyResponse | { error: string }>;

  // `req` is optional (not `?req: NextRequest` — a bare no-arg `GET()` call,
  // e.g. from existing unit tests, must keep working byte-identically) so
  // the widened-window param is read defensively.
  const windowDays = daysSchema.parse(req?.nextUrl?.searchParams.get("days"));

  const since = new Date();
  since.setDate(since.getDate() - windowDays + 1);
  since.setHours(0, 0, 0, 0);

  // Pull every PlatformPost on any of the user's connected accounts in
  // the window. PlatformPost.postedAt is the authoritative "when did
  // this go live on the platform" timestamp — same field used for the
  // dashboard's Recent Activity feed and the Views chart, so the
  // heatmap stays consistent with the rest of the page.
  // `connectedAccount.campaignId` is selected so impersonation scoping (below)
  // can reconcile each post's campaign against the bound org.
  const rows = await prisma.platformPost.findMany({
    where: {
      postedAt: { gte: since },
      connectedAccount: { userId: userId! },
    },
    select: {
      postedAt: true,
      platform: true,
      connectedAccount: { select: { campaignId: true } },
    },
  });

  // Impersonation scope (TENANT-BOUND): under "View as" the heatmap must count
  // ONLY posts whose CAMPAIGN is owned by the bound org (`scopeOrgId`) — a leader
  // viewing member M must never see M's other-brand posting cadence.
  //
  // Posts on a campaignless account follow the SHARED rule
  // (`scopeRowAdmission`): admitted under a COMMUNITY scope, denied under a
  // BRAND one. Dropping them outright is why the impersonated heatmap counted
  // 121 posts and a 17-day best streak where the creator's own showed 253 and 23
  // (owner, 2026-08-24). No-op / byte-identical when not impersonating.
  const admission = impersonating
    ? await scopeRowAdmission(
        scopeOrgId!,
        rows.map((r) => r.connectedAccount.campaignId),
      )
    : null;
  const scopedRows = admission
    ? rows.filter((r) => admission.admits(r.connectedAccount.campaignId))
    : rows;

  const response = buildConsistencyResponse(
    scopedRows.map((r) => ({ postedAt: r.postedAt, platform: r.platform })),
    since,
    new Date(),
    windowDays,
  );

  // ⚠️ NO-STORE, AND THE COMMENT THAT USED TO STAND HERE WAS WRONG.
  //
  // It said `private` "keeps it per-user (cookie-keyed)". It does not. `private`
  // only means "no SHARED cache may store this" — the browser's own cache is
  // keyed by URL (plus the Vary headers), and cookies are not part of that key.
  // This route's URL is identical for every viewer, so a `private, max-age=300`
  // body sat in one browser's cache and was replayed for the NEXT identity that
  // asked: switch View-as between two members inside the 5-minute window and the
  // second one is served the first one's heatmap. Auth is checked per REQUEST;
  // the cache was keyed per URL. Those are not the same key.
  //
  // The polling cost the old header bought back is real but small (one scan per
  // 5 min per session), and it is not worth paying for it with a cross-tenant
  // read. Every other per-user JSON route in this repo is `no-store`; so is this.
  return NextResponse.json(response, {
    headers: { "Cache-Control": "no-store" },
  });
}
