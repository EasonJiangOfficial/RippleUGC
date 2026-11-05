import { upsertPfmAccount } from "@/lib/providers/pfm-account-write";
/**
 * POST /api/webhooks/post-for-me
 *
 * Post for Me webhook receiver. PFM sends a POST with `{ event_type, data }`
 * whenever a subscribed event fires. We act on `social.account.created` /
 * `social.account.updated` to bind the new account into our DB instantly,
 * instead of waiting for the next /accounts-page poll (which is what made
 * freshly-connected accounts take a while to appear).
 *
 * Setup:
 *   1. Deploy this route.
 *   2. Register the webhook:
 *        POST_FOR_ME_API_KEY=pfm_live_xxx npx tsx scripts/register-pfm-webhook.ts
 *   3. Set the printed secret as POST_FOR_ME_WEBHOOK_SECRET in env, redeploy.
 *
 * Security: PFM includes the secret in the `Post-For-Me-Webhook-Secret`
 * header on every call — we reject anything that doesn't match.
 */
import { NextRequest, NextResponse, after } from "next/server";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { retireSupersededAccounts } from "@/lib/accounts/retire-superseded";
import { encrypt } from "@/lib/encrypt";
import { matchQueue, matchJobId } from "@/lib/queue";
import { postForMeProvider } from "@/lib/providers/post-for-me";
import { checkRateLimit } from "@/lib/rate-limit";
import { claimFirstFeedDrain, releaseFirstFeedDrain } from "@/lib/sync/first-feed-drain";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import { withSyncHealth } from "@/lib/sync/sync-health";
import {
  consumePfmPendingAttach,
  peekPfmPendingAttach,
  recordPfmLinkedAccount,
} from "@/lib/oauth-pfm-pending-attach";
import { decideCampaignAttach } from "@/lib/providers/pfm-reconcile";
import { refuseAdminControlledCampaignWrite } from "@/lib/connected-account/campaign-bind-guard";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import { createNotification } from "@/lib/notification-service";
import { pfmMayOverwriteRow } from "@/lib/providers/youtube-rollout";
import {
  syncAllGroupInspirationsForCreator,
  syncBrandInspirationForCreator,
} from "@/lib/brand-inspiration";
import type { Platform } from "@prisma/client";

/**
 * Constant-time string compare for the webhook shared secret. A plain `!==`
 * is a timing oracle — an attacker can recover the secret byte-by-byte from
 * response-time differences. Lengths are compared first (timingSafeEqual
 * throws on mismatched buffer lengths); the length leak is acceptable.
 */
function secretsMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ⚠️ KEEP IN SYNC WITH `PFM_PLATFORM_MAP` in lib/providers/pfm-reconcile.ts.
// Without the `tiktok_business` row a freshly-connected Business account is
// acked-and-dropped here — and since buildAuthRedirectUrl starts EVERY new
// TikTok connection as `tiktok_business`, that is every new creator's TikTok.
const PLATFORM_SLUG_TO_ENUM: Record<string, Platform> = {
  instagram: "INSTAGRAM",
  tiktok: "TIKTOK",
  tiktok_business: "TIKTOK",
  youtube: "YOUTUBE",
  facebook: "FACEBOOK",
};

interface PfmWebhookBody {
  event_type?: string;
  data?: {
    id?: string;
    platform?: string;
    username?: string | null;
    user_id?: string | null;
    profile_photo_url?: string | null;
    external_id?: string | null;
    status?: "connected" | "disconnected";
  };
}

export async function POST(req: NextRequest) {
  const secret = process.env.POST_FOR_ME_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[pfm-webhook] POST_FOR_ME_WEBHOOK_SECRET not configured");
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }

  // PFM includes the shared secret in this header on every webhook call.
  // Constant-time compare (scenarios P0-5) so the header isn't a timing oracle.
  const provided = req.headers.get("post-for-me-webhook-secret");
  if (!provided || !secretsMatch(provided, secret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: PfmWebhookBody;
  try {
    body = (await req.json()) as PfmWebhookBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const eventType = body.event_type ?? "";
  // We only act on account-lifecycle events for instant binding. Other
  // events (post.*) are acked so PFM stops retrying.
  if (
    eventType !== "social.account.created" &&
    eventType !== "social.account.updated"
  ) {
    return NextResponse.json({ ok: true, ignored: eventType });
  }

  const sa = body.data ?? {};
  // We set external_id = our userId when generating the PFM auth URL
  // (see lib/providers/post-for-me.ts), so this resolves the owner.
  const userId = sa.external_id ?? null;
  const platform = sa.platform
    ? PLATFORM_SLUG_TO_ENUM[sa.platform]
    : undefined;

  if (!userId || !platform || !sa.id) {
    return NextResponse.json({ ok: true, skipped: "missing fields" });
  }

  try {
    return await handleAccountEvent(eventType, userId, platform, sa as NonNullable<PfmWebhookBody["data"]>);
  } catch (err) {
    // The secret already verified, so the event is authentic and acknowledged.
    // Returning 500 here makes PFM retry the SAME event indefinitely
    // (audit P2-6). A transient DB error rarely clears on a tight retry loop
    // and the next reconcile cron heals any missed binding anyway. Log and
    // ack 200 so PFM stops redelivering.
    console.error(
      `[pfm-webhook] Handler error for ${eventType} (account ${sa.id}) — acknowledged 200 to stop retries:`,
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json({ ok: true, handlerError: true });
  }
}

async function handleAccountEvent(
  eventType: string,
  userId: string,
  platform: Platform,
  sa: NonNullable<PfmWebhookBody["data"]>,
): Promise<NextResponse> {
  if (!sa.id) {
    return NextResponse.json({ ok: true, skipped: "missing fields" });
  }

  // A disconnected event shouldn't (re)create or revive a row — but it MUST
  // mark an existing local row disconnected (cross-feature P1-4). Without
  // this, after a user revokes a social account on PFM's side RippleUGC
  // still treats it as live: the matcher includes its posts, the worker
  // tries to publish to it, and campaign UIs show it as connected.
  if (sa.status === "disconnected") {
    // ⛳ SCOPED TO THE TENANT THE EVENT NAMES (publishing-13).
    //
    // `providerAccountId` carries NO uniqueness in the schema —
    // `ConnectedAccount`'s only constraint is
    // `@@unique([userId, platform, platformUserId])`, which is PER USER — so two
    // Ripple users who connect the same social account hold two rows with the
    // same `sa.id`. This write used to have no `userId` in its WHERE, so one
    // authentic event for user A marked user B's row disconnected too
    // (measured: `{"ok":true,"disconnected":2}`, two different userIds) and B
    // was told nothing: their targets are CANCELLED at publish time, a path
    // that sends no email and no bell, so their posts stopped going out
    // silently. `external_id` IS our userId (we set it when minting the PFM
    // auth URL), so the event knows exactly whose account it is about.
    const updated = await prisma.connectedAccount.updateMany({
      where: {
        providerAccountId: sa.id,
        provider: "POST_FOR_ME",
        userId,
        disconnectedAt: null,
      },
      data: { disconnectedAt: new Date() },
    });
    console.log(
      `[pfm-webhook] disconnected ${platform} account ${sa.id} for user ${userId} — ${updated.count} row(s) marked`,
    );
    // Alert the creator so their scheduled posts don't silently fail. In-app
    // row always; email gated on emailOnAccountAlerts. The day-suffixed
    // dedupeKey re-arms for a LATER distinct disconnect but collapses
    // same-episode webhook retries. Awaited (not fire-and-forget) so a
    // serverless freeze after the response can't drop it.
    if (userId && updated.count > 0) {
      // EVERY user whose rows this write touched — which the WHERE above makes
      // exactly one, by construction, and that is the point: the bell is
      // derived from the scope of the write instead of being hard-wired to
      // `sa.external_id` beside it. Widening the scope widens this list with
      // it; before, one event marked two tenants' rows and rang one bell.
      const touchedUserIds = [userId];
      const day = Math.floor(Date.now() / 86_400_000);
      for (const uid of touchedUserIds) {
        const u = await prisma.user.findUnique({
          where: { id: uid },
          select: { emailOnAccountAlerts: true },
        });
        await createNotification({
          userId: uid,
          type: "ACCOUNT_DISCONNECTED",
          title: `${platform} account disconnected`,
          body: `Your ${platform} account was disconnected from RippleUGC. Reconnect it so your scheduled posts keep publishing.`,
          linkUrl: "/campaigns",
          dedupeKey: `account-disconnected:${sa.id}:${day}`,
          skipEmail: u ? !u.emailOnAccountAlerts : false,
        }).catch(() => {});
      }
    }
    return NextResponse.json({ ok: true, disconnected: updated.count });
  }

  // external_id could be stale — verify the user still exists.
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
  if (!user) {
    return NextResponse.json({ ok: true, skipped: "unknown user" });
  }

  const platformUserId = sa.user_id ?? sa.id;
  const placeholderToken = encrypt(`pfm:${sa.id}`);

  // Capture the row's PRE-upsert campaign state so the reliable campaign-bind
  // below can decide with decideCampaignAttach: the upsert clears
  // disconnectedAt, so a soft-disconnected reconnect must be read from HERE, not
  // from the fresh row. `campaignId`/`disconnectedAt` drive the attach decision;
  // a null priorRow means a brand-new local row.
  const priorRow = await prisma.connectedAccount.findUnique({
    where: {
      userId_platform_platformUserId: { userId, platform, platformUserId },
    },
    select: {
      id: true,
      campaignId: true,
      disconnectedAt: true,
      platform: true,
      provider: true,
    },
  });

  // A channel moved onto YOUTUBE_DIRECT stays connected at Post for Me, and
  // its events keep arriving. While the rollout is on they must not turn the
  // row back into a Post for Me row (lib/providers/youtube-rollout.ts).
  if (!pfmMayOverwriteRow(priorRow)) {
    return NextResponse.json({ ok: true, skipped: "youtube_direct" });
  }

  // ⛔ FACEBOOK NEVER BINDS FROM HERE (owner 2026-10-22: "it just auto
  // assigns it"). Meta grants several Pages per approval and PFM sends one
  // event per Page — before its own list shows the others — so no single
  // event can tell "the only Page" from "the first of three". The reconcile
  // (OAuth callback + the deal page's poll) sees every Page and decides
  // (`facebookAttachPlan`). The intent is still read here, as the signal that
  // a deal connect is in flight: a soft-disconnected Page coming back during
  // one comes back UNASSIGNED, never onto its stale deal beside that deal's
  // live Page. PEEKED, not consumed: every Page event of the approval needs it.
  const facebookDealConnect =
    platform === "FACEBOOK" && (await peekPfmPendingAttach(userId, platform)) !== null;

  const account = await upsertPfmAccount({
    where: {
      userId_platform_platformUserId: { userId, platform, platformUserId },
    },
    create: {
      userId,
      platform,
      platformUserId,
      provider: "POST_FOR_ME",
      providerAccountId: sa.id,
      // PFM's own platform enum for this account, stamped at CONNECT time and
      // taken verbatim (same source as lib/providers/pfm-reconcile.ts, so the
      // two connect paths cannot disagree). Without it a row this webhook
      // created sat at NULL until the next reconcile, and NULL means "legacy,
      // pre-column" — which is what told a creator who had JUST connected on
      // the Business rail to reconnect. `sa.platform` is already narrowed to a
      // known slug by PLATFORM_SLUG_TO_ENUM above, so garbage cannot land here.
      providerPlatformSlug: sa.platform,
      username: sa.username ?? sa.id.slice(0, 16),
      profilePictureUrl: sa.profile_photo_url ?? null,
      accessToken: placeholderToken,
      refreshToken: null,
      // POST_FOR_ME accounts: PFM refreshes the underlying token itself,
      // so our tokenExpiresAt stays null (storing PFM's would falsely
      // read "expired" within hours for TikTok's 24h token).
      tokenExpiresAt: null,
    },
    update: {
      provider: "POST_FOR_ME",
      providerAccountId: sa.id,
      // Re-asserted on every event. For a legacy row this writes "tiktok",
      // which is exactly what NULL already meant. For a row the creator has
      // just reconnected it writes "tiktok_business", which is what moves that
      // account onto the Business rail without waiting for a reconcile.
      providerPlatformSlug: sa.platform,
      // Don't clobber a manual TikTok @handle override — PFM ships
      // TikTok's display_name in `username`, not the real handle.
      ...(platform === "TIKTOK"
        ? {}
        : { username: sa.username ?? sa.id.slice(0, 16) }),
      profilePictureUrl: sa.profile_photo_url ?? null,
      accessToken: placeholderToken,
      tokenExpiresAt: null,
      disconnectedAt: null,
      ...(facebookDealConnect && priorRow?.disconnectedAt != null
        ? { campaignId: null }
        : {}),
    },
  });

  if (!account) return NextResponse.json({ ok: true, skipped: "youtube_direct" });

  // RETIRE THE ROW THIS CONNECT SUPERSEDED — the missing third leg.
  //
  // `lib/providers/pfm-reconcile.ts` calls this after its upsert (so did the
  // Outstand callback, before PR #1509 deleted that provider); THIS route,
  // which its own comment above calls "the PRIMARY connect path", did not. That gap is why 247 duplicate
  // Instagram PlatformPost rows accumulated: the upsert keys on
  // `(userId, platform, platformUserId)`, which never matches across providers
  // (Outstand hands back `2823…`, Post for Me `17841…` IGSIDs), so connecting
  // one social account through a second provider mints a SECOND live account
  // and a second full set of synced posts, and nothing collapsed them.
  //
  // Soft retirement only (`disconnectedAt`), never a delete: the retired row's
  // published history and its campaign link stay attached to it, which is what
  // keeps its already-published work in the pay cycle. Cross-provider only
  // (`provider: { not: survivor.provider }` inside `findSupersededAccounts`),
  // so two genuinely different Post-for-Me accounts can never merge.
  //
  // Placed BEFORE the campaign attach below, exactly as pfm-reconcile does, so
  // a campaign link inherited from the retired row is in place before the
  // pending-attach intent gets its say (an explicit pick still wins).
  //
  // Best-effort by the helper's contract: a failure leaves the creator with the
  // duplicate they already had, never with a failed connect.
  try {
    const retired = await retireSupersededAccounts(account);
    if (retired.retiredAccountIds.length) {
      console.log("[pfm-webhook] retired superseded account(s)", {
        userId,
        platform,
        survivorId: account.id,
        retired: retired.retiredAccountIds.length,
        repointed: retired.repointedTargetIds.length,
        duplicates: retired.duplicateTargetIds.length,
      });
    }
  } catch (err) {
    console.warn(
      "[pfm-webhook] retire superseded failed:",
      err instanceof Error ? err.message : err,
    );
  }

  // Record the EXACT just-linked PFM account id so the Quickstart OAuth
  // callback (which receives NO accountIds) can scope its reconcile to this
  // identity and surface a bound_elsewhere outcome — the webhook is the only
  // path that reliably knows sa.id at connect time. Best-effort; keyed by
  // userId+platform. Fires for BOTH created and updated (a reconnect of an
  // account already bound elsewhere is exactly the case this unblocks).
  // With direct rollout active every NEW YouTube OAuth goes through Google's
  // callback. PFM still emits events for old grants, but those events cannot
  // name the current direct connect. Never let them overwrite its linked
  // identity marker or consume its pending intent. A database re-read would
  // still race a direct conversion across these separate Redis operations.
  const directYouTubeOAuth =
    platform === "YOUTUBE" && !pfmMayOverwriteRow({ platform, provider: "YOUTUBE_DIRECT" });
  if (!directYouTubeOAuth) await recordPfmLinkedAccount(userId, platform, sa.id);

  // RELIABLE CAMPAIGN BIND (the "connect defaults back to nothing" fix AND the
  // reconnect-loop fix). The webhook is the dependable "account connected"
  // signal but has no campaign context of its own, so it consumes the campaign
  // intent recorded at OAuth-start (keyed by userId+platform) and binds the
  // EXACT account that just connected. GETDEL is atomic, so a concurrent
  // client-poll reconcile can't double-consume.
  //
  // Consume for BOTH a new AND a pre-existing local row. The old code gated
  // this on `wasNew`, so a creator RECONNECTING an account that already had a
  // row (soft-disconnected, or orphaned) had the intent dropped here — the
  // account bound to nothing and the wizard/campaign connect card looped
  // forever. The centralized decideCampaignAttach safety line — evaluated on
  // the PRE-upsert row state (`priorRow`) — makes honoring the intent safe: it
  // attaches only an orphaned or a soft-disconnected row, and REFUSES to move a
  // row actively bound to a DIFFERENT campaign. So a spurious token-refresh
  // `updated` for an in-use account can never be hijacked onto an abandoned
  // connect's campaign.
  const pendingCampaignId =
    platform === "FACEBOOK" || directYouTubeOAuth ? null : await consumePfmPendingAttach(userId, platform);
  if (pendingCampaignId) {
    // Re-validate ownership (the intent could be stale / the campaign deleted).
    const camp = await prisma.campaign.findFirst({
      where: { id: pendingCampaignId, userId },
      select: { id: true, brandId: true },
    });
    // ─── THE BOOSTED INVARIANT ───────────────────────────────────────────────
    // This webhook is the PRODUCTION-PRIMARY bind path, and it re-validated
    // OWNERSHIP above ("the intent could be stale / the campaign deleted") but
    // never CONNECT MODE — so the one path most connects actually travel was
    // the one path that never asked. An OAuth-start intent is a CREATOR's
    // intent; it does not become an admin's just because a webhook carries it.
    // Both ends again: `camp.id` is where the account is going, `priorRow`'s
    // campaign is where it would be moved FROM (the transaction below evicts
    // the campaign's current holder, which is itself a detach).
    // `account.id` is the row being bound. It came from PFM's OAuth flow, so
    // it carries a real token — a creator's OWN account, which they may now
    // bind to a boosted deal (2026-08-29, the normal-posting set). Only a
    // token-less partner handle is still refused here.
    const boostedRefusal = camp
      ? await refuseAdminControlledCampaignWrite(
          [camp.id, priorRow?.campaignId],
          account.id,
        )
      : null;
    if (boostedRefusal) {
      console.log(
        `[pfm-webhook] refused campaign bind for account ${account.id}: campaign ` +
          `${boostedRefusal.campaignId} is admin-controlled (boosted). The account ` +
          `stays connected, unbound — an admin binds boosted campaigns.`,
      );
    }
    // Decide against the PRE-upsert state: a brand-new (priorRow null),
    // orphaned, or soft-disconnected row attaches; an actively-bound-elsewhere
    // row is left where it is.
    const decision =
      camp && !boostedRefusal ? decideCampaignAttach(priorRow, camp.id) : null;
    if (camp && !boostedRefusal && decision?.action === "attach") {
      // The just-connected/reconnected account joins the deal BESIDE the
      // deal's other accounts on this platform (#1849: creator accounts share
      // a platform; only Facebook keeps one Page per deal, and Facebook never
      // binds here). It used to evict them, so the same connect kept or
      // dropped the deal's other channel depending on whether Redis was up
      // (the reconcile path keeps it).
      await prisma.connectedAccount.update({
        where: { id: account.id },
        data: { campaignId: camp.id },
      });
      console.log(
        `[pfm-webhook] attached ${platform} account ${account.id} to campaign ${camp.id} for user ${userId}`,
      );
      // Campaign side effects off the ack path (amended plan Phase 2.5 —
      // this webhook is the PRIMARY connect path and previously fired
      // NEITHER): inherit the campaign's niche onto the creator's
      // PublicCreator rows, and for brand campaigns run the mutual
      // inspiration sync immediately instead of waiting for the daily
      // reconcile. Both helpers swallow their own errors.
      after(async () => {
        await stampCreatorNicheFromCampaign(camp.id, userId);
        if (camp.brandId) {
          await syncBrandInspirationForCreator(camp.brandId, userId);
        } else {
          await syncAllGroupInspirationsForCreator(userId);
        }
      });
    }
  }

  // Pull the feed + run matching in the background so we ack PFM fast.
  after(async () => {
    try {
      // Initial-sync guarantee: an account with ZERO synced posts always gets
      // a sync attempt. This webhook commonly fires seconds after connect —
      // before PFM has ingested the account's feed — so the first sync can
      // legitimately land empty; it must not consume the throttle slot and
      // starve the connect-callback/reconcile retries for 30 minutes.
      const hasHistory = await prisma.platformPost.findFirst({
        where: { connectedAccountId: account.id },
        select: { id: true },
      });
      // Spend guardrail (history-bearing accounts only): PFM can redeliver
      // account.updated repeatedly (token refresh, profile change), each
      // previously force-draining the full feed. Share the 30-min per-account
      // throttle with reconcile + drop `force` so redeliveries can't
      // re-drain. Fails open if Redis is down.
      const throttle = hasHistory
        ? await checkRateLimit(`pfm-feed-sync:${account.id}`, {
            maxRequests: 1,
            windowSec: 30 * 60,
          })
        : null;
      // Zero history: ONE first drain per account, shared with the reconcile
      // and the first read after an attach (lib/sync/first-feed-drain.ts), so
      // a webhook plus an attach never drain the feed twice. A drain that
      // wrote nothing (or threw) frees the claim, so the guarantee above
      // holds for the next reconcile. Fails closed.
      const drain = hasHistory ? throttle?.allowed === true : await claimFirstFeedDrain(account.id);
      if (drain) {
        let synced = 0;
        try {
          // A real feed sync outside syncPostsForAccount: record its outcome
          // here (once), so a reconnected account stops reading as failing.
          synced = (await withSyncHealth(account.id, () => postForMeProvider.syncPosts(account, {}))).synced;
        } finally {
          if (!hasHistory && synced === 0) await releaseFirstFeedDrain(account.id);
        }
        // Audience metric: followersCount rides the same webhook-driven
        // connect trigger (background → bulk budget tier; the shared 30-min
        // throttle above bounds per-account spend). Never throws; a failed
        // fetch keeps the last-known-good value.
        await syncFollowerCount(account, { tier: "bulk" });
      }
    } catch (err) {
      console.error(
        `[pfm-webhook] feed sync failed for ${account.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
    try {
      // Per-user bucketed jobId (scenarios P1-1) so repeated webhooks for the
      // same user within a minute collapse into one match job — while a later
      // webhook, after that job has finished, still enqueues a fresh one.
      await matchQueue.add(
        "match-after-webhook",
        { userId },
        { jobId: matchJobId(userId) },
      );
    } catch (err) {
      console.error(
        "[pfm-webhook] match enqueue failed:",
        err instanceof Error ? err.message : String(err),
      );
    }
  });

  console.log(
    `[pfm-webhook] ${eventType} → bound ${platform} account ${account.id} for user ${userId}`,
  );
  return NextResponse.json({ ok: true });
}
