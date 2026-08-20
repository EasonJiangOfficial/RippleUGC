/**
 * GET /api/oauth/outstand/callback
 *
 * Outstand finishes the platform auth then redirects the browser here with
 * `?success=true&account_id=…&network_unique_id=…&username=…`, or `?error=…`.
 *
 * Identity: the row is ALWAYS written for the `requireSession()` user. The
 * signed single-use state cookie (lib/oauth-outstand.ts) supplies the network
 * and campaign and must name that same user; it is deleted on EVERY terminal
 * branch, so replaying an identical callback URL finds no cookie and is
 * refused. Nothing in the query can redirect the write to another creator.
 *
 * Row shape matches lib/providers/pfm-reconcile.ts so the rest of the app reads
 * an Outstand account exactly as it reads a Post-For-Me one:
 *   platformUserId    ← network_unique_id  (the platform's own user id)
 *   providerAccountId ← account_id         (the provider's handle, for publish)
 * The `@@unique([userId, platform, platformUserId])` key makes a reconnect an
 * UPDATE of the same row, never a duplicate — but ONLY within one provider.
 * Post for Me and Outstand return different `network_unique_id`s for the SAME
 * social account, so a creator moving off Post for Me lands on a second row no
 * matter what. `retireSupersededAccounts` (lib/accounts/retire-superseded.ts)
 * closes that: it soft-retires the old provider's row for the same handle and
 * moves its still-unpublished targets onto this one. Read that module for the
 * matching rule and what it deliberately does not catch.
 */
import type { NextRequest } from "next/server";
import { requestOutstandHistoryImport } from "@/lib/providers/outstand-import";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import {
  popupCloseOrRedirect,
  sessionExpiredResponse,
} from "@/lib/oauth-callback";
import {
  OUTSTAND_STATE_COOKIE,
  networkToPlatform,
  outstandFailureMessage,
  verifyOutstandState,
} from "@/lib/oauth-outstand";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { retireSupersededAccounts } from "@/lib/accounts/retire-superseded";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) {
    return sessionExpiredResponse(
      req,
      "outstand",
      ACCOUNTS_SURFACE_PATH,
    );
  }

  const { searchParams } = new URL(req.url);
  const origin = process.env.NEXTAUTH_URL?.replace(/\/+$/, "") ?? new URL(req.url).origin;
  const sep = ACCOUNTS_SURFACE_PATH.includes("?") ? "&" : "?";

  /** Redirect home with a legible, OURS-not-upstream message. Always clears
   *  the state cookie, which is what makes the state single-use. */
  const fail = (code: string, message: string, platformSlug = "outstand") => {
    const url =
      `${origin}${ACCOUNTS_SURFACE_PATH}${sep}error=${code}` +
      `&message=${encodeURIComponent(message)}`;
    const res = popupCloseOrRedirect(req, url, platformSlug, false);
    res.cookies.delete(OUTSTAND_STATE_COOKIE);
    return res;
  };

  const state = verifyOutstandState(
    req.cookies.get(OUTSTAND_STATE_COOKIE)?.value,
  );
  // Forged, tampered, expired, or already consumed (replay) — all land here.
  // Also catches a state minted for a DIFFERENT creator, so one creator can
  // never attach an account to another creator's row.
  if (!state || state.userId !== userId) {
    return fail(
      "outstand_state_invalid",
      "That connect link is no longer valid. Please start the connect again from your accounts page.",
    );
  }

  const platform = networkToPlatform(state.network);
  const platformSlug = platform.toLowerCase();

  const upstreamError = searchParams.get("error");
  const success = searchParams.get("success");
  if (upstreamError || success !== "true") {
    console.warn("[outstand/callback] connect failed", {
      error: upstreamError,
      success,
      network: state.network,
      userId,
    });
    return fail(
      "outstand_failed",
      outstandFailureMessage(upstreamError),
      platformSlug,
    );
  }

  const providerAccountId = searchParams.get("account_id")?.trim();
  const platformUserId = searchParams.get("network_unique_id")?.trim();
  if (!providerAccountId || !platformUserId) {
    console.warn("[outstand/callback] success with no account identity", {
      network: state.network,
      userId,
    });
    return fail(
      "outstand_failed",
      "Outstand did not send back the connected account. Please try again.",
      platformSlug,
    );
  }
  const username = searchParams.get("username")?.trim() || platformUserId;

  try {
    // Re-check ownership at write time — the campaign could have been deleted
    // or transferred during the round trip.
    let campaignId: string | null = null;
    if (state.campaignId) {
      const camp = await prisma.campaign.findFirst({
        where: { id: state.campaignId, userId: userId! },
        select: { id: true },
      });
      campaignId = camp?.id ?? null;
    }

    // Outstand holds and refreshes the platform credential; we never see one.
    // Same placeholder shape PFM rows use, so the column is never empty and
    // never holds a real secret. tokenExpiresAt stays null for the same reason
    // it does for PFM: our expiry would be a lie.
    const placeholderToken = encrypt(`outstand:${providerAccountId}`);

    const saved = await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform,
          platformUserId,
        },
      },
      create: {
        userId: userId!,
        platform,
        platformUserId,
        provider: "OUTSTAND",
        providerAccountId,
        username,
        accessToken: placeholderToken,
        refreshToken: null,
        tokenExpiresAt: null,
        ...(campaignId ? { campaignId } : {}),
      },
      update: {
        // Reconnect: same row, refreshed. Never a second row — the unique key
        // is (userId, platform, platformUserId).
        provider: "OUTSTAND",
        providerAccountId,
        username,
        accessToken: placeholderToken,
        tokenExpiresAt: null,
        disconnectedAt: null,
        needsReauthAt: null,
        ...(campaignId ? { campaignId } : {}),
      },
    });

    // Retire the Post-for-Me row this connect replaced, and move its still-
    // unpublished targets here. Best-effort: a failure leaves the creator with
    // the duplicate they already had, never with a failed reconnect.
    try {
      const retired = await retireSupersededAccounts(saved);
      if (retired.retiredAccountIds.length) {
        console.log("[outstand/callback] retired superseded account(s)", {
          userId,
          platform,
          survivorId: saved.id,
          retired: retired.retiredAccountIds.length,
          repointed: retired.repointedTargetIds.length,
          duplicates: retired.duplicateTargetIds.length,
        });
      }
    } catch (err) {
      console.warn(
        "[outstand/callback] retire superseded failed:",
        err instanceof Error ? err.message : err,
      );
    }

    // Back-catalogue: queue Outstand's 30-day historical import for the account
    // just connected. Owner, 2026-08-20: "when a person reconnects their
    // accounts it should sync all their posts from before" / "within the last
    // 30 days".
    //
    // This matters more than it looks. Post-for-Me was back-filling the whole
    // catalogue — 17,970 of its 24,737 PlatformPost rows are posts Ripple never
    // published, ~73%. Without this, a reconnected creator's analytics collapse
    // to only what Ripple posts after the cutover.
    //
    // AWAITED, not `after()` and not a bare `void`. Three reasons, in order:
    //   1. `requestOutstandHistoryImport` CANNOT throw — it catches internally
    //      and logs, returning `{queued:false}`. So awaiting cannot cost the
    //      creator their reconnect, which is the property that matters.
    //   2. A floating promise can be frozen by the platform before it resolves,
    //      which would silently drop the import.
    //   3. `after()` runs outside the request, so nothing can observe it — the
    //      wiring would be untestable, and this call shipping UNWIRED is the
    //      exact defect this line fixes.
    // It only queues (Outstand crawls server-side over minutes), so the cost is
    // one API round trip on a flow that already does several.
    try {
      await requestOutstandHistoryImport(saved);
    } catch (err) {
      // `requestOutstandHistoryImport` catches internally and is documented as
      // never throwing, so this should be unreachable. It is here anyway
      // because the guarantee that matters — a reconnect NEVER fails over the
      // back-catalogue — should be enforced HERE, at the call site, not
      // inherited from a distant module that a later edit could change.
      // A test pins it: mock the import to reject and the connect must still
      // land on success.
      console.warn(
        "[outstand/callback] history import queue failed:",
        err instanceof Error ? err.message : err,
      );
    }

    const successUrl = campaignId
      ? `${origin}/campaigns/${campaignId}?success=${platformSlug}`
      : `${origin}${ACCOUNTS_SURFACE_PATH}${sep}success=${platformSlug}`;
    const res = popupCloseOrRedirect(req, successUrl, platformSlug, true);
    res.cookies.delete(OUTSTAND_STATE_COOKIE);
    return res;
  } catch (err) {
    console.error(
      "[outstand/callback] error:",
      err instanceof Error ? err.message : err,
    );
    return fail(
      "outstand_failed",
      "We could not save that account. Please try connecting again.",
      platformSlug,
    );
  }
}

export const dynamic = "force-dynamic";
