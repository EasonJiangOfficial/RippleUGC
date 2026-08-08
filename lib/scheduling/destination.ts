/**
 * Shared scheduling layer — PUBLISH DESTINATION seam (LIVE as of Ripple V2).
 *
 * Ripple V2 routes PRO/MAX posts to an external Google Sheet instead of
 * auto-publishing, while LITE keeps publishing through Post-for-Me. That is a
 * decision about WHERE a scheduled post goes, and it needs exactly one home.
 * This is that home, and `lib/plan/publish-routing.ts` — previously inert, with
 * zero consumers — is the tier predicate it consumes.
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
import { needsTrialDecision } from "@/lib/trial-gate";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { missingHandoffSheetEnvVars } from "@/lib/sheets/handoff-config";
import type { ScheduleIntent } from "./types";

/**
 * Where a scheduled post's publish intent is delivered.
 *
 * - `PUBLISH_QUEUE` — a delayed BullMQ `publish-post` job that the Railway
 *   worker picks up and pushes to Post-for-Me / a direct provider. Still the
 *   destination for LITE (spec Q4, verbatim: "for lite it uses postforme
 *   still"), FREE and ADMIN.
 * - `EXTERNAL_SHEET` — Ripple V2 for PRO and MAX: mark the row handed off,
 *   append a row to the staff-operated Google Sheet, and enqueue NOTHING.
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
  extends Pick<ScheduleIntent, "userId" | "hasVideo" | "willPublish"> {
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
}) satisfies Prisma.ScheduledPostUncheckedUpdateInput;

/**
 * The four columns `effectivePlan` needs. Mirrors `EFFECTIVE_PLAN_SELECT`
 * (`lib/plan.ts:143`) exactly — the drift guard in the tests asserts that too,
 * so a column added there cannot be silently missed here.
 */
export const HANDOFF_PLAN_SELECT = {
  plan: true,
  trialEndsAt: true,
  stripeSubscriptionId: true,
  trialDecisionMade: true,
} as const;

export interface HandoffPlanUser {
  /**
   * The RAW column, mirroring `EffectivePlanUser.plan` (lib/plan.ts). It may
   * still hold the `ULTRA` tombstone spec Q17 left in the Postgres enum;
   * `effectivePlanForHandoff` narrows it.
   */
  plan: Plan;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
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
 * Mirrors `effectivePlan`'s spec-Q17 narrowing too: the ULTRA tombstone is
 * translated to MAX by `planTierFromDb`, and the ULTRA passthrough that used to
 * sit beside ADMIN is gone. Routing is unchanged for such a row either way —
 * ULTRA and MAX are both EXTERNAL_HANDOFF — but it now reaches that answer as a
 * MAX row, and is subject to the trial rules like any other MAX row.
 */
export function effectivePlanForHandoff(user: HandoffPlanUser): PlanTier {
  const plan = planTierFromDb(user.plan);
  // ADMIN is an operator-granted tier, never trial-downgraded.
  if (plan === "ADMIN") return plan;
  // Registration sets plan="MAX" and it is NEVER auto-downgraded, so an expired
  // undecided trial must resolve to FREE rather than keep free MAX access.
  if (needsTrialDecision(user)) return "FREE";
  return isTrialActive(user.trialEndsAt) ? "MAX" : plan;
}

function isTrialActive(trialEndsAt: Date | null): boolean {
  if (!trialEndsAt) return false;
  return trialEndsAt.getTime() > Date.now();
}

/**
 * ⛳ EXTENSION POINT 3 of 3 — DESTINATION CHOICE. Spec Q4.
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
  client: Pick<typeof prisma, "user"> = prisma,
): Promise<PublishDestination> {
  if (!intent.willPublish || !intent.hasVideo) return "PUBLISH_QUEUE";

  const user = await client.user.findUnique({
    where: { id: intent.userId },
    select: HANDOFF_PLAN_SELECT,
  });
  if (!user) return "PUBLISH_QUEUE";

  if (!isExternalHandoffPlan(effectivePlanForHandoff(user))) {
    return "PUBLISH_QUEUE";
  }

  // ⚠️ ROLLOUT GATE — READ THIS BEFORE DELETING IT ═══════════════════════════
  // The tier says HAND OFF. Whether we CAN hand off is a separate question, and
  // right now, in every environment that exists, the answer is no: spec Q4
  // records that Google Sheets access is entirely new to this repo — no
  // `spreadsheets` scope is consented anywhere, no service account exists, and
  // `HANDOFF_SHEET_ID` / `HANDOFF_SHEET_REFRESH_TOKEN` are set nowhere.
  //
  // Without this gate, merging Q4 would make EVERY PRO/MAX schedule request
  // throw the instant it deployed — 139 MAX users and 1 PRO user unable to
  // schedule anything, with no staff queue receiving the work either, because
  // the Sheet those posts are "handed to" does not exist. That is strictly
  // worse than the status quo for the owner AND the customer: today those posts
  // publish, and a human queue that nobody can read is not an improvement on
  // that.
  //
  // So the V2 routing ACTIVATES WITH ITS CONFIGURATION. Until the Sheet is
  // provisioned this whole unit is a no-op and the existing publish pipeline
  // serves PRO/MAX exactly as it does today; the moment an operator sets the
  // four variables, handoff begins with no deploy. This is deliberately NOT
  // silent — it is the one case where a PRO/MAX post auto-publishes contrary to
  // Q4, so it says so, names the missing variables, and names the post.
  //
  // ⚠️ The gate is on CONFIGURATION ONLY, and it is checked HERE, at routing
  // time, never inside the delivery path. Once configured, a Sheet write that
  // FAILS must still refuse loudly and leave the post unpublished
  // (`lib/sheets/handoff-writer.ts`) — a transient Google outage must never
  // fall back to auto-publishing.
  const missing = missingHandoffSheetEnvVars();
  if (missing.length > 0) {
    console.warn(
      `[scheduling] post ${intent.userId}/${intent.origin ?? "?"} resolves to the V2 ` +
        `staff-Sheet handoff by plan, but the handoff Sheet is NOT configured ` +
        `on this service (${missing.join(", ")} missing or blank). Falling back ` +
        `to the publish queue — this post WILL auto-publish, which spec Q4 says ` +
        `it should not. Provision the Sheet to activate the handoff.`,
    );
    return "PUBLISH_QUEUE";
  }

  return "EXTERNAL_SHEET";
}
