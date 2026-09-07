import { isCreatorRolloutTrialActive } from "@/lib/plan/creator-trial-rollout";
/**
 * Shared scheduling layer — PUBLISH DESTINATION seam (LIVE as of Ripple V2).
 *
 * A scheduled post goes to ONE of two rails, and that decision needs exactly one
 * home. This is that home; `lib/plan/publish-routing.ts` is the predicate it
 * consumes.
 *
 * ⚠️ THE RAIL BELONGS TO THE CAMPAIGN (owner, 2026-08-15). A boosted campaign
 * only boost-posts; a normal campaign only normal-posts. There is no per-post
 * crossover. `ScheduleIntent.premiumRail` is a stamp of the campaign's
 * fulfilment, not a creator toggle. `isExternalHandoffPlan` is an ELIGIBILITY
 * question — read the header of lib/plan/publish-routing.ts before changing
 * either module.
 *
 * Nothing here may import `next/*`, `next-auth` or `@/lib/plan` — see the
 * boundary note in `./types.ts`, enforced by `./__tests__/import-boundary.test.ts`,
 * which statically walks the real import graph on disk.
 *
 * ═══ WHY `effectivePlan` IS RE-STATED HERE INSTEAD OF IMPORTED ══════════════
 * The canonical `effectivePlan` lives in `lib/plan.ts`, which pulls in
 * `next/server` AND `next-auth` — unimportable from this layer, and named
 * explicitly in the boundary test's FORBIDDEN_INTERNAL list. `import type`
 * would not help: the boundary walker matches the specifier in the source text,
 * not the emitted JS.
 *
 * So the twelve lines of the rule are restated below over the four
 * `EFFECTIVE_PLAN_SELECT` columns read directly. That duplication is a drift
 * risk and is therefore GUARDED, not merely commented: `__tests__/destination.test.ts`
 * imports BOTH this copy and the real `effectivePlan` from `@/lib/plan` (a test
 * may import Next; this module may not) and asserts they agree across the full
 * plan × trial × subscription matrix. Change one without the other and the
 * suite goes red naming the divergent case.
 *
 * `needsTrialDecision` is NOT duplicated — `lib/trial-gate.ts` has no imports at
 * all, so this layer can and does use the real one.
 */
import type { Plan, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { planTierFromDb, type PlanTier } from "@/lib/plan-tiers";
import {
  applyCommunityWindDown,
  type EffectivePlanOptions,
} from "@/lib/plan-entitlement";
import {
  communityWindDownPending,
  hasCatalystMembership,
  isCommunityWoundDown,
} from "@/lib/credits/effective-plan";
import {
  needsTrialDecision,
  TRIAL_POSTS_SELECT,
  type TrialCountedPost,
} from "@/lib/trial-gate";
import {
  isExternalHandoffPlan,
  resolvePublishRouting,
} from "@/lib/plan/publish-routing";
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import { missingHandoffSheetEnvVars } from "@/lib/sheets/handoff-config";
import type { ScheduleIntent } from "./types";

/**
 * Where a scheduled post's publish intent is delivered.
 *
 * - `PUBLISH_QUEUE` — THE API RAIL. A delayed BullMQ `publish-post` job that the
 *   Railway worker picks up and pushes to Post-for-Me / a direct provider. The
 *   DEFAULT for every plan, and the only destination LITE / FREE / ADMIN can
 *   reach. Costs no credits; bounded by `PLAN_LIMITS[plan].postsPerDay`.
 * - `EXTERNAL_SHEET` — THE BOOSTED RAIL. Mark the row handed off, append a row
 *   to the staff-operated Google Sheet, and enqueue NOTHING; the partner warms
 *   the account up and posts by hand. Campaign-stamped, 0.5 credits per platform.
 */
export type PublishDestination = "PUBLISH_QUEUE" | "EXTERNAL_SHEET";

/**
 * The only four things {@link resolvePublishDestination} actually reads.
 *
 * DELIBERATELY NARROWER THAN {@link ScheduleIntent}, which still satisfies it
 * structurally. The resolver started life with exactly one caller — the shared
 * `enqueueScheduledPublish`, which always has a full intent in hand — but FOUR
 * other paths mint a `publish-post` job for an already-existing row (brand
 * approve, release-from-hold, reschedule, managed dispatch) and none of them
 * has an origin, a campaign, a transaction or a `hasTargets` answer to offer.
 *
 * Requiring a full `ScheduleIntent` at those sites would have meant inventing a
 * `ScheduleOrigin` that does not describe what is happening — and a fabricated
 * origin is how a routing decision starts lying about who made it. Narrowing
 * the parameter instead keeps ONE resolver for all five, which is the whole
 * point of the seam.
 */
export interface PublishDestinationIntent
  extends Pick<
    ScheduleIntent,
    | "userId"
    | "hasVideo"
    | "willPublish"
    | "premiumRail"
    | "plan"
    | "campaignId"
    | "campaignBoosted"
  > {
  /**
   * Diagnostic only — named in the rollout-gate warning. Widened to `string`
   * (from `ScheduleOrigin`) and made OPTIONAL so the four job-minting paths can
   * name themselves honestly instead of borrowing a row-creation origin.
   */
  origin?: string;
}

/**
 * ⛔ THE SWEEP-EXCLUSION FRAGMENT — THE SINGLE MOST LOAD-BEARING EXPORT HERE.
 *
 * Spread this into the `where` of ANY query that re-enqueues, dispatches, or
 * otherwise pushes a `ScheduledPost` toward publishing. It is written down ONCE,
 * here, next to the function that creates the marker, because the failure mode
 * of one sweep forgetting it is a PRO/MAX post that was handed to a human
 * silently publishing itself to the platforms.
 *
 * Current consumers (all verified by test):
 *   • `recoverOverdueScheduledPosts` — the re-enqueue query and both
 *     alert-only count queries (`lib/posts/recover-scheduled.ts`)
 *   • `recoverDriveTargetlessShells` (`lib/drive/recover-targetless-shells.ts`)
 *   • the worker's publish claim (`worker/index.ts`)
 *
 * `NULL` is the "belongs to Ripple's own publish pipeline" state, so this
 * fragment is a no-op for every row that exists today and for every LITE /
 * FREE / ADMIN row forever — which is why it can be added to a hot sweep query
 * with no behaviour change for anyone but PRO/MAX.
 */
export const NOT_HANDED_OFF_WHERE = Object.freeze({
  publishHandoff: null,
  publishTransport: null,
}) satisfies Prisma.ScheduledPostWhereInput;

/**
 * ⛔ THE WRITE-SIDE TWIN OF {@link NOT_HANDED_OFF_WHERE}. Spread this into the
 * `data` of the write that would otherwise have minted a `publishJobId`.
 *
 * It is written down ONCE, here, for the same reason the exclusion is: five
 * different code paths mint a publish job for a post, and each of them has to
 * be able to say "not this one — a human owns it" in a way that cannot drift.
 * All three columns are load-bearing together:
 *
 *   • `publishHandoff: SHEET_PENDING` — the durable marker every sweep and the
 *     worker's publish claim filter on. Without it the row is re-enqueued
 *     within ~2 minutes and auto-publishes.
 *   • `publishHandoffAt: null` — "marked, not confirmed". The recovery sweep
 *     (`lib/sheets/handoff-recovery.ts`) owns exactly this set. Carrying a
 *     stale confirmation timestamp forward from an earlier handoff would make a
 *     re-handed-off row look already delivered.
 *   • `publishJobId: null` — the second, independent lock. The worker's claim
 *     is `job.id === post.publishJobId`, so a row with no job id cannot be
 *     published even by a hand-crafted job, and even if the marker were
 *     somehow cleared.
 *
 * ⚠️ NULLING `publishJobId` IS NOT OPTIONAL AT A RE-HANDOFF SITE. The paths
 * that mint a job on RESCHEDULE or RELEASE may be acting on a row that already
 * carries one; leaving it set would leave a live delayed BullMQ job pointed at
 * a post staff are about to publish by hand.
 */
export const SHEET_HANDOFF_CLAIM_DATA = Object.freeze({
  publishHandoff: "SHEET_PENDING",
  publishHandoffAt: null,
  publishJobId: null,
  // Stamp: the 3-hour freeze reads `ScheduledPost.premiumRail`, not live
  // `Campaign.fulfilment`. Deriving the freeze from the campaign would
  // retroactively unfreeze a post a partner is already holding.
  premiumRail: true,
}) satisfies Prisma.ScheduledPostUncheckedUpdateInput;

/**
 * The columns `effectivePlan` needs. Mirrors `EFFECTIVE_PLAN_SELECT`
 * (lib/plan-entitlement.ts) exactly — the drift guard in the tests asserts that
 * too, so a column added there cannot be silently missed here.
 *
 * ⬅️ The last two arrived with production's post-budget trial: the trial ends
 * on FIVE POSTED VIDEOS, not a date, so the budget has to ride inside the same
 * select or this copy would answer a different question from the canonical one.
 */
export const HANDOFF_PLAN_SELECT = {
  plan: true,
  creatorTrialAcceptedAt: true,
  creatorTrialCompletedAt: true,
  trialEndsAt: true,
  stripeSubscriptionId: true,
  trialDecisionMade: true,
  creatorTrialGrantedAt: true,
  scheduledPosts: TRIAL_POSTS_SELECT,
} as const;

export interface HandoffPlanUser {
  /** The RAW column, mirroring `EffectivePlanUser.plan` (lib/plan.ts). */
  plan: Plan;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
  /** Optional. Same contract as `EffectivePlanUser.trialPostsPublished`. */
  trialPostsPublished?: number | null;
  /** Trial window start — see `countTrialPostsPublished` (lib/trial-gate.ts). */
  creatorTrialGrantedAt?: Date | null;
  /** The at-most-five settled posts from `TRIAL_POSTS_SELECT`. */
  scheduledPosts?: readonly TrialCountedPost[] | null;
}

/**
 * PRISMA-ONLY RESTATEMENT of `effectivePlan` (`lib/plan.ts:150`). Pure.
 *
 * ⚠️ Keep byte-for-byte equivalent in BEHAVIOUR to that function. The routing
 * predicate MUST see the effective plan, never the stored `User.plan` column:
 * 135 of production's 140 MAX rows are trial-created, and a lapsed trial still
 * STORES `MAX` while resolving to `FREE`. Keying the handoff off the raw column
 * would route a lapsed free-rider's posts into the paid staff queue.
 *
 * ⬅️ The ULTRA narrowing this docblock used to describe is GONE with the tier
 * (owner, 2026-08-26). `planTierFromDb` is still the boundary, it just has no
 * tombstone left to translate.
 */
export function effectivePlanForHandoff(
  user: HandoffPlanUser,
  opts?: EffectivePlanOptions,
): PlanTier {
  if (user.plan !== "ADMIN" && isCreatorRolloutTrialActive(user)) return "MAX";
  return applyCommunityWindDown(storedEffectivePlanForHandoff(user), opts);
}

function storedEffectivePlanForHandoff(user: HandoffPlanUser): PlanTier {
  const plan = planTierFromDb(user.plan);
  // ADMIN is an operator-granted tier, never trial-downgraded.
  if (plan === "ADMIN") return plan;
  // Registration sets plan="MAX" and it is NEVER auto-downgraded, so an expired
  // undecided trial must resolve to FREE rather than keep free MAX access.
  if (needsTrialDecision(user)) return "FREE";
  return isTrialActive(user) ? "MAX" : plan;
}

function isTrialActive(user: {
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  trialEndsAt: Date | null;
  trialDecisionMade: boolean;
  stripeSubscriptionId: string | null;
}): boolean {
  if (!user.trialEndsAt) return false;
  if (user.trialDecisionMade) return false;
  if (user.stripeSubscriptionId) return false;
  return true;
}

/**
 * ⛳ IS `campaignId`'s CAMPAIGN BOOSTED, RIGHT NOW?
 *
 * The fallback read `resolvePublishDestination` and `lib/scheduling/hooks.ts`
 * both use when their caller has not already threaded `intent.campaignBoosted`
 * — mirrors `effectivePlanForHandoff`'s role for `plan`. Read fresh every time:
 * a campaign's `fulfilment` can change between when a post opted into the
 * premium rail and when its destination/charge is actually resolved (creation,
 * promotion, release-from-hold, reschedule, brand approval), and each of those
 * moments must see the CURRENT answer, not a stale one.
 *
 * No `campaignId` ⇒ `false`. There is no such thing as a premium post with no
 * boosted campaign behind it (owner, 2026-08-12).
 */
export async function loadCampaignBoosted(
  campaignId: string | null | undefined,
  client: Pick<typeof prisma, "campaign"> = prisma,
): Promise<boolean> {
  if (!campaignId) return false;
  const campaign = await client.campaign.findUnique({
    where: { id: campaignId },
    select: { fulfilment: true },
  });
  return campaign?.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
}

/**
 * ⛳ EXTENSION POINT 3 of 3 — DESTINATION CHOICE (spec Q4, as amended by the
 * 2026-08-08 two-rail ladder — see the module header).
 *
 * ═══ WHY THIS ONLY ROUTES A ROW THAT WOULD OTHERWISE PUBLISH ════════════════
 * `EXTERNAL_SHEET` is returned ONLY when the intent both `willPublish` and
 * `hasVideo`. Every other row — a planner "+ Add" shell, a VA script drop,
 * a daily grid slot, a `PENDING_APPROVAL` hold, an `EDIT_REQUEST_DELIVERY`
 * landing without targets — is not being enqueued for publish by this
 * operation, so there is nothing to divert and nothing to write to a staff
 * queue. Marking those would put empty rows in front of staff and, worse, would
 * permanently sweep-exclude a shell that the creator has not finished yet.
 * The row is re-evaluated when it is genuinely scheduled.
 *
 * ═══ DURABILITY IS THE CALLER'S OBLIGATION, AND IT IS NOT OPTIONAL ══════════
 * This function decides IN FLIGHT and is invisible to every recovery sweep.
 * `enqueueScheduledPublish` therefore persists `publishHandoff` BEFORE it can
 * fail, and every sweep filters on {@link NOT_HANDED_OFF_WHERE}. Returning
 * `EXTERNAL_SHEET` without both of those in place means the sweeps drag the row
 * back onto the publish queue within ~2 minutes and it auto-publishes after all.
 *
 * ASYNC ON PURPOSE: resolving a tier requires reading the user's plan columns.
 * All three production callers already `await` this path, so widening the
 * signature touched no call site.
 *
 * FAILS SAFE FOR A MISSING USER: a row whose owner cannot be read routes to
 * `PUBLISH_QUEUE` — the pre-V2 behaviour — rather than being marked handed-off
 * to a queue no one is watching. A `ScheduledPost.userId` is a non-null FK with
 * `onDelete: Cascade`, so this is unreachable in practice.
 */
export async function resolvePublishDestination(
  intent: PublishDestinationIntent,
  client: Pick<typeof prisma, "user" | "campaign" | "brandMembership"> = prisma,
): Promise<PublishDestination> {
  if (!intent.willPublish || !intent.hasVideo) return "PUBLISH_QUEUE";

  // ⛳ ONE DECISION, NOT THREE READS — and this is the read that used to be
  // impossible to skip.
  //
  // The charge (`recordScheduledPostPublishable`), the compensation
  // (`refundUnplaceableScheduledPost`) and this destination choice all consult
  // the SAME predicate, and with stable inputs they always agreed. But each one
  // read the plan INDEPENDENTLY out of mutable state, so a plan or trial
  // transition landing mid-request split them three ways:
  //
  //   · charge sees PRO/MAX and debits credits → this read sees FREE →
  //     the post goes out on the free API rail and NOTHING IS REFUNDED;
  //   · charge sees FREE and skips the debit → this read sees MAX → the post
  //     lands on the PAID PARTNER RAIL (~$0.53/post), UNBILLED;
  //   · the refund path re-reads a downgraded plan and DECLINES TO REFUND a
  //     charge that did commit.
  //
  // `intent.plan` is the caller's already-resolved effective plan, threaded
  // from the same snapshot the charge was posted against. When it is present
  // this function does not get an independent opinion — that is the whole
  // point, so a caller that supplies it cannot be contradicted here.
  //
  // ⚠️ `!= null` MATCHES `intent.plan ?? loadEffectivePlan(…)` IN hooks.ts, and
  // the two must not drift: a caller writing `planUser ? effectivePlan(planUser)
  // : null` (both Vercel routes do) means "I could not resolve one", and both
  // layers have to read that the same way or the charge and the destination go
  // back to disagreeing — the exact bug this block exists to close.
  //
  // Absent (the Drive watch worker, which has no session and cannot import
  // `lib/plan.ts`) it falls back to reading the row, which is the fail-CLOSED
  // option documented in lib/credits/effective-plan.ts.
  let plan: PlanTier;
  /**
   * The row the reload branch already read, kept so the Creator Catalyst
   * wind-down gate at the bottom does not have to read it a SECOND time. The
   * two extra columns are spread at this call site; `HANDOFF_PLAN_SELECT` is
   * mirrored key-for-key against `EFFECTIVE_PLAN_SELECT` under a drift sentinel
   * and stays exactly as it is.
   */
  let windDownRow: {
    plan: string;
    planExpiresAt: Date | null;
    isCoachingAccount: boolean;
  } | null = null;
  if (intent.plan != null) {
    // ⚠️ NARROWED, NOT TRUSTED AS-IS. `ScheduleIntent.plan` is the PRISMA enum,
    // which still carries the ULTRA tombstone spec Q17 left in Postgres;
    // `PlanTier` does not. `planTierFromDb` is the SAME narrowing
    // `effectivePlanForHandoff` applies on the reload path below, so a threaded
    // plan and a reloaded one resolve identically — which is the whole point of
    // threading it. Skipping this would put an ULTRA row on a different rail
    // depending only on whether its caller happened to supply the plan.
    plan = planTierFromDb(intent.plan);
  } else {
    const user = await client.user.findUnique({
      where: { id: intent.userId },
      select: {
        ...HANDOFF_PLAN_SELECT,
        planExpiresAt: true,
        isCoachingAccount: true,
      },
    });
    if (!user) return "PUBLISH_QUEUE";
    plan = effectivePlanForHandoff(user);
    windDownRow = user;
  }

  // ⚠️ ROLLOUT GATE — READ THIS BEFORE DELETING IT ═══════════════════════════
  // Whether a post SHOULD hand off and whether this service CAN hand off are two
  // questions, and right now, in every environment that exists, the second
  // answer is no: spec Q4 records that Google Sheets access is entirely new to
  // this repo — no `spreadsheets` scope is consented anywhere, no service
  // account exists, and `HANDOFF_SHEET_ID` / `HANDOFF_SHEET_REFRESH_TOKEN` are
  // set nowhere.
  //
  // Without this gate, merging Q4 would have made EVERY PRO/MAX schedule request
  // throw the instant it deployed — 139 MAX users and 1 PRO user unable to
  // schedule anything, with no staff queue receiving the work either, because
  // the Sheet those posts are "handed to" does not exist.
  //
  // So the premium rail ACTIVATES WITH ITS CONFIGURATION. Until the Sheet is
  // provisioned the handoff is a no-op and the existing publish pipeline serves
  // everyone; the moment an operator sets the four variables it begins with no
  // deploy.
  //
  // ⚠️ AVAILABILITY IS FED INTO `resolvePublishRouting`, NOT CHECKED AFTER IT,
  // AND THAT IS THE FIX FOR A REAL HOLE. `lib/scheduling/hooks.ts` charges 2
  // credits for the PREMIUM rail using the same function. If this module
  // downgraded an unavailable rail on its own, the charge would still see
  // "PREMIUM" and the creator would pay for a partner post that quietly
  // auto-published. One function, three inputs, both answers.
  //
  // ⚠️ The gate is on CONFIGURATION ONLY, and it is checked HERE, at routing
  // time, never inside the delivery path. Once configured, a Sheet write that
  // FAILS must still refuse loudly and leave the post unpublished
  // (`lib/sheets/handoff-writer.ts`) — a transient Google outage must never
  // fall back to auto-publishing.
  const missing = missingHandoffSheetEnvVars();

  // ⛳ THE RAIL IS THE CAMPAIGN (owner, 2026-08-15). Invert of the old
  // `!intent.premiumRail` skip: no campaign ⇒ not boosted, no read. A
  // threaded `campaignBoosted` still wins WHEN there is a campaign, so the
  // charge and the destination share one snapshot. Lazy-load only when
  // there is a campaign to ask and the caller did not thread the flag.
  const campaignBoosted = !intent.campaignId
    ? false
    : (intent.campaignBoosted ??
      (await loadCampaignBoosted(intent.campaignId, client)));

  const routing = resolvePublishRouting({
    plan,
    premiumRail: intent.premiumRail,
    premiumRailAvailable: missing.length === 0,
    campaignBoosted,
  });
  if (routing !== "EXTERNAL_HANDOFF") {
    if (missing.length > 0 && campaignBoosted && isExternalHandoffPlan(plan)) {
      console.warn(
        `[scheduling] post ${intent.userId}/${intent.origin ?? "?"} is on a BOOSTED ` +
          `campaign, but the handoff Sheet is NOT configured on this service ` +
          `(${missing.join(", ")} missing or blank). Falling back to the publish queue — ` +
          `this post WILL auto-publish on the API rail, and it was NOT charged the ` +
          `PREMIUM_POST credits. Provision the Sheet to activate the partner rail.`,
      );
    }
    if (
      missing.length === 0 &&
      campaignBoosted === false &&
      isExternalHandoffPlan(plan) &&
      intent.premiumRail
    ) {
      console.warn(
        `[scheduling] post ${intent.userId}/${intent.origin ?? "?"} asked for the PREMIUM ` +
          `(partner) rail, but its campaign (${intent.campaignId ?? "none"}) is not a ` +
          `BOOSTED campaign. Falling back to the publish queue — this post WILL ` +
          `auto-publish on the API rail, and it was NOT charged PREMIUM_POST credits.`,
      );
    }
    return "PUBLISH_QUEUE";
  }

  // ⛳⛳ THE CREATOR CATALYST WIND-DOWN, APPLIED AT THE LAST GATE BEFORE THE
  // PARTNER RAIL (owner, 2026-09-06: *"Force LITE anyway — I want the cost off
  // my books"*). LITE is not an `isExternalHandoffPlan` tier, so a wound-down
  // member's opted-in post falls back to the free API rail.
  //
  // ⚠️ IT IS CHECKED HERE, AFTER `resolvePublishRouting`, AND NOT WHERE `plan`
  // IS RESOLVED, FOR TWO REASONS.
  //   · CORRECTNESS. `intent.plan` is threaded by both Vercel post routes and
  //     is TRUSTED above — they call the arity-1 `effectivePlan`, so a threaded
  //     plan says MAX for this cohort and the override would be skipped
  //     entirely on the primary creation path. Applying it to the routing
  //     RESULT closes the threaded branch and the reload branch at once, which
  //     is the only version of this that actually takes the cost off the books.
  //   · COST. This is the one branch where the answer changes anything —
  //     ~$0.53/post of real partner spend. Every other row has already
  //     returned, so no ordinary post pays for the read, and
  //     `isCommunityWoundDown` is a clock comparison after the cutoff.
  //
  // ⛳ THE CHARGE FOLLOWS, IT DOES NOT DIVERGE. `lib/scheduling/hooks.ts` opens
  // every charge site with `if (destination !== "EXTERNAL_SHEET") return` and is
  // handed THIS value, so a post diverted here is not billed for a rail it did
  // not reach — the three-way split this function's docblock enumerates cannot
  // reopen through the override.
  //
  // ⛳ AND IT COSTS THE RELOAD BRANCH NOTHING EXTRA. That branch already holds
  // the row, so the pure half is answered from memory and the indexed
  // membership count is reached only by an account that actually carries a
  // scheduled expiry. Only the THREADED branch pays a read, only until the
  // cutoff, and only on a post that was about to reach the partner.
  const woundDown = windDownRow
    ? communityWindDownPending(windDownRow) &&
      (await hasCatalystMembership(intent.userId, client))
    : await isCommunityWoundDown(intent.userId, client);
  if (woundDown) return "PUBLISH_QUEUE";

  return "EXTERNAL_SHEET";
}

/**
 * ═══ THE BOOSTED CHANGE FREEZE — THE LAST THREE HOURS BELONG TO A HUMAN ════
 *
 * Owner, 2026-08-15: *"if a creator is posting with boosted they should be able
 * to change the posting time 3 hours before, after it's within 3 hours they
 * can't cancel or switch to normal posting or change the posting time"*.
 *
 * ═══ WHY THIS EXISTS, WHICH IS ALSO WHY THE COPY SAYS IT ═══════════════════
 * A boosted post is published BY HAND, by partner staff, off the staff Sheet, on
 * a real device. Inside the last few hours a person may already be holding that
 * device: the account warmed up, the video downloaded, the caption pasted. A
 * change landing then either never reaches them (they are working from the row
 * as it was when they picked it up) or reaches them mid-action. This is not an
 * arbitrary cut-off — it is the only window in which a machine edit can damage a
 * person's work, so the refusals name the person rather than the rule.
 *
 * ⛔ NORMAL POSTS ARE NEVER FROZEN. They publish through the creator's own OAuth
 * on a worker; nobody is standing by, and a change at T-1 minute costs nothing.
 * The gate is `premiumRail`, and it is the ONLY reason this function can ever
 * return non-null.
 *
 * ⚠️ THE NUMBER AND THE PREDICATE NOW LIVE IN `./lead-time.ts`, AND ARE ONLY
 * RE-EXPORTED HERE. Both halves of the boosted three hours (the minimum lead a
 * new post must clear, and the freeze that closes over an existing one) are the
 * same fact, and they were two separate `3 * 60 * 60 * 1000` literals in two
 * files. The move is also what lets the PLANNER read the freeze: this module
 * imports prisma, so no `"use client"` surface could ever import from it, which
 * is why the row's Delete button used to be offered on a post the route was
 * always going to refuse.
 */
export {
  BOOSTED_CHANGE_FREEZE_MS,
  BOOSTED_FREEZE_GRACE_MS,
  boostedChangeFrozenFrom,
} from "./lead-time";
