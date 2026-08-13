/**
 * Shared scheduling layer — vocabulary.
 *
 * WHY THIS LAYER EXISTS
 * ─────────────────────
 * Before this module there was no chokepoint for scheduling. `ScheduledPost`
 * had 6 production row-creators with no shared helper (each hand-rolling its
 * own `buildCreateData` closure), and THREE independent sites hand-rolled the
 * identical five-line "this post will publish" sequence
 * (`jobId` mint → `publishJobId` write → `postQueue.add` → reminder → VA
 * warmup). Threading a credit debit or an alternate publish destination
 * through 14 independent call sites is how you get a half-migrated flow.
 *
 * Every `ScheduledPost` row creation and every publish enqueue now routes
 * through `lib/scheduling/create.ts` and `lib/scheduling/enqueue.ts`.
 *
 * ⚠️ WORKER BOUNDARY — THIS DIRECTORY MUST STAY PRISMA-ONLY.
 * `worker/` runs as a separate Railway process. Nothing under
 * `lib/scheduling/` may import `next/*`, `next-auth`, `NextResponse`, or
 * `react` — directly OR transitively. In particular do NOT import
 * `@/lib/plan`, `@/lib/session`, or `@/lib/auth`: `lib/plan.ts` pulls in
 * `next/server` AND `next-auth`, which is the pre-existing boundary
 * violation at `worker/index.ts` we must not extend.
 * `lib/scheduling/__tests__/import-boundary.test.ts` enforces this by
 * statically walking the real import graph on disk.
 *
 * ⚠️ THERE IS DELIBERATELY NO `index.ts` BARREL.
 * `lib/queue.ts` constructs BullMQ `Queue` objects at module scope, which
 * opens a Redis connection on import. A barrel would drag that into
 * `lib/posts/ensure-daily-rows.ts` (a pure-Prisma planner path that today
 * touches no queue at all) merely because it needs `createScheduledPostRows`.
 * Import the specific submodule you need.
 */
import type { Plan } from "@prisma/client";
import type { PrismaTx } from "@/lib/credits/tx";

/**
 * Which code path is creating/scheduling the row.
 *
 * These are the EIGHT production `ScheduledPost` creators. The set is
 * deliberately closed and exhaustive — a new creator must add a member here,
 * which is what makes "did we forget to route a new path through the layer?"
 * a compile-time question instead of a production incident.
 */
export type ScheduleOrigin =
  /** `POST /api/posts` — the canonical creator path (video + targets + job). */
  | "CREATOR_API"
  /**
   * `POST /api/posts/draft` — a planner "+ Add" shell.
   * DELIBERATELY creates a `SCHEDULED` row with NO video, NO targets and NO
   * publish job (`app/api/posts/draft/route.ts`). The worker's
   * `!post.publishJobId` refusal is what keeps it unpublishable. This is by
   * design, not a bug — do not "fix" it.
   */
  | "CREATOR_DRAFT"
  /** `POST /api/videos/from-drive-batch` — the app's own Drive import screen (runs on Vercel). */
  | "DRIVE_BATCH_IMPORT"
  /** `processDriveWatchFolder` in `worker/index.ts` — Drive watch-folder auto-post. */
  | "DRIVE_WATCH_WORKER"
  /** `lib/ultra/script-drop.ts` — the managed daily script drop (videoless, no job). */
  | "ULTRA_SCRIPT_DROP"
  /** `lib/posts/ensure-daily-rows.ts` — planner grid slots (videoless, no job). */
  | "PLANNER_DAILY_ROWS"
  /**
   * `lib/editor/creator-requests.ts` — owner spec Q12.6's "Add to Post Planner"
   * on a DELIVERED edit request.
   *
   * The SEVENTH creator, and the first one added after the layer existed.
   * Lands WITH a video and WITHOUT targets or a `publishJobId`, so the worker's
   * `!post.publishJobId` refusal keeps it unpublishable until the creator
   * schedules it — which is the action that costs the separate PREMIUM_POST
   * credits, and only if that post opts in to the premium rail.
   * The 8 EDIT credits were already taken at request submission, so this
   * origin must never itself trigger a debit.
   */
  | "EDIT_REQUEST_DELIVERY"
  /**
   * `POST /api/posts/batch-plan` — the "Batch plan vids" card on the composer's
   * fork (owner, 2026-08: a creator posting 3x/day adds rows one at a time).
   *
   * The EIGHTH creator. It mints N planner rows in one request, each of which
   * MAY carry a video (the creator's uploads, or a Drive-folder import) and
   * NEVER carries a `PostTarget` or a `publishJobId`.
   *
   * ⚠️ FREE, AND `EDIT_REQUEST_DELIVERY` IS THE PRECEDENT, NOT `CREATOR_API`.
   * The shape is identical to a delivered edit's row: a video is attached but
   * nothing is scheduled to anywhere, so the worker's `!post.publishJobId`
   * refusal keeps it unpublishable and the posting credit is owed at the moment
   * the creator SCHEDULES it — which `recordScheduledPostPublishable` already
   * collects (see `PROMOTION_SEAM` in ./hooks.ts). Charging here would bill 2
   * credits per row for twenty rows that may never be posted at all, which is
   * the opposite of "planning a row is free".
   *
   * ⚠️ IT IS STILL METERED, JUST NOT IN CREDITS. Every item that carries a video
   * consumes one unit of `PLAN_LIMITS[plan].postsPerDay` — the SAME meter
   * `countPostsCreatedToday` reads — and the route truncates the batch against
   * today's remaining allowance rather than refusing it. See
   * `allocateDayCap` in lib/planner/batch-plan.ts.
   */
  | "BATCH_PLAN";

/**
 * Everything the extension points need in order to decide, without any of
 * them having to re-query. Purely descriptive: constructing an intent has no
 * side effects and asserts nothing.
 */
export interface ScheduleIntent {
  origin: ScheduleOrigin;
  /**
   * The transaction the row insert runs inside, when there is one.
   *
   * ⚠️ THIS IS WHAT MAKES THE CREDIT DEBIT ATOMIC WITH THE POST, and it is the
   * single field a new chargeable call site is most likely to forget. The
   * PREMIUM_POST charge is posted by `recordScheduledPostsCreated` through
   * `debitCreditsInTx` on THIS handle, so the charge and the `ScheduledPost`
   * row commit or roll back together (lib/credits/debit.ts:31). A refusal
   * throws, the caller's transaction unwinds, and there is no half-created
   * post to reconcile.
   *
   * Omitting it on a CHARGEABLE intent for a credit-metered user is a
   * programming error, and `lib/scheduling/hooks.ts` refuses loudly rather
   * than falling back to a non-atomic debit — see `ScheduleChargeUnroutableError`.
   * It is meaningless (and harmless) on a free intent.
   *
   * Typed as `PrismaTx` (lib/credits/tx.ts), which both `prisma` and a
   * `Prisma.TransactionClient` satisfy structurally.
   */
  tx?: PrismaTx | null;
  /**
   * The row owner's **EFFECTIVE** plan (`effectivePlan(user)` from
   * lib/plan.ts) — NOT the raw `User.plan` column. 135 of 139 production MAX
   * users are trial-created and a lapsed trial still STORES `MAX`, so the raw
   * column would meter people the product treats as FREE.
   *
   * Optional because `lib/scheduling` may not import `lib/plan.ts` (it pulls
   * next-auth and would break the worker — see the boundary note above). Every
   * Vercel route supplies it, since they already load `EFFECTIVE_PLAN_SELECT`
   * for other reasons; when it is absent the hook resolves the same answer
   * Prisma-only via `lib/credits/effective-plan.ts`. Absence is a fallback,
   * never a licence to skip the charge.
   */
  plan?: Plan | null;
  /**
   * The row's OWNER (`ScheduledPost.userId`) — i.e. the creator whose plan
   * and (in V2) whose credit balance is at stake. For the worker-side Drive
   * path this is the watch folder's `userId`, NOT an acting session user.
   */
  userId: string;
  campaignId?: string | null;
  /**
   * Does the row land with a video attached? Mirrors the predicate the
   * existing daily post quota already uses (`countPostsCreatedToday` counts
   * only `videoId != null`), so it is the natural discriminator for a
   * "creating a post costs a credit" rule that must not charge for empty
   * planner shells.
   */
  hasVideo: boolean;
  /** Does the row land with at least one `PostTarget`? */
  hasTargets: boolean;
  /**
   * How many `PostTarget` rows (platforms) this row carries or is about to
   * carry. Optional, and correctness ONLY matters when `premiumRail` can be
   * `true` for this intent — every other origin never opts into the premium
   * rail (see `premiumRail` below), so its `PREMIUM_POST` charge is skipped
   * before this value is ever read.
   *
   * ⚠️ ADDED 2026-08-12 FOR PER-PLATFORM PRICING (owner: "0.5 credits for each
   * platform..."). `lib/scheduling/hooks.ts` v3 charges `PREMIUM_POST`
   * `unitCount` credits, ONE PER PLATFORM TARGET, not one flat charge per post
   * — see lib/credits/rates.ts's "FAN-OUT" section. Omitted (⇒ defaults to 1)
   * on every intent that cannot reach the premium rail; the two callers that
   * CAN (`POST /api/posts`, `PATCH /api/posts/[id]`) must supply the real
   * target count or a multi-platform premium post silently under-charges.
   */
  targetCount?: number;
  /**
   * Will this row be enqueued for publish as part of the same operation?
   * False for every videoless shell (draft / script drop / planner slot) and
   * for a post held at `PENDING_APPROVAL` (the brand's approve mints the job
   * later).
   */
  willPublish: boolean;
  /**
   * ⛳ WHICH FULFILMENT RAIL — did this post OPT IN to the PREMIUM (partner)
   * rail? Absent/`false`/`null` all mean the API rail, which is the default for
   * every plan (owner 2026-08-08: *"I keep the normal api posting for all
   * plans"*).
   *
   * ⚠️ THIS ONE FLAG DECIDES BOTH THE DESTINATION AND THE PRICE, AND THAT
   * COUPLING IS THE POINT. `lib/plan/publish-routing.ts`'s
   * `resolvePublishRouting` is the only interpreter of it, and BOTH
   * `lib/scheduling/destination.ts` (does this go to the partner's Sheet?) and
   * `lib/scheduling/hooks.ts` (does this cost 2 `PREMIUM_POST` credits?) call
   * that one function. Deriving either half from the PLAN instead — the pre-
   * 2026-08-08 shape — is how "handed to a partner who charges per platform" and
   * "charged 2 credits" drift apart, in the direction where the work is free.
   *
   * An opt-in from a plan that is not premium-eligible (LITE/FREE/ADMIN) is
   * silently downgraded to the API rail, never refused — see
   * `resolvePublishRouting`.
   *
   * ⚠️ TWO PRODUCTION CALLERS SET IT (2026-08), AND ONLY TWO: `POST /api/posts`
   * and the promotion charge in `PATCH /api/posts/[id]`. Both are fed by the
   * shared composer control (`components/posts/composer/PremiumRailControl.tsx`)
   * and both pass the row's post-write value, so the destination and the charge
   * see the same rail. Every OTHER origin — the Drive batch import, the Drive
   * watch worker, the ULTRA script drop, the planner's daily rows, an
   * edit-request delivery — omits it and stays on the free API rail, which is
   * the documented default (`PREMIUM_RAIL_OPT_IN_DEFAULT`).
   */
  premiumRail?: boolean | null;
  /**
   * ⛳ IS `campaignId`'s CAMPAIGN BOOSTED, RIGHT NOW? Owner, 2026-08-12: premium
   * posting only exists inside a boosted campaign — a normal campaign gets the
   * API rail and nothing else. Threaded EXACTLY like `plan`: the caller's
   * already-resolved read, used by the CREATE-time charge
   * (`isPremiumRailIntent`) and by the destination
   * (`resolvePublishDestination`).
   *
   * ⛔ IT IS NOT WHAT KEEPS THE CHARGE AND THE ROUTING IN AGREEMENT, AND IT
   * NEVER WAS (corrected 2026-08-12). Threading this field only helps a caller
   * that remembers to thread it; absent, each consumer re-derived the answer
   * from its own `loadCampaignBoosted`, and a campaign un-boosted in between
   * routed one way and billed the other. The agreement now comes from
   * `recordScheduledPostPublishable` taking the resolved `PublishDestination`
   * as a required argument — ONE derivation per delivery, consumed by the
   * charge rather than repeated by it.
   *
   * `false` / `undefined` / no `campaignId` all mean "not boosted" — there is
   * no such thing as a premium post with no boosted campaign behind it. Absent,
   * each consumer re-derives it from `campaignId` via
   * `loadCampaignBoosted` (`./destination.ts`), which is one extra read per
   * call rather than a silently wrong answer.
   */
  campaignBoosted?: boolean | null;
}
