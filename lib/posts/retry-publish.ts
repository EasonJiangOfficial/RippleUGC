import { assertPublishContextCurrent, MAX_PUBLISH_CONTEXT_RESTARTS, PublishContextChangedError } from "@/lib/posting/publish-context";
import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
import { hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";

/**
 * Shown wherever a retry of a posting-partner (Boosted) post is refused.
 * 2026-10-21: boosted posting ended, so "pick a new time" stopped being advice
 * anyone can follow; the sentence says why the retry is refused instead.
 */
export const TRANSPORT_OWNED_RETRY_COPY = "Boosted posting has ended, so this post can't be retried from here.";
/** Shown when the post itself was cancelled: nothing on it may go out again. */
export const CANCELLED_RETRY_COPY = "This post was cancelled, so it can't be retried.";
/**
 * Shared core for retrying a single FAILED PostTarget.
 *
 * Extracted from app/api/posts/[id]/retry-target/route.ts so the SAME guarded
 * publish flow backs both:
 *   - the session-authed route (the in-app "Post again" button), and
 *   - the public, token-gated retry-link (one-click "Retry" from the
 *     post-failure email).
 *
 * This function assumes the CALLER has already authorized the target (the
 * session route scopes the post to the owner's userId; the retry-link verifies
 * an HMAC-signed token scoped to this exact targetId). It does NOT do session
 * auth, rate limiting, or ownership scoping — those stay in the route.
 *
 * It captures the EXACT behavior the route previously implemented inline:
 *   - FAILED-only guard (anything else → 409)
 *   - disconnected-account / DIRECT-provider eligibility guards
 *   - platform-config validation (TikTok privacy, YouTube privacy + COPPA)
 *   - atomic FAILED→PUBLISHING claim + campaign-delete TOCTOU guard (one
 *     interactive transaction so it serializes against dissolveCampaign)
 *   - POST_FOR_ME "still processing → 409" adoption guard
 *   - publishForAccount with the per-platform option blocks
 *   - PUBLISHED update + trackPublishedPost + parent-post status recompute +
 *     SSE event + cross-platform linking
 *   - TikTok active-creator cap → { status: 429, code: "TIKTOK_RATE_CAP" }
 */
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage";
import { publishForAccount } from "@/lib/providers";
import { resolveVideoCover } from "@/lib/posts/cover";
import {
  isPostingPaused,
  POSTING_PAUSED_MESSAGE,
  POSTING_PAUSED_STATUS,
} from "@/lib/posting/maintenance";
import {
  isTikTokRateCapError,
  TIKTOK_RATE_CAP_MESSAGE,
  TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE,
  getPostForMePublishStatus,
  findExistingPfmPostByExternalId,
} from "@/lib/providers/post-for-me";
import { type IgTrialReelType } from "@/lib/providers/types";
import { trackPublishedPost } from "@/lib/sync/track-published-post";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { verifyTargetCampaignIntact } from "@/lib/publish-guard";
import { publishPostEvent } from "@/lib/redis-pubsub";
import {
  scheduleCapRetryIfEligible,
  capRetryPendingMessage,
  notifyCapRetryExhausted,
} from "@/lib/posts/cap-retry";
import {
  isTransientPublishError,
  scheduleTransientRetryIfEligible,
  notifyTransientRetryExhausted,
} from "@/lib/posts/transient-retry";
import {
  deferYouTubeQuotaTarget,
  youtubeQuotaDeferredMessage,
} from "@/lib/posts/youtube-quota-defer";
import {
  isYouTubeUploadQuotaError,
  YOUTUBE_UPLOAD_QUOTA_MESSAGE,
} from "@/lib/posts/failure-summary";
import {
  buildFinalCaption,
  buildYouTubePublishDescription,
  buildYouTubePublishTitle,
} from "@/lib/posts/final-caption";
import { shouldLeavePublishing } from "@/lib/posts/publish-error";
import { writeSettledPostStatus } from "@/lib/planner/publish-creative-phase";
import {
  stampNeedsReauthIfHardFailure,
  clearNeedsReauth,
  reauthActionMessage,
} from "@/lib/posts/needs-reauth";
import {
  isHardCredentialFailureMessage,
  isNeverGrantedPagePermissionMessage,
} from "@/lib/posts/session-invalidated";
import { isPublishSummaryMessage } from "@/lib/posts/publish-summary";
import { editorHoldReason, EDIT_HOLD_REQUEST_SELECT, NO_OPEN_PAID_EDIT_REQUEST_WHERE } from "@/lib/posts/editor-hold";
import {
  evaluateEditGates,
  editGateRequestsForPost,
  EDIT_GATE_LABEL,
  EDIT_GATE_EXPLANATION,
  EDIT_GATE_RESCHEDULE_EXPLANATION,
  EDIT_GATE_REQUEST_SELECT,
} from "@/lib/posts/edit-gates";
import { runPublishOutcomeEffects } from "@/lib/posts/publish-outcome-effects";
import { DEFAULT_YOUTUBE_CATEGORY_ID } from "@/lib/youtube/categories";
import { youtubeDirectPublishAllowed } from "@/lib/providers/youtube-rollout";

/** Direct providers publish through OUR platform apps — reviewer-only. */
const DIRECT_PROVIDERS = ["META_DIRECT", "TIKTOK_DIRECT", "YOUTUBE_DIRECT"];

/**
 * Typed result of a retry attempt. `ok: true` means the target is now
 * PUBLISHED (whether freshly published or adopted from an already-live PFM
 * post). `ok: false` carries the HTTP `status` + user-facing `error` the
 * route should surface, plus an optional `code` for special-cased outcomes
 * (currently only the TikTok rate cap).
 */
export type RetryPublishResult =
  | { ok: true; platformPostId: string }
  | { ok: false; status: number; error: string; code?: "TIKTOK_RATE_CAP" };

/**
 * Retry-publish a single FAILED target. See module docs for the full guard
 * set. The caller MUST have authorized access to `targetId` first.
 */
export async function retryPublishTarget(params: {
  postId: string;
  targetId: string;
}, contextRestarts = 0): Promise<RetryPublishResult> {
  const { postId, targetId } = params;

  // POSTING MAINTENANCE MODE: refuse before ANY read or write. The target
  // stays exactly as it was (FAILED, with its autoRetryAt untouched), so a
  // retry attempted during the pause costs nothing and can simply be
  // repeated afterwards.
  if (isPostingPaused()) {
    return {
      ok: false,
      status: POSTING_PAUSED_STATUS,
      error: POSTING_PAUSED_MESSAGE,
    };
  }

  // Load post + target + account. NOTE: no ownership filter here — the caller
  // authorized the target (session route scopes by userId; retry-link verifies
  // a signed token scoped to this targetId).
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId },
    include: {
      video: true,
      // Campaign default hashtags — publish-time safety net (buildFinalCaption)
      // so a retry of a null-hashtags post still publishes the campaign default.
      campaign: { select: { defaultHashtags: true } },
      // The relation BOTH publish holds need. Projected here, on a SERVER
      // reader, because `EditorHoldRow`'s "absent means none" is a fail-OPEN
      // that is only safe where a wrong answer is cosmetic — and on this path
      // it decides whether raw footage goes to a real account.
      plannedEditRequests: {
        select: { ...EDIT_GATE_REQUEST_SELECT, ...EDIT_HOLD_REQUEST_SELECT },
      },
      batchEditRequest: { select: { ...EDIT_HOLD_REQUEST_SELECT, ...EDIT_GATE_REQUEST_SELECT } },
    },
  });
  if (!post) return { ok: false, status: 404, error: "Post not found" };
  if (!isLegacyPublishTransport(post)) return { ok: false, status: 409, error: TRANSPORT_OWNED_RETRY_COPY };
  // ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21). A Boosted row is never
  // republished on the normal rail, to whatever accounts its targets name.
  if (post.premiumRail) return { ok: false, status: 409, error: TRANSPORT_OWNED_RETRY_COPY };
  // ⛔ A CANCELLED POST NEVER GOES OUT AGAIN (review F5, 2026-10-22). The
  // retirement migration cancels open boosted-shaped posts whose premiumRail
  // is false (the target-only shapes) and leaves their FAILED targets FAILED,
  // autoRetryAt included. Every retry path ends here ("Post again", the retry
  // link, the auto-retry sweep), so this one refusal covers them all, and it
  // holds for a post a creator cancelled too.
  if (post.status === "CANCELLED") return { ok: false, status: 409, error: CANCELLED_RETRY_COPY };

  // ⛔ Ripple V2 (spec Q4) — HANDED OFF TO STAFF, NEVER AUTO-PUBLISH.
  //
  // The FIFTH path into the publish engine, and the one the V2 unit missed.
  // worker/index.ts carries this refusal (`if (post.publishHandoff)`), but it
  // sits BELOW the `job.data.retryTargetId` branch, which returns into THIS
  // function first — so a single-target retry ("Post again", or the retry link
  // in a failure email) reached the provider without ever passing the lock.
  // Every other guard is post-scoped and misses it too: no `publishJobId` is
  // compared here (a retry is deliberately not job-versioned), and the sweeps
  // that filter `NOT_HANDED_OFF_WHERE` do not touch per-target retries at all.
  //
  // Reachable whenever a post was PARTIALLY published by Ripple and only later
  // routed to the Sheet. Narrow, but its failure mode is the worst one in V2: a
  // human publishes the post from the Sheet, the creator clicks "Post again" on
  // the target that failed earlier, and the account posts the same video twice.
  //
  // 409, not 400: it is a concurrency/ownership refusal, and worker/index.ts
  // classifies every 409 from here as a BENIGN conflict (INFO PostLog), which is
  // exactly right — nothing is broken, a human owns this post.
  if (post.publishHandoff) {
    return {
      ok: false,
      status: 409,
      error:
        "This post was handed to the team to publish, so Ripple will not post " +
        "it automatically. Retrying is not available for it.",
    };
  }

  // ⛔ THE HOLDS THE WORKER RUNS, WHICH THIS ENGINE DID NOT.
  //
  // `retryPublishTarget` is the SECOND full publish path and it ran NONE of the
  // gates worker/index.ts runs before its own claim (`evaluateEditGates` at
  // :790, `editorHoldReason` at :843). It is not only reachable by a human
  // pressing "Post again": the TRANSIENT auto-retry sweep and the TikTok cap
  // sweep both call it directly, so a target that FAILED before the post was
  // sent to an editor was republished — with the creator's RAW clips — by a
  // background sweep, while the worker refused the very same row.
  //
  // Post-scoped, so it runs before the target read and before the claim: a
  // refusal here leaves nothing behind to unwind.
  //
  // 409, matching the handoff refusal above: a concurrency/ownership conflict
  // that worker/index.ts classifies as a BENIGN conflict (INFO PostLog).
  const editGate = evaluateEditGates(post, editGateRequestsForPost(post));
  if (editGate.applies && !editGate.mayPublish) {
    return {
      ok: false,
      status: 409,
      error: editGate.blocking
        ? `${EDIT_GATE_LABEL[editGate.blocking]}. ${EDIT_GATE_EXPLANATION[editGate.blocking]}`
        : EDIT_GATE_RESCHEDULE_EXPLANATION,
    };
  }

  const editorHold = editorHoldReason(post);
  if (editorHold) {
    return { ok: false, status: 409, error: editorHold };
  }

  const target = await prisma.postTarget.findFirst({
    where: { id: targetId, scheduledPostId: postId },
    include: { connectedAccount: true },
  });
  if (!target) return { ok: false, status: 404, error: "Target not found" };

  // Only retry FAILED targets. PUBLISHING means another worker/request may
  // still be inside the provider call; accepting it here can double-post.
  if (target.status !== "FAILED") {
    return {
      ok: false,
      status: 409,
      error: `Target is ${target.status}. Only FAILED targets can be retried`,
    };
  }
  // ⛔ Explicit Swello intent is a Boosted target (review F5): the enqueue and
  // approval refusals read the same predicate. Never replayed on the normal rail.
  if (hasExplicitSwelloIntent(target)) {
    return { ok: false, status: 409, error: TRANSPORT_OWNED_RETRY_COPY };
  }

  const account = target.connectedAccount;
  if (account.disconnectedAt) {
    return {
      ok: false,
      status: 400,
      error: "Account is disconnected. Reconnect first.",
    };
  }

  // Terminal precheck (health-sweep #40 follow-up): an account already
  // flagged needsReauthAt has a known-dead credential (dead refresh token /
  // revoked permission / invalidated session) — every retry against it can
  // only fail the exact same way, burning a real provider call for nothing
  // (18 hard-credential "Retry failed for …" rows in 14 days before this
  // fix, all from this exact gap). Fail fast with an actionable, class-
  // specific message instead of calling the provider.
  //
  // `account` is a FRESH read from this call's own findFirst above — a user
  // who reconnected since the flag was set (which runs clearNeedsReauth)
  // sees needsReauthAt already null here and is never blocked.
  if (account.needsReauthAt) {
    // Best-effort classification: look at the most recent ERROR PostLogs for
    // THIS post for a message the existing per-class matchers recognize, so
    // the returned copy can name the specific problem (session invalidated /
    // page permission never granted / TikTok refresh token dead) instead of
    // a generic "reconnect" nudge. No match (or a lookup hiccup) still fails
    // fast — reauthActionMessage falls back to a generic-but-actionable
    // message.
    // ACCOUNT-SCOPED ATTRIBUTION (2026-07-30 fix): PostLog carries only
    // `scheduledPostId` — no target or account id at all (see the model in
    // prisma/schema.prisma) — while `needsReauthAt` is ACCOUNT-scoped. A post
    // with MULTIPLE targets (e.g. two Facebook Pages, or Facebook + Instagram)
    // shares ONE log stream: if target A latched a stale transient error and
    // target B on the SAME post later writes an unrelated newer ERROR, a
    // naive "most recent ERROR for this post" scan classifies A's retry using
    // B's message — refusing A's retry (or worse, misclassifying it) even
    // though B has nothing to do with A's account.
    //
    // There is no formal account-level record of WHICH message caused a
    // needsReauthAt stamp either (lib/posts/needs-reauth.ts stores only the
    // timestamp) — a durable fix would add that column, but lib/posts/
    // needs-reauth.ts and prisma/schema.prisma are out of this fix's owned
    // paths. The next-best account-scoped signal available WITHOUT a schema
    // change: every writer of this failure class (worker/index.ts's
    // per-target publish loop, lib/posting/batch-publish.ts, and this
    // module's own retry failures below) embeds the SAME
    // `${platform} @${username}` label verbatim in the ERROR message — a
    // deterministic write-side convention, not a guess about wording. Filter
    // at the query level on THIS account's own label so a sibling target's
    // failure on the same post can never be picked up here.
    const accountLabel = `${account.platform} @${account.username}`;
    const recentErrors = await prisma.postLog
      .findMany({
        where: {
          scheduledPostId: postId,
          level: "ERROR",
          message: { contains: accountLabel },
        },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { message: true },
      })
      .catch(() => [] as { message: string }[]);

    // STALE-LATCH ESCAPE HATCH (2026-07-29): the never-granted-Page-permission
    // shape is TRANSIENT — Meta/PFM self-heals it on ~58% of retries with no
    // reconnect involved at all (see session-invalidated.ts's
    // NEVER_GRANTED_PAGE_PERMISSION comment for the production evidence) — so
    // `needsReauthAt` being set is not proof THIS retry would fail the same
    // way again. An explicit retry whose most-recent RECORDED-EVIDENCE ERROR
    // is this class alone must be allowed to actually hit the provider
    // instead of being refused by a flag that may be stale. Any OTHER
    // classified hard failure (or no classifiable evidence at all) still
    // refuses fast below, exactly as before — this narrows the guard to stop
    // refusing on THIS class, it does not remove the guard.
    //
    // BUG THIS FIXES (2026-07-29 follow-up, production-reproduced): recentErrors[0]
    // is almost always worker/index.ts's own batch SUMMARY line
    // (summarizePublishOutcome via `log(summary.level, summary.message)`),
    // written AFTER the per-target failure log — it's ERROR-level whenever
    // `failed > 0` and contains no provider text, so it can never match any
    // classifier. That made the hatch inert: measured across all posts that
    // ever logged this error class, it opened on 0 of the accounts actually
    // latched by it. Fix: skip past summary-shaped rows to find the NEWEST
    // REAL (non-summary) error, then classify only that one row.
    //
    // Deliberately NOT a naive `.some()` over all `take: 10` rows: that would
    // let an OLD never-granted-Page-permission error re-open the hatch even
    // though a NEWER, genuinely terminal failure has since latched the
    // account for real (session invalidated / dead refresh token) — wasting a
    // real provider call on a dead credential. Skipping only the
    // mechanically-recognizable summary rows (isPublishSummaryMessage, kept
    // next to the templates that generate them in publish-summary.ts) and
    // then testing just the newest remaining row preserves the hatch's
    // original intent — "the account's MOST RECENT real failure is this
    // transient class" — instead of widening it to "any of the last 10".
    const mostRecentRealError = recentErrors.find(
      (l) => !isPublishSummaryMessage(l.message),
    );
    const isStaleTransientLatch =
      mostRecentRealError != null &&
      isNeverGrantedPagePermissionMessage(mostRecentRealError.message);

    if (!isStaleTransientLatch) {
      const hardFailure = recentErrors.find((l) =>
        isHardCredentialFailureMessage(l.message),
      );
      return {
        ok: false,
        status: 400,
        error: reauthActionMessage(
          account.platform,
          account.username,
          hardFailure?.message ?? null,
        ),
      };
    }
    // Fall through — attempt the retry for real instead of refusing.
  }

  // Provider-eligibility guard — mirror the worker publish loop. DIRECT
  // providers publish through OUR platform apps and are only allowed for
  // reviewer accounts during App Review. Without this, a user who connected as
  // REVIEWER and was later demoted could publish through a direct app via the
  // retry button, bypassing the worker's guard and risking the apps getting
  // flagged. (The owning user is read from the post — works for both the
  // session route and the public token route.)
  if (DIRECT_PROVIDERS.includes(account.provider)) {
    const owner = await prisma.user.findUnique({
      where: { id: post.userId },
      select: { adminRole: true },
    });
    // YOUTUBE_DIRECT is open to every creator while YOUTUBE_DIRECT_ROLLOUT is
    // on (Ripple's own Google project — lib/providers/youtube-rollout.ts).
    const allowed =
      owner?.adminRole === "REVIEWER" ||
      (account.provider === "YOUTUBE_DIRECT" &&
        youtubeDirectPublishAllowed(owner?.adminRole));
    if (!allowed) {
      return {
        ok: false,
        status: 403,
        error:
          "This account is on a direct provider but is no longer reviewer-eligible. Disconnect and reconnect it to re-route through Post for Me.",
      };
    }
  }

  // Platform-config validation runs BEFORE the atomic claim. If it ran after, a
  // FAILED target that fails validation would be stranded in PUBLISHING (the
  // worker treats PUBLISHING targets as in-flight and skips them). Validating
  // first means an early 400 leaves the target FAILED.
  if (account.platform === "TIKTOK" && !target.tiktokPrivacyLevel) {
    return {
      ok: false,
      status: 400,
      error:
        "This TikTok target was scheduled before the compliant flow shipped. Please cancel and re-schedule the post.",
    };
  }
  if (
    account.platform === "YOUTUBE" &&
    (!target.youtubePrivacy || target.youtubeMadeForKids === null)
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "This YouTube target was scheduled before the YouTube flow shipped. Please cancel and re-schedule the post.",
    };
  }

  // ⛳ THE VIDEO PRECONDITION, AND IT MUST RUN BEFORE THE CLAIM.
  //
  // It used to sit AFTER the claim transaction had committed, so a retry on a
  // post whose video had been removed returned 409 and left the target it had
  // just moved FAILED → PUBLISHING behind it. `derivePublishStatus`'s
  // in-flight-first rule then pinned the PARENT at PUBLISHING and the planner
  // read "posting…" until `recoverStuckPublishingTargetsWithoutProviderId`
  // reverted it TEN MINUTES later — and its PostLog blames a worker crash for
  // a state this refusal created.
  //
  // Not a race: `post.video` was already read at the top of this function, so
  // asking the question here costs nothing and answers it before anything is
  // claimed. A refusal must not leave a claim behind.
  if (!post.video) {
    return {
      ok: false,
      status: 409,
      error:
        "This post has no video attached. Finish setting it up in the slideout before retrying.",
    };
  }

  // Atomic claim + campaign-delete TOCTOU guard, run as one interactive
  // transaction so it serializes against dissolveCampaign(). See the original
  // route comment for the full race analysis.
  //
  // LOCK-ORDER CONTRACT — parent → target (row locks acquired PARENT FIRST):
  // this transaction takes the ScheduledPost (parent) row lock BEFORE the
  // PostTarget (child) row lock, the SAME order as the retarget PATCH tx
  // (app/api/posts/[id]/route.ts, which does SELECT ... FOR UPDATE on the parent
  // then deleteMany/recreate on the targets) and the worker's publishJobId-gated
  // parent claim. Two writers that always acquire these two locks in the same
  // order can never form a deadlock cycle. Previously this tx claimed the target
  // FIRST (updateMany) and only THEN touched the parent — the opposite order —
  // so a retry racing a retarget could deadlock (PostgreSQL 40P01) and surface a
  // 500 to the creator.
  type ClaimOutcome =
    | { kind: "ok" }
    | { kind: "claim-lost" }
    | { kind: "campaign-gone"; reason: string };

  let outcome: ClaimOutcome;
  try {
  outcome = await prisma.$transaction(async (tx) => {
    // (1) Acquire the PARENT row lock FIRST — a lock-only SELECT ... FOR UPDATE,
    // NOT a write. Using a lock-only read (rather than moving the updatedAt touch
    // up here) means a claim-lost outcome — where the target was snatched by a
    // concurrent claim between the read above and this tx — commits NO spurious
    // parent updatedAt bump. The updatedAt touch still happens below, once the
    // claim is won, exactly as before. Matches the retarget tx's FOR UPDATE
    // primitive so the two establish the same parent→target lock order.
    await assertPublishContextCurrent(tx, postId, post.campaignId);

    // (2) Claim the target FAILED → PUBLISHING (child row lock, now taken AFTER
    // the parent). Predicate unchanged: a lost race → count 0 → claim-lost.
    const claim = await tx.postTarget.updateMany({
      where: { id: targetId, status: "FAILED", scheduledPost: { publishTransport: null, ...NO_OPEN_PAID_EDIT_REQUEST_WHERE } },
      data: { status: "PUBLISHING" },
    });
    if (claim.count === 0) return { kind: "claim-lost" };

    // (3) Touch the PARENT post's updatedAt so a retry that then strands the
    // target in PUBLISHING (worker dies mid-publish, or PFM accepted-but-poll-
    // timed-out) enters the stuck-PUBLISHING recovery window. Recovery scans by
    // scheduledPost.updatedAt ∈ [now-24h, now-3min]; the claim only mutates the
    // PostTarget, so WITHOUT this a retry of an OLD post (parent updatedAt > 24h)
    // would be invisible to recovery and stuck "posting" forever. The parent row
    // lock is already held (step 1), so this write acquires no new lock.
    await tx.scheduledPost.update({
      where: { id: postId },
      data: { updatedAt: new Date() },
    });

    // Write-touch the connected account inside this transaction to force
    // serialization with dissolveCampaign()'s connectedAccount.updateMany.
    await tx.connectedAccount.update({
      where: { id: account.id },
      data: { updatedAt: new Date() },
    });

    const campaignCheck = await verifyTargetCampaignIntact(
      post.campaignId,
      account.id,
      tx,
    );
    if (!campaignCheck.intact) {
      await tx.postTarget.update({
        where: { id: targetId },
        data: { status: "CANCELLED" },
      });
      return {
        kind: "campaign-gone",
        reason: campaignCheck.reason ?? "campaign deleted",
      };
    }

    return { kind: "ok" };
  });

  } catch (error) {
    if (!(error instanceof PublishContextChangedError)) throw error;
    if (contextRestarts < MAX_PUBLISH_CONTEXT_RESTARTS) return retryPublishTarget(params, contextRestarts + 1);
    return { ok: false, status: 409, error: "This post changed UGC deals while retrying. Please try again." };
  }

  if (outcome.kind === "claim-lost") {
    return {
      ok: false,
      status: 409,
      error:
        "This target can no longer be retried (already published, cancelled, or retrying).",
    };
  }
  if (outcome.kind === "campaign-gone") {
    await prisma.postLog.create({
      data: {
        scheduledPostId: postId,
        level: "WARN",
        message: `Retry cancelled for ${account.platform} @${account.username}: UGC deal was deleted mid-flight (${outcome.reason})`,
      },
    });
    return {
      ok: false,
      status: 409,
      error:
        "This post's UGC deal was deleted. Its account is no longer attached. Retrying would publish to a disconnected UGC deal.",
    };
  }

  await prisma.postLog.create({
    data: {
      scheduledPostId: postId,
      level: "INFO",
      message: `Retrying ${account.platform} @${account.username}...`,
    },
  });

  // Declared OUTSIDE the try so the catch can read it. Tracks "PFM accepted the
  // POST" — set the moment the provider hands us a providerPostId, BEFORE the DB
  // write, so even if that write fails the catch leaves the target PUBLISHING
  // (never FAILED) — a re-post would duplicate the live video. Mirrors the worker.
  let savedProviderPostId: string | undefined;

  try {
    const videoUrl = getPublicUrl(post.video.storagePath);
    // The creator-chosen cover, resolved the same way the worker does. Without
    // it a retry republished with NO cover: `thumbnail_url` and
    // `thumbnail_timestamp_ms` were simply absent, so the platform picked its
    // own frame and the creator's choice was silently discarded. Every replay
    // path lands here — the cap sweep, the transient auto-retry, "Post again",
    // the emailed retry link and the worker retry job — so a cover survived
    // only if the very first attempt happened to succeed.
    const cover = resolveVideoCover(post.video);
    const finalCaption = buildFinalCaption(
      post.description,
      post.hashtags,
      post.campaign?.defaultHashtags,
    );

    // Per-platform option blocks — shared by both publish call sites below so
    // a failed IG Trial Reel / TikTok / YouTube target retries with the SAME
    // options the worker used (otherwise an IG Trial Reel silently republishes
    // as a normal reel, YouTube is rejected for missing options, etc.).
    const instagramOpts =
      account.platform === "INSTAGRAM" &&
      target.igTrialReelType &&
      !post.premiumRail
        ? { trialReelType: target.igTrialReelType as IgTrialReelType }
        : undefined;
    const tiktokOpts =
      account.platform === "TIKTOK"
        ? {
            privacyLevel: target.tiktokPrivacyLevel as
              | "PUBLIC_TO_EVERYONE"
              | "MUTUAL_FOLLOW_FRIENDS"
              | "FOLLOWER_OF_CREATOR"
              | "SELF_ONLY",
            allowComment: target.tiktokAllowComment,
            allowDuet: target.tiktokAllowDuet,
            allowStitch: target.tiktokAllowStitch,
            isBrandOrganic: target.tiktokIsBrandOrganic,
            isBrandedContent: target.tiktokIsBrandedContent,
          }
        : undefined;
    const youtubeOpts =
      account.platform === "YOUTUBE"
        ? {
            title: buildYouTubePublishTitle(
              target.youtubeTitle,
              post.description,
              post.hashtags,
              post.campaign?.defaultHashtags,
            ),
            privacyStatus:
              (target.youtubePrivacy as "public" | "unlisted" | "private") ??
              "public",
            // The SAME default the worker sends (worker/index.ts: `?? "24"`,
            // Entertainment). This read "22" — so a legacy target with no
            // explicit category was filed under a DIFFERENT YouTube category
            // depending on which of the two engines published it.
            categoryId: target.youtubeCategoryId ?? DEFAULT_YOUTUBE_CATEGORY_ID,
            madeForKids: target.youtubeMadeForKids ?? false,
          }
        : undefined;

    const onProviderPostCreated = async (providerPostId: string) => {
      savedProviderPostId = providerPostId;
      await prisma.postTarget.update({
        where: { id: targetId },
        data: { providerPostId },
      });
    };

    const doPublish = (): Promise<{
      platformPostId: string;
      providerPostId?: string;
    }> =>
      publishForAccount(account, {
        videoUrl,
        cover,
        caption:
          account.platform === "YOUTUBE"
            ? buildYouTubePublishDescription(post.description)
            : finalCaption,
        idempotencyKey: target.id,
        onProviderPostCreated,
        instagram: instagramOpts,
        tiktok: tiktokOpts,
        youtube: youtubeOpts,
      });

    let result: { platformPostId: string; providerPostId?: string };
    // A YOUTUBE_DIRECT row that still carries a PFM `providerAccountId` was
    // converted IN PLACE from Post for Me (lib/connected-account/
    // youtube-direct-connect.ts). Its targets can have a Post for Me history
    // — the deferred quota replay that brings most of them here always does —
    // so ask Post for Me first, exactly as for a PFM row: adopt a live post,
    // refuse while one is pending, and only upload directly once Post for Me
    // has nothing or reports a failure.
    const convertedFromPfm =
      account.provider === "YOUTUBE_DIRECT" && Boolean(account.providerAccountId);
    if (account.provider === "POST_FOR_ME" || convertedFromPfm) {
      // Resolve the PFM provider post id before re-posting. Prefer the stored
      // one; otherwise look it up by external_id. external_id is NOT a
      // server-side dedupe key (PFM creates a SECOND live post on a repeat
      // POST), so if a prior attempt's POST succeeded but its HTTP response was
      // lost (providerPostId never recorded), a blind re-post DOUBLE-POSTS.
      // Checking here closes that hole.
      let providerPostId = target.providerPostId ?? null;
      if (!providerPostId) {
        // Check BOTH external_id shapes: a single publish stamps
        // `post-target-<targetId>`; a batched publish stamps
        // `post-batch-<scheduledPostId>`. Either could be the orphan of a
        // lost-response create — adopt it rather than re-posting (which would
        // duplicate the live video).
        providerPostId =
          (await findExistingPfmPostByExternalId(`post-target-${target.id}`)) ??
          (await findExistingPfmPostByExternalId(`post-batch-${postId}`));
        if (providerPostId) {
          await prisma.postTarget.update({
            where: { id: targetId },
            data: { providerPostId },
          });
        }
      }

      if (providerPostId) {
        // ADOPT, don't re-post: if PFM actually published the prior attempt
        // (our poll just timed out / 429'd), reuse that result. If it's still
        // pending, refuse to re-post to avoid a duplicate live video. Only a
        // confirmed upstream FAILURE is safe to re-publish.
        // Pass providerAccountId so a target that was part of a BATCH (sharing
        // one providerPostId) resolves ITS own result by social_account_id.
        const existing = await getPostForMePublishStatus(
          providerPostId,
          account.providerAccountId ?? undefined,
        );
        if (existing.status === "published") {
          result = {
            platformPostId: existing.platformPostId,
            providerPostId,
          };
        } else if (existing.status === "pending") {
          // Leave the target PUBLISHING (do NOT mark FAILED): the recovery cron
          // settles it against PFM once it finishes, so a post that goes live
          // isn't stranded showing FAILED. providerPostId is persisted above, so
          // the cron (which scans PUBLISHING rows with a providerPostId) finds it.
          return {
            ok: false,
            status: 409,
            error:
              "Post for Me is still processing the previous attempt. Wait for it to finish before retrying to avoid a duplicate post.",
          };
        } else {
          if (convertedFromPfm) {
            // Post for Me confirmed THAT attempt failed. A direct upload
            // records no providerPostId, so drop the stale one first: left on a
            // PUBLISHING row, the PFM recovery cron would settle this upload
            // FAILED from the old attempt's outcome while it is still running.
            await prisma.postTarget.update({
              where: { id: targetId },
              data: { providerPostId: null },
            });
          }
          result = await doPublish();
        }
      } else {
        // No prior post exists on PFM for this target — safe first publish.
        result = await doPublish();
      }
    } else {
      result = await doPublish();
    }
    const platformPostId = result.platformPostId;

    const publishedAt = new Date();
    await prisma.postTarget.update({
      where: { id: targetId },
      data: {
        status: "PUBLISHED",
        platformPostId,
        providerPostId: result.providerPostId,
        publishedAt,
      },
    });

    // A successful publish is live proof the credential is healthy — clear
    // any prior needsReauthAt flag (health-sweep #40). Best-effort: this must
    // never fail an already-live publish. Mirrors the worker publish loop and
    // batch-publish's applyBatchResult.
    await clearNeedsReauth(account.id).catch((e) => {
      console.error(
        `[retry-publish] failed to clear needsReauthAt for account ${account.id}:`,
        e instanceof Error ? e.message : e,
      );
    });

    // Register the retried post as a PlatformPost immediately so it is tracked
    // (views / earnings / matching) identically to a scraped post. Best-effort:
    // the post is already live.
    try {
      await trackPublishedPost({
        postTargetId: targetId,
        connectedAccountId: account.id,
        platform: account.platform,
        platformPostId,
        caption: finalCaption,
        mediaUrl: post.video.thumbnailPath
          ? getPublicUrl(post.video.thumbnailPath)
          : null,
        postedAt: publishedAt,
      });
    } catch (trackErr) {
      console.error(
        `[retry-publish] Published OK but failed to register PlatformPost for ${account.platform} @${account.username}:`,
        trackErr instanceof Error ? trackErr.message : String(trackErr),
      );
    }

    await prisma.postLog.create({
      data: {
        scheduledPostId: postId,
        level: "INFO",
        message: `Retry succeeded for ${account.platform} @${account.username}. Post ID: ${platformPostId}`,
      },
    });

    // Recompute the parent post's final status now that this target is
    // PUBLISHED. Mirrors the worker's logic so the two code paths agree.
    const targetCounts = await prisma.postTarget.groupBy({
      by: ["status"],
      where: { scheduledPostId: postId },
      _count: { _all: true },
    });
    const countOf = (s: string): number =>
      targetCounts.find((g) => g.status === s)?._count._all ?? 0;
    const liveCount = countOf("PUBLISHED");
    const totalTargets = targetCounts.reduce(
      (acc, g) => acc + g._count._all,
      0,
    );
    // This retry just published a target, so at least one is live. ALWAYS
    // recompute the parent (not only when everything has settled): if other
    // targets remain FAILED or in-flight, the post is PARTIALLY_PUBLISHED; if
    // every target is now live, PUBLISHED. The old `remaining === 0` gate left
    // the parent stuck at a stale FAILED when a sibling target was still failed.
    const allLive = liveCount === totalTargets;
    const finalStatus = allLive ? "PUBLISHED" : "PARTIALLY_PUBLISHED";
    // Phase moves only on the status transition (lib/planner/publish-creative-phase.ts).
    const nextPhase = await writeSettledPostStatus(prisma, postId, finalStatus);
    publishPostEvent(postId, {
      status: finalStatus,
      ...(nextPhase ? { creativePhase: nextPhase } : {}),
    });

    // ⛳ THE SHARED SETTLE TAIL, WHICH THIS PATH RECOMPUTED AROUND.
    //
    // Every other settle site routes its outcome through
    // `runPublishOutcomeEffects`; this one recomputed the parent status inline
    // and returned. So the LAST thing a creator was told about a post that
    // failed and was then successfully retried was the failure e-mail and the
    // "Post failed to publish" bell — no correction ever followed, on any
    // surface, even though the post is live.
    //
    // The helper is documented as deliberately re-entrant / idempotent (see its
    // module docblock, and lib/plan.ts:597, lib/trial-posts.ts:59), so calling
    // it here cannot double-send when another path settles the same post.
    // Best-effort: the target is already PUBLISHED and a notification failure
    // must not turn a live post into an error.
    await runPublishOutcomeEffects(postId, finalStatus).catch((e) =>
      console.error(
        "[retry-publish] publish outcome effects failed:",
        e instanceof Error ? e.message : e,
      ),
    );

    // Auto-link cross-platform PlatformPosts that originated from this same
    // ScheduledPost — mirrors the worker's post-publish linking. Guarded at 2+
    // published targets — a single-platform post has nothing to unify.
    const publishedTargets = await prisma.postTarget.count({
      where: { scheduledPostId: postId, status: "PUBLISHED" },
    });
    if (publishedTargets >= 2) {
      await linkFromScheduledPosts(post.userId, postId).catch((e) =>
        console.error("[retry-publish] Failed to auto-link published posts:", e),
      );
    }

    return { ok: true, platformPostId };
  } catch (err: unknown) {
    // PFM accepted the POST (we hold a providerPostId) but polling then hit an
    // AMBIGUOUS error (poll-window timeout / transient 429/5xx/network). Marking
    // FAILED here is the "live on platform but shown FAILED" bug, and a later
    // retry could DOUBLE-POST. Leave the target PUBLISHING — the recovery cron
    // asks PFM the authoritative outcome and settles it (the claim already
    // touched scheduledPost.updatedAt so it's in the recovery window). Mirrors
    // the worker's publish loop.
    if (shouldLeavePublishing(err, Boolean(savedProviderPostId))) {
      await prisma.postLog
        .create({
          data: {
            scheduledPostId: postId,
            level: "WARN",
            message: `Retry left ${account.platform} @${account.username} PUBLISHING for reconciliation — Post for Me accepted the post but polling didn't confirm it | providerPostId=${savedProviderPostId}`,
          },
        })
        .catch(() => {});
      return {
        ok: false,
        status: 409,
        error:
          "Post for Me accepted this post and is still finishing it: it'll settle automatically in the background, no need to retry.",
      };
    }

    const message = err instanceof Error ? err.message : "Unknown error";
    const isAxiosLike = (
      e: unknown,
    ): e is { response?: { data?: unknown; status?: number } } =>
      typeof e === "object" && e !== null && "response" in e;
    const apiDetail =
      isAxiosLike(err) && err.response?.data
        ? JSON.stringify(err.response.data)
        : "";
    const httpStatus = isAxiosLike(err) ? err.response?.status ?? "" : "";

    await prisma.postTarget.update({
      where: { id: targetId },
      data: { status: "FAILED" },
    });

    const fullMessage = `Retry failed for ${account.platform} @${account.username}: ${message}${httpStatus ? ` | HTTP ${httpStatus}` : ""}${apiDetail ? ` | API: ${apiDetail}` : ""}`;

    await prisma.postLog.create({
      data: {
        scheduledPostId: postId,
        level: "ERROR",
        message: fullMessage,
      },
    });

    // Hard provider-credential failure (dead refresh token, invalidated/
    // revoked session)? Flag the account for reconnect (health-sweep #40) —
    // first detection wins. Best-effort: must not change the retry response.
    // Mirrors the worker publish loop and batch-publish's applyBatchResult —
    // this was the ONE failure-recording path that never stamped, so a
    // manual "Post again" / email retry-link click against a hard-broken
    // account stayed invisible to the creator.
    await stampNeedsReauthIfHardFailure(account.id, fullMessage).catch((e) => {
      console.error(
        `[retry-publish] failed to stamp needsReauthAt for account ${account.id}:`,
        e instanceof Error ? e.message : e,
      );
    });

    // TikTok's `reached_active_user_cap` is an APP-WIDE limit on how many
    // DISTINCT creators may post through Post for Me's TikTok client in a 24h
    // window — not a per-creator frequency limit and not this account being
    // restricted (see the corrected docblock on isTikTokRateCapError). Because
    // the quota is a shared pool whose slots free up continuously, the retry
    // cadence is MINUTES with backoff (lib/posts/cap-retry.ts), not a day.
    // Surface honest copy + a 429 and queue the next bounded attempt. This
    // covers every retry path (manual button, email link, and the cron's own
    // replays — the cron relies on this branch to re-defer). Best-effort: a
    // scheduling hiccup must not change the response.
    if (isTikTokRateCapError(fullMessage)) {
      const sched = await scheduleCapRetryIfEligible(targetId).catch((e) => {
        console.error("[retry-publish] failed to schedule cap auto-retry:", e);
        return null;
      });
      // Plain-English follow-up in the Activity Log so the creator sees the
      // retry didn't "break", learns the limit is Ripple's app quota rather
      // than their account, and knows when the next attempt is.
      if (sched?.scheduled && sched.nextAt) {
        await prisma.postLog
          .create({
            data: {
              scheduledPostId: postId,
              level: "INFO",
              message: capRetryPendingMessage(
                `${account.platform} @${account.username}`,
                sched.nextAt,
              ),
            },
          })
          .catch(() => {});
      } else if (sched?.exhausted) {
        // Bound spent and the quota is still full. Land in an HONEST terminal
        // state — a WARN Activity-Log line + one in-app notification saying
        // RIPPLE has to raise the cap with TikTok — instead of silently
        // stopping or leaving a promise of a retry that will never come
        // (scheduleCapRetryIfEligible already cleared autoRetryAt).
        await notifyCapRetryExhausted({
          userId: post.userId,
          postId,
          targetId,
          label: `${account.platform} @${account.username}`,
        });
      }
      return {
        ok: false,
        status: 429,
        error: sched?.exhausted
          ? TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE
          : TIKTOK_RATE_CAP_MESSAGE,
        code: "TIKTOK_RATE_CAP",
      };
    }

    // YouTube's daily upload quota. Covers the manual button, the email link,
    // AND the sweep's own replays (the sweep relies on this to RE-defer while
    // the quota is still full): queue the target for just after the next
    // midnight-Pacific reset. A pending deferral is reported, never stacked.
    if (isYouTubeUploadQuotaError(fullMessage)) {
      const label = `${account.platform} @${account.username}`;
      const sched = await deferYouTubeQuotaTarget(targetId, label, (level, message) =>
        prisma.postLog
          .create({ data: { scheduledPostId: postId, level, message } })
          .catch(() => {}),
      );
      return {
        ok: false,
        status: 429,
        error: sched?.nextAt
          ? youtubeQuotaDeferredMessage(label, sched.nextAt)
          : YOUTUBE_UPLOAD_QUOTA_MESSAGE,
      };
    }

    // TRANSIENT provider failure (5xx / network — e.g. PFM's gateway 502)
    // with nothing confirmed upstream: schedule a bounded automatic retry so
    // a provider outage recovers without the creator clicking Retry. This
    // branch covers every retry path — the manual button, the email link,
    // AND the sweep's own replays (the sweep relies on it to RE-defer while
    // the provider is still down, exactly like the cap branch above). The
    // scheduler refuses targets with a providerPostId, so an automatic replay
    // can never double-post. Permanent errors (non-429 4xx, non-axios) are
    // never scheduled. Best-effort: a scheduling hiccup must not change the
    // response.
    if (isTransientPublishError(err)) {
      const sched = await scheduleTransientRetryIfEligible(targetId).catch(
        (e) => {
          console.error(
            "[retry-publish] failed to schedule transient auto-retry:",
            e,
          );
          return null;
        },
      );
      if (sched?.scheduled && sched.nextAt) {
        const mins = Math.max(
          1,
          Math.round((sched.nextAt.getTime() - Date.now()) / 60_000),
        );
        await prisma.postLog
          .create({
            data: {
              scheduledPostId: postId,
              level: "INFO",
              message: `That looked like a temporary provider outage for ${account.platform} @${account.username}. We'll retry automatically in ~${mins} min. No need to keep retrying.`,
            },
          })
          .catch(() => {});
      } else if (sched?.exhausted) {
        // Automatic budget spent and the provider is still failing — stop
        // looping and tell the creator once via the shared give-up handler
        // (dedupe-keyed per target so this manual path re-hitting the same
        // spent budget can't spam the inbox). Leave it FAILED for a manual
        // retry.
        await notifyTransientRetryExhausted({
          userId: post.userId,
          postId,
          targetId,
          label: `${account.platform} @${account.username}`,
        });
      }
    }

    return { ok: false, status: 500, error: message };
  }
}
