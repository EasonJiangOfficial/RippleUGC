/**
 * `POST /api/posts/batch-plan` — mint MANY planner rows in one request.
 *
 * Owner, 2026-08: *a new "Batch plan vids" card on the /posts/create chooser,
 * so a creator can plan MANY videos at once instead of one at a time. Today
 * they add rows one by one — for someone posting 3x/day that is brutal.*
 *
 * ═══ WHAT IT IS, IN ONE LINE ═══════════════════════════════════════════════
 * `POST /api/posts/draft` × N, with a schedule, a per-item outcome, and the
 * day cap applied. Every row it creates is the same shape the "+ Add" button
 * creates — `SCHEDULED`, no `PostTarget`, no `publishJobId` — except that a row
 * MAY arrive with a `videoId` already attached.
 *
 * ═══ WHY IT DOES NOT DOWNLOAD, UPLOAD, OR TOUCH GOOGLE ════════════════════
 * The obvious design — take twenty Drive file ids and import them here, the way
 * `POST /api/videos/from-drive-batch` does — was rejected. That route downloads
 * up to 500 MB PER FILE inside one serverless invocation; at N=20 it is a
 * function timeout with a wholly unpredictable prefix of the batch committed.
 * The deleted `BatchDriveModal` had already worked around exactly this by
 * calling it ONE FILE PER REQUEST from a client loop.
 *
 * So this route takes `videoId`s that ALREADY EXIST, and the browser resolves
 * each source into one before calling it, one item at a time, through the two
 * primitives that already do that job:
 *
 *   upload → `lib/upload/video-upload.ts` (presign / multipart, real progress,
 *            cancellable)
 *   drive  → `POST /api/videos/from-drive` (single share link → `{ videoId }`)
 *
 * The creator therefore sees per-file progress while it happens, a failed file
 * costs only that file, and this route stays a fast, transactional row mint.
 *
 * ⚠️ AND IT IS WHAT KEEPS DRIVE OPTIONAL. The V2 epic deliberately stopped
 * REQUIRING a Drive folder; `BatchDriveModal` made the folder scan step one of
 * a linear flow, so a creator with twenty files on their laptop could not batch
 * at all. Here the two sources are peers — the route cannot even tell them
 * apart, because by the time it runs they are both just a `videoId`.
 *
 * ═══ THE FOUR REFUSALS, AND WHICH ONE LOSES THE BATCH ═════════════════════
 * Exactly ONE class of problem is allowed to refuse the whole request, and it
 * is the one where proceeding would sell the creator something else:
 *
 *   PREMIUM NOT AFFORDABLE / NOT OFFERABLE → 402 / 400, NOTHING CREATED.
 *     The creator was quoted one total for N premium rows before pressing the
 *     button. Planning them anyway on the free API rail delivers a different
 *     product than the one on screen; planning "as many as they can afford"
 *     silently splits their batch across two rails. Both are worse than a
 *     refusal they can act on — the files are still staged in the browser, so
 *     un-marking premium and re-submitting costs one click and no re-upload.
 *
 *   DAY CAP → per item, `DAY_CAP_REACHED`, THE REST STILL PLANNED.
 *     `remainingPostsToday` is the SAME meter `canCreatePost` reads. Seventeen
 *     rows land and three are reported deferred; refusing all twenty because
 *     the eighteenth did not fit is the failure this whole design is against.
 *
 *   ⛔ THERE IS NO TRIAL POST CAP HERE ANY MORE (owner, 2026-08-31: *"theres
 *     no 5 posts and the trial is over, the person can use normal api posting,
 *     they have enough credits for 5 boosted posts"*). This route carried a
 *     403-at-zero / truncate-at-1-to-5 ceiling built on `remainingTrialPosts`,
 *     for the hours the trial ended at "seven days or five videos". Posting on
 *     the API rail is free on every plan, so a trialing creator's fiftieth
 *     batch row costs Ripple nothing.
 *
 *   A LAPSED TRIAL → 403, NOTHING CREATED, on the clock and never on a count.
 *     ⚠️ THIS ROUTE IS WHERE THE REFUSAL LIVES, NOT SOMEWHERE ELSE. Until
 *     2026-08-31 this docblock claimed the lapsed cohort was already caught
 *     "by `canCreatePost` on the single-post path", and it was not: `PATCH
 *     /api/posts/[id]` calls `canCreatePost` only on the draft→real transition
 *     (`videoId && !post.videoId`), and a batch row is minted WITH its video
 *     attached, so it skips that door for the rest of its life. See the guard
 *     itself for the full trace of what a planned row can still become.
 *
 *   EDITOR ASSIGNMENT NOT ALLOWED / NOT AFFORDABLE → 403 / 402, NOTHING CREATED.
 *     Added 2026-08 for the owner's third leg (*"assigning vids for auto
 *     editing"*). The SAME argument as the premium refusal and then some: an
 *     `EditRequest` is CHARGED AT SUBMIT, not quoted for later, so a batch
 *     allowed to run as far as the balance stretches would take real money for
 *     the first few clips and refuse the rest. The Discord membership gate and
 *     the whole-batch credit/trial quote are therefore both proven BEFORE the
 *     first row is inserted. See `evaluateBatchEditAssign`.
 *
 *   A BAD/FOREIGN videoId → per item, `ROW_FAILED`, the rest still planned.
 *   AN INSERT THAT THREW → per item, `ROW_FAILED`, the rest still planned.
 *   AN EDIT REQUEST THAT WAS REFUSED AFTER ITS ROW LANDED → the row stays
 *     `planned` and carries `editFailure`. NOT a failed item: the row is
 *     committed, so re-running it would mint a second one for the same video.
 *
 * ═══ CREDITS: A PLAIN BATCH CANNOT COST ANYTHING ══════════════════════════
 * Not by a rule, by SHAPE. Rows land targetless and unenqueued, and `BATCH_PLAN`
 * is absent from `CHARGEABLE_SCHEDULE_ORIGINS` (lib/scheduling/hooks.ts), so
 * `recordScheduledPostsCreated` returns before it reads a plan or a balance.
 * A `premiumRail: true` mark is stored on the row as INTENT; the PREMIUM_POST
 * debit (0.5 credits per platform) falls due when the creator actually schedules it, via
 * `recordScheduledPostPublishable` (the `PROMOTION_SEAM`). The batch UI quotes
 * that as a future total, which is what it is.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  earliestScheduleMs,
  leadTimeRefusal,
  scheduleLeadTime,
} from "@/lib/scheduling/lead-time";
import { findBoostedSlotProblem } from "@/lib/scheduling/boosted-window";
import { getBoostedLimits } from "@/lib/swello/capabilities";

import { ReferenceVideoType, type Plan } from "@prisma/client";
import { createId } from "@paralleldrive/cuid2";

import { requireSession } from "@/lib/session";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { linkReferenceVideo } from "@/lib/posts/reference-video";
import { newPostRequireApproval } from "@/lib/posts/new-post-defaults";
import {
  claimAskProposal,
  markAskProposalApplied,
  readAskProposal,
  readAskProposalApplyState,
  MAX_ASK_PROPOSAL_ROWS,
  ASK_PROPOSAL_TIMEZONE,
  type AskProposal,
  type AskAddProposal,
  type AskProposalItem,
  type AskProposalSchedule,
} from "@/lib/inspiration/ask-proposal";
// The DST-correct wall-clock rail, shared with the staff handoff sheet — see
// `scheduleProposalTimes`. Pure, no I/O.
import { addCalendarDays, localMinToUtc, parseDateISO } from "@/lib/va/schedule/tz";
import type { CalendarDate } from "@/lib/va/schedule/types";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { CREATIVE_PHASES, type CreativePhase } from "@/lib/planner/creative-phase";
import { PLANNER_OPTIMISTIC_DRAFTS } from "@/lib/feature-flags";
import {
  isCreatorScopedCampaign,
  plannableCampaignWhere,
} from "@/lib/campaigns/creator-scope";
import {
  hasLinkedAccountCampaign,
  LINKED_ACCOUNT_CAMPAIGN_REFUSAL,
} from "@/lib/posts/require-linked-account-campaign";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  remainingPostsToday,
  trialEndedReason,
  type EffectivePlanUser,
} from "@/lib/plan";
import { needsTrialDecision } from "@/lib/trial-gate";
import { resolvePremiumRailGate } from "@/lib/plan/premium-rail-gate";
import { CAMPAIGN_FULFILMENT, boostedDealUncoveredBody } from "@/lib/plan/boosted-campaigns";
import { loadBoostedDealCoverage } from "@/lib/plan/boosted-coverage";
import { resolveCreatorEditRequestGate } from "@/lib/editor/creator-requests";
import { isCreditMeteredUser } from "@/lib/credits/plans";
import { assignBatchEditRequest } from "@/lib/editor/batch-edit-assign";
import {
  batchOperationKey,
  beginBatchOperation,
  claimBatchOperation,
  readBatchOperation,
  releaseBatchOperation,
} from "@/lib/idempotency/batch-operations";
import {
  attachEditRequestToBatchOperation,
  findBatchOperation,
  isDuplicateBatchOperation,
  recordBatchOperation,
} from "@/lib/idempotency/batch-operation-record";
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editor/ingredients";
import {
  DEFAULT_BATCH_INTERVAL_HOURS,
  MAX_BATCH_ITEMS,
  STALE_PROPOSAL_MESSAGE,
  allocateDayCap,
  dayCapMessage,
  evaluateBatchEditAssign,
  evaluateBatchPremium,
  isValidReferenceUrl,
  resolveRowDeal,
  retryableRefs,
  spreadSchedule,
  summarizeBatch,
  type BatchOutcome,
} from "@/lib/planner/batch-plan";

// ─── Schema ────────────────────────────────────────────────────────────────

const itemSchema = z.object({
  /**
   * The CLIENT's stable key for this item, echoed back on the outcome.
   *
   * Opaque to the server and deliberately not an index: the retry pass
   * re-submits only the failures, so position is not stable across attempts and
   * matching outcomes by index would re-label rows after the first retry.
   */
  ref: z.string().min(1).max(128),
  /**
   * The already-created `Video` row. Optional — a batch of pure planner shells
   * (no footage yet, the Plan path's normal case) is legitimate and is the
   * cheapest possible thing this endpoint can do.
   */
  videoId: z.string().min(1).optional(),
  /**
   * The row's caption. Empty is fine; `lib/planner/post-title.ts` names it.
   *
   * ⛳ `[Tutorial] ` IS A SYSTEM-OWNED PREFIX HERE TOO (2026-08-14). This
   * route is FREE at creation by shape (`BATCH_PLAN` is absent from
   * `CHARGEABLE_SCHEDULE_ORIGINS` — see the header), so it cannot reproduce
   * the "charged, no rail, no refund" money defect on its own. It could
   * still MINT the prefix the PATCH promotion guard and the tutorial-cleanup
   * janitor both treat as a fact about the row, permanently freezing a
   * planner shell the creator can never finalize. Same rule, same message,
   * as `POST /api/posts` and `PATCH /api/posts/[id]` — the prefix stays
   * system-owned at every door, not just the chargeable ones.
   */
  description: z.string().max(2200).optional().refine(
    (val) => val === undefined || !val.startsWith("[Tutorial] "),
    { message: "Captions cannot start with \"[Tutorial] \" — that prefix is reserved for the onboarding demo." },
  ),
  scheduledAt: z.string().datetime(),
  /**
   * ⛳ THIS ROW'S UGC DEAL, overriding the batch's (owner, 2026-08-10:
   * *"campaign should be adjustable per video for batch upload"*).
   *
   * Omitted means "follow the batch", which is what almost every row does — the
   * absence IS the default, so there is no reconciliation between a row that
   * chose and a row that did not. Every distinct id here is ownership-checked
   * with exactly the same query the batch-level one gets: a per-row id is
   * client input and must not be a way around that check.
   *
   * ⚠️ `null` IS A THIRD, DISTINCT ANSWER: the creator explicitly picked "No
   * UGC Deal" for this row. `.nullish()` rather than `.optional()` is what lets
   * the wire carry that choice at all — while it was merely optional, the only
   * shapes were "an id" and "absent", so an explicit no-deal was indistinguish-
   * able from never having chosen and `resolveRowDeal`'s fallback handed the
   * row the batch's deal. With a brand-owned batch deal that silently moves the
   * row onto `postNeedsApproval`'s BRAND branch, which never reads the
   * creator's own `creatorRequireApproval`.
   */
  campaignId: z.string().min(1).nullish(),
  /**
   * ⛳ THE RAIL, PER ITEM. Boolean presence matters: explicit false is a
   * creator's Normal choice, while omission preserves the legacy campaign
   * default for older clients.
   */
  premiumRail: z.boolean().optional(),
  /**
   * ⛳ SEND THIS CLIP TO THE EDITORS (owner: *"assigning vids for auto
   * editing"*). Per item, because a creator marks SOME of a batch, not all of
   * it. Sent only when marked; omitted means a plain planner row, exactly as
   * before this field existed.
   *
   * ⚠️ NOT LIKE `premiumRail`, WHICH IS STORED INTENT. This one SPENDS: it
   * raises a real `EditRequest` through `createEditRequest`, which debits the
   * creator inside the transaction that creates it. See the batch quote below.
   */
  autoEdit: z.boolean().optional(),
  /**
   * ⛳ THE ORGANISER'S GROUPING, ON THE WIRE (owner, 2026-08-12: *"theres a
   * organzing tool that assigns clips to certain videos so the editors know
   * what clips to use for the video"*).
   *
   * When auto-editing is ON, an item is not a file — it is a VIDEO the creator
   * assembled out of raw material, and these are the storage keys they filed
   * under it. They were uploaded by the browser through
   * `POST /api/editing/requests/upload-url`, so they already live under
   * `edit-requests/<userId>/…`; `verifyIngredientObjects` re-asserts that prefix
   * per key, which is what stops a hand-built request naming someone else's
   * object. There is no `videoId` on such an item — no `Video` row exists yet,
   * and the editor's finished cut is what lands on the row later.
   *
   * ⚠️ THE CAP IS THE EDIT REQUEST'S, NOT A NEW ONE. A group IS one request, so
   * it can hold at most `MAX_INGREDIENTS_PER_REQUEST` files — refused HERE as
   * well as at submit, because the alternative is quoting a creator for a batch
   * the domain layer then rejects group by group.
   */
  assetPaths: z
    .array(z.string().trim().min(1).max(1024))
    .max(MAX_INGREDIENTS_PER_REQUEST)
    .optional(),
  /**
   * ⛳ THIS VIDEO'S OWN REFERENCE LINK, overriding the batch's (owner,
   * 2026-08-16: every video in a bulk send gets its own reference video).
   *
   * Omitted means "follow the batch" — the same convention `campaignId` above
   * already uses, so the absence IS the default and there is nothing to
   * reconcile between a video that chose and one that did not. A batch where
   * nobody overrode anything is byte-for-byte the payload this route took
   * before the field existed, which is what keeps
   * `lib/planner/batch-plan-run.ts` (the composer's Plan and Post paths, which
   * send only the batch-level link) working unchanged.
   *
   * ⚠️ PRESENT-BUT-UNOPENABLE IS NOT "ABSENT". Blank or whitespace is refused
   * at the schema by `.trim().min(1)`; a non-blank value that is not an http(s)
   * URL is refused below by `isValidReferenceUrl`, NOT quietly replaced by the
   * batch default. Falling back would hand the editors a reference the creator
   * never picked for this video.
   */
  referenceVideoId: z.string().trim().min(1).max(255).optional(),
})
  /**
   * ⛳ STRICT, BECAUSE SILENCE WAS THE FAILURE MODE.
   *
   * Zod objects are NON-strict by default, so a caller that sends a key this
   * item does not declare gets a success and a planner row while that key is
   * dropped ON THE FLOOR with no error anywhere — the creator is told
   * "planned" and gets something else. A loud 400 naming the unknown key is
   * the honest answer; a quiet 200 is a lie.
   *
   * ⚠️ THIS WAS LOST IN THE RESTORE AND IS PUT BACK, NOT INVENTED. It was
   * added in cb20916b6 ("stop the silent field strip") and `restore(batch-plan)`
   * d3535323a replaced the file wholesale with V2's, which never had it. The
   * REASON it was added there (V2's `autoEdit` / `assetPaths` / `premiumRail`
   * were missing from the stripped route) is gone — this route declares them
   * all — but the property it bought is orthogonal to that and still holds:
   * an unknown key is a refusal, never a silent drop. Every shipped caller
   * (`lib/planner/batch-plan-run.ts`, `NewVideoComposer`, `AutoEditSendForms`,
   * `AskProposalCard`, and `expandProposalItems`' own body) sends only keys
   * declared here — checked before this was re-armed.
   */
  .strict();

const schema = z.object({
  /**
   * ⛳ THE CLIENT'S LOGICAL OPERATION ID FOR THIS RUN (2026-08, Codex HIGH).
   *
   * Minted once when the batch is staged and re-sent UNCHANGED by every retry.
   * With each item's `ref` it forms `(userId, batchRunId, ref)` — the identity
   * that lets a replay return the ORIGINAL planner row and edit request instead
   * of minting a second row and taking a second 4-credit `EDIT` debit.
   *
   * Optional: without it the identity degrades to `(userId, ref)`, which is
   * still stable across a retry because `ref` is minted at staging time and
   * every retry path preserves it. `BatchPlanPanel` does not send one yet.
   */
  batchRunId: z.string().min(1).max(64).optional(),
  campaignId: z.string().min(1).optional(),
  /**
   * THE BATCH'S DEFAULT reference link — used by every `autoEdit` item that
   * did not send its own, and meaningless when nothing is marked.
   *
   * ⚠️ IT IS NO LONGER THE ONLY ONE (owner, 2026-08-16). `itemSchema.
   * referenceVideoId` overrides it per video; this stays because a creator
   * cutting ten clips from ONE reference should still type it once. What is
   * required is not this field but the RESOLUTION: every marked item must end
   * up with an openable link, its own or this one — see `resolveItemReference`
   * and the `NO_REFERENCE_VIDEO` refusal below.
   *
   * `EditRequest.referenceVideoId` is NOT NULL by design (Q12.3), so every
   * request needs one; asking per clip would be N pastes, which is precisely
   * the one-at-a-time chore batching exists to remove. The two existing
   * reference pickers (`InspirationPickerPanel`, `ReferenceFromUrlInput`) both
   * PATCH an existing post, so neither can run before this request has created
   * any — hence a plain link, stored verbatim with a null
   * `referenceVideoType`, which is the shape the editor board already renders
   * as a hyperlink.
   */
  referenceVideoId: z.string().trim().min(1).max(255).optional(),
  /**
   * ⛳ ONE BRIEF FOR THE WHOLE BATCH (owner, 2026-08-12: reference video plus
   * "notes for the editor"). Batch-level for the same reason the reference is:
   * asking per video would be N essays, which is the one-at-a-time chore
   * batching exists to remove. Bounded by the same 5000 the single-request
   * route uses, so the two cannot drift into a silent 400.
   */
  notes: z.string().max(5000).optional(),
  /**
   * ⛳ THE PLANNER STAGE EVERY ROW IN THIS BATCH LANDS IN (owner, on the Ripple
   * agent: *"allow it to move to posted or any status, maybe the creator posted
   * it off platform or something"*).
   *
   * Batch-level, not per item, for the reason `notes` is: a creator says "add
   * these as filming", never row by row. Omitted keeps the column default,
   * which is the payload every existing client already sends.
   *
   * ⛔⛔ `POSTED` IS NOT A LABEL HERE. IT IS A STATUS DECISION. READ `phaseRow`
   * BELOW BEFORE CHANGING THIS FIELD OR ITS TYPE.
   */
  creativePhase: z.enum(CREATIVE_PHASES).optional(),
  items: z.array(itemSchema).min(1).max(MAX_BATCH_ITEMS),
})
  // Batch-level counterpart of the item-level `.strict()` above, and restored
  // with it: a batch key this route does not declare must be refused, never
  // dropped. `proposalId` is not listed and does not need to be — the confirm
  // door consumes it and hands this schema a body it built itself.
  .strict();

/**
 * The phase this batch asked for → the two columns the row is BORN with.
 *
 * ═══ ⛔ WHY `POSTED` MOVES `status`, AND WHY THAT IS THE WHOLE FEATURE ═══════
 * `creativePhase` is a planner LABEL and nothing in the publishing pipeline
 * reads it — verified, not assumed: `canEnqueue`
 * (app/api/posts/[id]/route.ts) and `publishableWhere`
 * (lib/posts/recover-scheduled.ts) contain no `creativePhase` clause, and the
 * worker only ever WRITES it, from a real publish outcome
 * (`creativePhaseForPublishOutcome`, worker/index.ts).
 *
 * So a row that merely SAID `POSTED` would still be an ordinary future-dated
 * `SCHEDULED` row. A creator telling the agent "I already posted these myself"
 * would get a planner that agrees with them and a pipeline that does not — and
 * the failure is not theoretical:
 *
 *   • the creator attaches a video and accounts from the slideout (the row
 *     reads POSTED, so they are not warned), and `canEnqueue` publishes it; or
 *   • `recoverDriveTargetlessShells` (lib/drive/recover-targetless-shells.ts)
 *     claims `status: { in: ["SCHEDULED", "PENDING_APPROVAL"] }, targets:
 *     { none: {} }`, MINTS targets from the campaign's Drive watch folder and
 *     re-enqueues the publish. ⚠️ TARGETLESSNESS IS NOT PROTECTION — that sweep
 *     exists precisely to give a targetless row targets.
 *
 * Either way Ripple posts a second copy of a video that is already live, to a
 * real audience. That is the hazard this function closes.
 *
 * ═══ WHY `PUBLISHED`, AND NOT `CANCELLED` ═══════════════════════════════════
 * Both are excluded by every pickup path and both are terminal in BOTH
 * transition maps (`PUBLISHED: []`, `CANCELLED: []` — lib/posts/status-
 * transitions.ts), so either would stop the publish. `PUBLISHED` is chosen
 * because it is the pairing the SCHEMA ITSELF documents: *"The worker
 * auto-syncs `POSTED` when `status` flips to PUBLISHED or PARTIALLY_PUBLISHED"*
 * (prisma/schema.prisma, `ScheduledPost.creativePhase`). This path states the
 * same fact the worker would have stated, from the creator instead of from a
 * publish. `CANCELLED` would render a "Cancelled" row wearing a "Posted" pill —
 * two contradictory facts on one row, to stop a publish that `PUBLISHED`
 * already stops.
 *
 * Three independent things then hold, and only the first was designed for:
 *   1. `canEnqueue` requires `status === "SCHEDULED"`; no actor can move
 *      `PUBLISHED` anywhere (both matrices are empty for it).
 *   2. `editableStatuses` (app/api/posts/[id]/route.ts) is `["SCHEDULED",
 *      "FAILED", "PENDING_APPROVAL", "REJECTED"]`, so a later PATCH cannot add
 *      a video, accounts or a schedule to the row at all — it 409s. Only the
 *      creativePhase/sortOrder planner bypass gets through.
 *   3. The worker's own idempotent skip returns early on `PUBLISHED`, so even a
 *      hand-crafted job publishes nothing.
 *
 * ═══ NO PAYOUT IS INVENTED BY THIS ══════════════════════════════════════════
 * `lib/pay-cycle-service.ts` selects `status: { in: ["PUBLISHED",
 * "PARTIALLY_PUBLISHED"] }` — but ALSO `targets: { some: { … publishedAt:
 * { gte, lt } } }`. These rows are targetless, so they match zero targets and
 * earn zero. Checked because "mark it published" and "money" in one sentence
 * is worth checking, not because it was in doubt.
 *
 * ═══ `ERROR` IS ACCEPTED AS A PURE LABEL, AND THAT IS DELIBERATE ════════════
 * `ERROR` normally means "a publish was attempted and went wrong" — the worker
 * writes it from a partial publish. On a brand-new row nothing was ever
 * attempted, so the label is, strictly, not yet true of anything.
 *
 * It is still stored as-is, with `status` untouched, because the honest reading
 * of the owner's "or any status" is that the planner is the CREATOR'S board:
 * they may be tracking a failure that happened somewhere Ripple cannot see, the
 * same off-platform reality `POSTED` exists for. And it costs nothing — no
 * publish path reads `creativePhase` (see above), so an ERROR row behaves
 * exactly like a NOT_STARTED one and stays fully editable. Should the row later
 * publish for real, the worker overwrites the phase from the actual outcome,
 * which is the correct self-healing.
 *
 * ⛔ THE ASYMMETRY IS THE POINT: `POSTED` gets a status because leaving it a
 * label RISKS A DOUBLE POST; `ERROR` does not, because leaving it a label risks
 * nothing. Do not "make ERROR consistent" by giving it `FAILED` — that would
 * put the row in the retry sweep's reach for a publish that never happened.
 *
 * ponytail: the POSTED row is unpublishable FOREVER, by design. A creator who
 * mislabels deletes the row and re-adds it; there is no un-post. Give
 * `PUBLISHED` a user transition back to `SCHEDULED` only if that turns out to
 * hurt, and never without re-reading `USER_TRANSITIONS`.
 */
function phaseRow(phase: CreativePhase | undefined): {
  creativePhase: CreativePhase;
  status: "SCHEDULED" | "PUBLISHED";
} {
  const creativePhase = phase ?? "NOT_STARTED";
  return { creativePhase, status: creativePhase === "POSTED" ? "PUBLISHED" : "SCHEDULED" };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE CONFIRM DOOR — an ALTERNATE BODY, not an alternate route
// ═══════════════════════════════════════════════════════════════════════════

/**
 * `{ proposalId, exclude? }` turns a stored Ask-agent proposal
 * (lib/inspiration/ask-proposal.ts) into real planner rows.
 *
 * ═══ WHY IT IS THIS ROUTE AND NOT A NEW ONE ════════════════════════════════
 * A dedicated `/api/inspiration/ask/proposal/[id]/confirm` would have to
 * re-implement, and thereafter keep in step with, EVERY guard already standing
 * between a request and a `ScheduledPost` row. Sending the agent path down the
 * SAME function body inherits all of them for free and — more importantly —
 * UNFORGETTABLY: a guard added to this route tomorrow covers the agent door on
 * the day it is written, with nobody having to remember there are two doors.
 *
 * Inherited, and each one verified against THIS branch (see the report):
 *   • the `PLANNER_OPTIMISTIC_DRAFTS` kill switch (checked before anything)
 *   • session + the 20/hour rate limit
 *   • campaign ownership + the org-root refusal, re-run on the STORED deal
 *   • the linked-accounts gate, applied per item
 *   • day-cap allocation and the trial-budget truncation — ⚠️ BOTH INERT HERE,
 *     see `expandProposalItems`
 *   • `createScheduledPostRow`, so the static charge-call-site scan still sees
 *     every row this file mints
 *   • `(userId, "batch-plan", batchRunId, ref)` — the durable idempotency
 *     record, written inside the row's own transaction
 *
 * ⛳ AND THE IDENTITY IS FREE TOO. `batchRunId` is the `proposalId` and the
 * item refs are the ones the STORE minted (`${proposalId}:${i}`, never
 * client-supplied), so the existing `@@unique` already rolls a duplicate back
 * in Postgres. That is the SECOND layer; the first is `claimAskProposal`'s
 * pre-write `SET NX`. No third mechanism is added here, and none is needed.
 */
const confirmSchema = z.object({
  proposalId: z.string().min(1).max(64),
  /**
   * Refs the creator un-ticked before pressing the button.
   *
   * ⛳ IT MAY ONLY SHRINK THE SET, and every ref must be one the STORE minted —
   * an unknown ref is a 400, never an ignored line. Shrinking cannot widen the
   * blast radius because every guard below already ran over the superset; the
   * refusal exists so a mistyped or stale ref fails loudly instead of silently
   * planning the whole list.
   *
   * Bounded by `MAX_ASK_PROPOSAL_ROWS` because a proposal cannot hold more than
   * that, so a longer exclude list is by construction not about this proposal.
   */
  exclude: z.array(z.string().min(1).max(128)).max(MAX_ASK_PROPOSAL_ROWS).optional(),
});

/** What the tail of POST needs to finish a confirm after the rows are minted. */
interface ConfirmContext {
  readonly proposal: AskAddProposal;
  /** The kept items, in proposal order — what the loop below actually planned. */
  readonly items: readonly AskProposalItem[];
}

/**
 * The stored item's corpus → the `ScheduledPost` reference kind it links to.
 *
 * ⛳ KEYED BY `referenceType`, WHICH IS THE FIELD THE STORE ACTUALLY WRITES.
 * The V2 shape called this pair `source` / `videoId`; `AskProposalItem` now
 * carries `referenceType` / `referenceId` and BOTH ARE NULLABLE, because "no
 * reference video" is a legitimate proposed row (the card says so). A null
 * type is therefore NOT a failure — it links nothing and reports nothing.
 */
const REFERENCE_TYPE_BY_SOURCE: Readonly<
  Record<NonNullable<AskProposalItem["referenceType"]>, ReferenceVideoType>
> = {
  TREND_VIDEO: ReferenceVideoType.TREND_VIDEO,
  PUBLIC_CREATOR_VIDEO: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
  // ⚠️ `TRENDING_FORMAT_EXAMPLE` IS ABSENT ON PURPOSE. `ReferenceVideoType` has
  // exactly two members (prisma/schema.prisma), so a format-example citation
  // has nothing to link to. Its row is still planned; it carries a
  // `referenceFailure` rather than silently pointing at the wrong corpus.
};

/**
 * The ET wall-clock window a scheduled day's rows are spread across — 09:00 to
 * 21:00, twelve hours.
 *
 * Not midnight-to-midnight, which would put rows at 03:00 for any `perDay`
 * above about four, and not a narrow band either: at the ceiling of 20 a day it
 * still leaves 36 minutes between rows. It is a POSTING day, so it is the hours
 * a person posts in.
 *
 * ⚠️ 09:00 IS ALSO WHY NO SPRING-FORWARD CASE IS NEEDED. `localMinToUtc` throws
 * on a wall time that does not exist (02:00–03:00 ET on the transition day);
 * every slot this produces is inside 09:00–21:00, so the gap is unreachable.
 * The `catch` below exists anyway, and abandons the whole schedule rather than
 * emitting one wrong instant — see `scheduleProposalTimes`.
 */
const PROPOSAL_DAY_START_MIN = 9 * 60;
const PROPOSAL_DAY_END_MIN = 21 * 60;

/**
 * The stored schedule → one UTC instant per row, or `null` to fall back.
 *
 * ═══ WHY IT IS CALENDAR ARITHMETIC AND NOT `+ 24h` ══════════════════════════
 * Each row's day is computed as a CALENDAR date (`addCalendarDays`) and only
 * then materialised into an instant in `ASK_PROPOSAL_TIMEZONE`. Adding
 * 86_400_000 ms per day instead would be an hour wrong on either side of a DST
 * transition — the creator asked for "9am each day", and 9am is a wall clock,
 * not a duration. `localMinToUtc` is the same DST-correct rail `utcToEtCells`
 * and the handoff sheet already use, so a planner row and its staff sheet cell
 * cannot disagree about which day it is.
 *
 * ═══ THE ORDER IS TOTAL AND CARRIES NO `now` ════════════════════════════════
 * Row `i` takes day `floor(i / perDay)` and slot `i % perDay`, so times rise
 * strictly: within a day by the slot step, across days because 21:00 precedes
 * the next 09:00. Nothing here reads the clock, so two renders of the same
 * proposal produce the same instants and the rows cannot reshuffle.
 *
 * ⛳ AND NOTHING HERE CLAMPS, because nothing here can need to.
 * `normalizeProposalSchedule` stores only dates strictly AFTER today in this
 * zone, and a proposal expires in an hour, so the earliest slot a stored
 * schedule can name is at least eight hours after the last moment its button
 * still works. See that function for why "tomorrow at the earliest" is the rule.
 */
function scheduleProposalTimes(
  schedule: AskProposalSchedule,
  count: number,
): string[] | null {
  if (count <= 0) return null;
  let start: CalendarDate;
  try {
    start = parseDateISO(schedule.startDate);
  } catch {
    // A blob whose date this cannot read is a blob from a version that stored
    // something else. Fall back rather than throw: the confirm still works.
    return null;
  }
  const perDay = Math.max(1, Math.floor(schedule.perDay));
  const step =
    perDay > 1 ? (PROPOSAL_DAY_END_MIN - PROPOSAL_DAY_START_MIN) / perDay : 0;

  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const cal = addCalendarDays(start, Math.floor(i / perDay));
    const min = PROPOSAL_DAY_START_MIN + Math.round((i % perDay) * step);
    try {
      out.push(localMinToUtc(cal, min, ASK_PROPOSAL_TIMEZONE).toISOString());
    } catch {
      // Unreachable at 09:00–21:00 (see the constants). If it ever fires,
      // abandon the WHOLE schedule — a partial one would put some rows on the
      // asked-for days and the rest an hour from now, which is the one outcome
      // worse than plainly falling back.
      return null;
    }
  }
  return out;
}

/**
 * The stored proposal → this route's OWN `items` shape.
 *
 * ⚠️⚠️ THE DAY CAP DOES NOT BOUND THIS BRANCH, AND `MAX_ASK_PROPOSAL_ROWS` IS
 * THE ONLY THING THAT DOES. Verified, not assumed: `remainingPostsToday` reads
 * `countPostsCreatedToday` (lib/plan.ts), which counts only rows whose
 * `videoId` IS NOT NULL. An inspiration video is a `TrendVideo` /
 * `PublicCreatorVideo`, NOT a `Video`, so these rows land videoless — the
 * `videoedIndices` list below is EMPTY, `allocateDayCap` denies nothing, and
 * the trial-budget refusal (also videoed-rows-only) never fires either.
 *
 * That is CORRECT — a videoless planner shell has never metered against
 * `postsPerDay` on any path, and inventing a stricter cap here would be a rule
 * no other create door applies. But it means the volume ceiling on the whole
 * agent path is `MAX_ASK_PROPOSAL_ROWS` (20) and nothing else. ⛔ Removing that
 * constant leaves NOTHING catching an agent that names two hundred videos.
 *
 * ⛳ `description: ""` IS LOAD-BEARING, not a placeholder. `linkReferenceVideo`
 * fills the caption from the reference video's own caption ONLY while the
 * column is still empty, so writing anything here would suppress it.
 */
function expandProposalItems(
  proposal: AskAddProposal,
  items: readonly AskProposalItem[],
): z.input<typeof schema> {
  // The schedule the agent asked for, when it asked for one — otherwise one
  // hour out, then the batch panel's own default spacing, the same
  // `spreadSchedule` the manual batch uses, so twenty confirmed rows do not
  // land on one instant and become twenty rows to re-time by hand.
  const times =
    (proposal.schedule
      ? scheduleProposalTimes(proposal.schedule, items.length)
      : null) ??
    spreadSchedule({
      startISO: new Date(Date.now() + 3_600_000).toISOString(),
      intervalHours: DEFAULT_BATCH_INTERVAL_HOURS,
      count: items.length,
    });
  return {
    // ⛳ THE PROPOSAL *IS* THE RUN. See `confirmSchema`.
    batchRunId: proposal.id,
    ...(proposal.campaignId ? { campaignId: proposal.campaignId } : {}),
    // Absent on a blob minted before the field existed, and `undefined` then
    // means the column default — the same truthiness treatment `schedule`
    // above gets, and for the same Redis reason. See `AskProposal.phase`.
    ...(proposal.phase ? { creativePhase: proposal.phase } : {}),
    items: items.map((item, i) => ({
      ref: item.ref,
      description: "",
      scheduledAt: times[i]!,
    })),
  };
}

/**
 * Everything the confirm branch does BEFORE the shared body runs: re-authorise,
 * load, bound the exclude list, and take the claim.
 *
 * Returns either a response to send as-is, or the context + the plain body the
 * rest of POST already knows how to handle.
 *
 * ⛳ READ, THEN VALIDATE, THEN CLAIM — in that order, and the order is the
 * design. Claiming first would let a bad `exclude` (or an already-applied
 * proposal) burn the claim and leave the proposal reading `"applying"` for two
 * minutes over a client mistake that committed nothing. Reading first also
 * makes requirement 5 fall out for free: `"applied"` is answered from the
 * RECORDED summary before the exclude list is even looked at, so a second
 * click with a SHORTER list can never mint the rows the first one excluded.
 */
async function openConfirmDoor(
  body: unknown,
  userId: string,
): Promise<{ response: NextResponse } | { response: null; confirm: ConfirmContext; body: z.input<typeof schema> }> {
  const parsed = confirmSchema.safeParse(body);
  if (!parsed.success) {
    return {
      response: NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 },
      ),
    };
  }
  const { proposalId } = parsed.data;

  // ⛳ RE-AUTHORISE AT CLICK TIME, NEVER AT PROPOSAL TIME. The proposal may be
  // an hour old (`ASK_PROPOSAL_TTL_SECONDS`) and the world moves faster than
  // that: a creator who was eligible when the agent answered may have
  // downgraded, lapsed a trial, or had their campaign archived since. The plain
  // batch path keeps `requireSession` alone — this gate is added on the
  // proposal branch ONLY, because the Ask agent that produced the proposal is
  // itself behind `requireSoftwareFeatureUser` and confirming its output must
  // not be a way around a gate the asking was subject to.
  const gate = await requireSoftwareFeatureUser();
  if (gate.error) return { response: gate.error };

  // ⛳ AND NOT WHILE LOGGED IN AS SOMEBODY ELSE (admin "Log in as").
  //
  // The plain batch path deliberately does NOT carry this guard, and the
  // difference is the whole reason it is here: a plain batch is a human staging
  // files in THAT browser session, so a support admin who plans a row is doing
  // a visible thing they just typed. A confirm REPLAYS A STORED INSTRUCTION the
  // creator's agent minted up to an hour ago. The button IS the creator's
  // assent; an admin pressing it manufactures assent the creator never gave,
  // for rows that then look exactly like the creator's own. That is the same
  // class as the stored payment instruments this guard already covers.
  //
  // It costs a support admin nothing they should have: the recovery is to tell
  // the creator to press their own button.
  const impersonating = await guardAdminImpersonation();
  if (impersonating) return { response: impersonating };

  const lookup = await readAskProposal(proposalId, userId);
  // ⛳ EVERY failure mode of the store — gone, unreadable, wrong owner — is one
  // 410 and one plain sentence. Never a partial apply, and never a rebuild from
  // anything the client sent: the client sent an ID, and that is all it can send.
  if (lookup.status === "expired") {
    return {
      response: NextResponse.json({ error: STALE_PROPOSAL_MESSAGE }, { status: 410 }),
    };
  }

  // ⛳ THE APPLY STATE IS A SEPARATE KEY, SO IT IS A SEPARATE READ.
  // `readAskProposal` narrowed to `expired | pending` (it reads the BLOB); the
  // `applying` / `applied` marker lives in its own key and only
  // `readAskProposalApplyState` can see it. Asked HERE — before the exclude
  // list is even looked at — because that ordering is the whole mechanism
  // behind requirement ①: a second click carrying a SHORTER exclude list is
  // answered from the RECORDED summary and can never mint a row the first
  // click excluded.
  const applyState = await readAskProposalApplyState(proposalId);
  if (applyState?.status === "applied") {
    return { response: appliedResponse(proposalId, applyState.summary) };
  }
  if (applyState?.status === "applying") return { response: applyingResponse() };

  // ⛔ A REMOVAL PROPOSAL IS NOT CONFIRMED AT THIS DOOR. This route only ever
  // MINTS rows; `AskRemovalProposal` asks for rows to be deleted or detached
  // and is applied by the card's own delete/detach doors. Refused with the
  // same neutral 410 the store's other dead ends give, so a mis-routed
  // proposal id cannot half-apply as an add.
  //
  // ⚠️ `=== "remove"`, NOT `!== "add"`: a blob minted before `kind` existed
  // carries no `kind` at all and is an ADD. See the legacy-blob case.
  if (lookup.proposal.kind === "remove") {
    return {
      response: NextResponse.json({ error: STALE_PROPOSAL_MESSAGE }, { status: 410 }),
    };
  }
  const proposal: AskAddProposal = lookup.proposal;

  const stored = new Map(proposal.items.map((i) => [i.ref, i]));
  const exclude = parsed.data.exclude ?? [];
  const unknown = exclude.filter((ref) => !stored.has(ref));
  if (unknown.length > 0) {
    return {
      response: NextResponse.json(
        {
          error: "That list doesn't match the suggestion. Reload it and try again.",
          code: "UNKNOWN_PROPOSAL_REF",
        },
        { status: 400 },
      ),
    };
  }
  const excluded = new Set(exclude);
  const keep = proposal.items.filter((i) => !excluded.has(i.ref));
  if (keep.length === 0) {
    // Nothing left to plan. Refused BEFORE the claim, so un-ticking everything
    // by accident does not spend the proposal.
    return {
      response: NextResponse.json(
        { error: "Pick at least one video to add.", code: "EMPTY_CONFIRM" },
        { status: 400 },
      ),
    };
  }

  // ⛳ NOW take the claim — a pre-write `SET NX`, which is what makes a double
  // confirm safe. Exactly one of N concurrent clicks wins; the losers land on
  // the same three answers as above. No second idempotency mechanism is layered
  // on top of it (the durable `(userId, flow, batchRunId, ref)` record below is
  // not a second mechanism — it is the per-ROW one this route already had).
  const claim = await claimAskProposal(proposalId, userId);
  if (claim.status === "expired") {
    return {
      response: NextResponse.json({ error: STALE_PROPOSAL_MESSAGE }, { status: 410 }),
    };
  }
  if (claim.status === "applied") return { response: appliedResponse(proposalId, claim.summary) };
  if (claim.status !== "claimed") return { response: applyingResponse() };
  // Same blob, same key, read microseconds apart — but the claim's type is the
  // wide union, so the ADD narrowing is restated rather than asserted.
  if (claim.proposal.kind === "remove") {
    return {
      response: NextResponse.json({ error: STALE_PROPOSAL_MESSAGE }, { status: 410 }),
    };
  }
  const claimed: AskAddProposal = claim.proposal;

  return {
    response: null,
    confirm: { proposal: claimed, items: keep },
    body: expandProposalItems(claimed, keep),
  };
}

/** The recorded outcome, replayed to every confirm after the first. */
function appliedResponse(
  proposalId: string,
  summary: { createdPostIds: string[]; skippedRefs: string[] },
): NextResponse {
  // ⚠️ NO `outcomes` HERE, and that is not an oversight. `AskProposalSummary`
  // records ids, not per-item reasons, so a replay can say WHAT was planned but
  // not why the rest was not. Reconstructing reasons would mean re-running the
  // guards against today's world and reporting them as if they were the
  // original answer — a plausible-looking lie about a decision made earlier.
  return NextResponse.json({ proposalId, applied: true, ...summary }, { status: 200 });
}

/** Another click is mid-write. Retryable, and the retry resolves to a replay. */
function applyingResponse(): NextResponse {
  return NextResponse.json(
    {
      error: "These are still being added. Give it a moment, then refresh.",
      code: "CONFIRM_IN_FLIGHT",
    },
    { status: 409 },
  );
}

/**
 * After the rows commit: attach each one's inspiration video, record the
 * outcome, answer.
 *
 * ⛳ THE REFERENCE IS ATTACHED HERE, AFTER THE COMMIT, BY DIRECT CALL — never
 * over HTTP to `PATCH /api/posts/[id]/reference`, which would re-do auth for a
 * request we are already inside. `linkReferenceVideo` reads the transcript and
 * caption FROM THE SOURCE ROW ITSELF, so the script on a planner row can only
 * ever be text a real creator posted: a hallucinated script has no channel to
 * reach it (the proposal blob carries `hasScript: boolean`, never the text).
 *
 * ⚠️ A FAILURE HERE DOES NOT UN-PLAN THE ROW — the `editFailure` precedent this
 * route already documents, for the identical reason: the row is committed, so
 * re-running the item would mint a second one. It is reported ON the row as
 * `referenceFailure` and is NOT retryable.
 */
async function finishConfirm(
  confirm: ConfirmContext,
  outcomes: readonly BatchOutcome[],
  userId: string,
): Promise<NextResponse> {
  const byRef = new Map(confirm.items.map((i) => [i.ref, i]));
  const final: BatchOutcome[] = [];
  for (const outcome of outcomes) {
    const item = byRef.get(outcome.ref);
    if (outcome.status !== "planned" || !item) {
      final.push(outcome);
      continue;
    }
    // A row the agent proposed with NO reference is a legitimate planner row —
    // the card renders "no reference video" — so an absent type links nothing
    // and reports nothing. Only a type present WITHOUT an id is a real
    // mismatch, and it is reported rather than passed to `linkReferenceVideo`
    // as a null.
    const type = item.referenceType
      ? REFERENCE_TYPE_BY_SOURCE[item.referenceType]
      : null;
    let referenceFailure: string | null =
      type && !item.referenceId
        ? "The row was added, but this suggestion isn't a video the planner can link to."
        : null;
    if (type && item.referenceId) {
      try {
        await linkReferenceVideo(outcome.postId, type, item.referenceId, userId);
      } catch (err) {
        console.error(
          "[posts/batch-plan] reference link failed for a COMMITTED row:",
          outcome.ref,
          outcome.postId,
          err,
        );
        referenceFailure =
          "The row was added, but the inspiration video couldn't be attached. Pick it from the planner row.";
      }
    }
    final.push(referenceFailure ? { ...outcome, referenceFailure } : outcome);
  }

  const plannedRefs = new Set(
    final.flatMap((o) => (o.status === "planned" ? [o.ref] : [])),
  );
  const summary = {
    // Proposal order, which is the order the card listed them in.
    createdPostIds: final.flatMap((o) => (o.status === "planned" ? [o.postId] : [])),
    // ⛳ OVER THE WHOLE PROPOSAL, NOT JUST THE ITEMS THAT RAN. An EXCLUDED ref
    // was not planned either, and the recording is what every later confirm is
    // answered from — leaving the excluded refs out would make the replay claim
    // the proposal is fully accounted for while three of its rows are missing
    // from both lists, which is exactly the ambiguity that invites a re-apply.
    skippedRefs: confirm.proposal.items
      .map((i) => i.ref)
      .filter((ref) => !plannedRefs.has(ref)),
  };
  // ponytail: marked unconditionally, so a confirm where EVERY item was refused
  // (no linked account, say) still spends the proposal and the creator has to
  // ask again. Skip the mark when `createdPostIds` is empty if that proves
  // annoying — nothing committed, so nothing needs to be idempotent — but note
  // the cost: the claim then sits for `ASK_PROPOSAL_CLAIM_TTL_SECONDS` and a
  // re-confirm inside that window gets a 409 that is not true.
  await markAskProposalApplied(confirm.proposal.id, summary);

  return NextResponse.json(
    {
      proposalId: confirm.proposal.id,
      applied: true,
      ...summary,
      outcomes: final,
      // The SHARED results shape — no second outcome model for this door.
      summary: summarizeBatch(final),
      // ⚠️ WHAT A RETRY WOULD RE-RUN, NOT WHAT THIS DOOR CAN RE-RUN. The
      // proposal is `applied` from the line above, so a second confirm replays
      // the summary and plans nothing. The recovery for a transient failure
      // here is a fresh proposal, not a second click.
      retryable: retryableRefs(final),
    },
    { status: 200 },
  );
}

// ─── GET — what the panel needs BEFORE the creator commits ─────────────────

/**
 * Today's remaining allowance and the batch bound, so the panel can WARN
 * before the button rather than explain after it.
 *
 * Read-only and cheap (one user read + one count). `Infinity` is not
 * representable in JSON, so an uncapped plan reports `remaining: null` — the
 * client renders "no limit" rather than `null`, and a naive `?? 0` fallback
 * would read as "no room left", which is why this is documented rather than
 * left to inference.
 */
export async function GET(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const allowance = await remainingPostsToday(userId!);
  return NextResponse.json({
    maxItems: MAX_BATCH_ITEMS,
    limit: Number.isFinite(allowance.limit) ? allowance.limit : null,
    usedToday: allowance.usedToday,
    remaining: Number.isFinite(allowance.remaining) ? allowance.remaining : null,
  });
}

// ─── POST ──────────────────────────────────────────────────────────────────

function resolvedPremiumRail(
  requested: boolean | undefined,
  campaignBoosted: boolean,
): boolean {
  // ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21: "for posting boosted posting
  // no longer exists"). No batch row is ever marked for the boosted rail, so no
  // premium quote, boosted lead time, Swello window or coverage gate runs.
  void requested;
  void campaignBoosted;
  return false;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    // Same kill switch as `POST /api/posts/draft`: this endpoint creates rows
    // of the identical shape, so a deployment that has disabled optimistic
    // drafts must not keep a BULK door to them open.
    if (!PLANNER_OPTIMISTIC_DRAFTS) {
      return NextResponse.json({ error: "Endpoint disabled" }, { status: 410 });
    }

    const { userId, error } = await requireSession();
    if (error) return error;

    // One batch is up to 50 rows, so the budget is per-BATCH and much tighter
    // than the draft route's 60 single rows/min. 20/hour is ~1,000 planned rows
    // an hour — far beyond any real creator, far below a runaway script.
    const rl = await checkRateLimit(`posts:batch-plan:${userId}`, {
      maxRequests: 20,
      windowSec: 3600,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many batches. Please wait a few minutes." },
        { status: 429 },
      );
    }

    const body = await req.json().catch(() => ({}));

    // ⛳ THE CONFIRM DOOR — see `openConfirmDoor`. A `proposalId` swaps the body
    // for the server-held one and then falls through to EXACTLY the code below,
    // untouched; anything else is the plain batch and does not even notice.
    let confirm: ConfirmContext | null = null;
    let effectiveBody: unknown = body;
    if (
      body !== null &&
      typeof body === "object" &&
      typeof (body as { proposalId?: unknown }).proposalId === "string"
    ) {
      const opened = await openConfirmDoor(body, userId!);
      if (opened.response) return opened.response;
      confirm = opened.confirm;
      effectiveBody = opened.body;
    }

    const parsed = schema.safeParse(effectiveBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const { campaignId, items, batchRunId } = parsed.data;
    // ⛔ RESOLVED ONCE, FOR THE WHOLE BATCH, AND SPREAD INTO THE `create` BELOW
    // AS ONE OBJECT. `creativePhase` and `status` are two halves of ONE
    // decision (see `phaseRow`), so they are never written from two
    // expressions: a POSTED row that somehow kept `status: "SCHEDULED"` is
    // precisely the double-post this exists to prevent, and separating them is
    // how that would happen. Inside the row's own transaction, so a row that
    // reads POSTED and a row the pipeline will not pick up commit together or
    // not at all.
    const bornAs = phaseRow(parsed.data.creativePhase);
    const referenceVideoId = (parsed.data.referenceVideoId ?? "").trim();
    const batchNotes = (parsed.data.notes ?? "").trim();

    /**
     * ⛳ THE RESOLUTION RULE: this video's own link, else the batch's default.
     *
     * One function, used by BOTH the refusal below and the `assignBatchEditRequest`
     * call that actually stores the value, so what is validated is exactly what
     * is written. A second copy of this expression at the write site is how a
     * batch could be admitted on one reference and persist another.
     */
    const resolveItemReference = (item: { referenceVideoId?: string }): string =>
      (item.referenceVideoId ?? "").trim() || referenceVideoId;

    // Duplicate refs would make the outcome list unmatchable on the client and
    // are only reachable from a hand-built request. 400 rather than dedupe:
    // silently collapsing two items would plan fewer rows than were asked for.
    const refs = new Set(items.map((i) => i.ref));
    if (refs.size !== items.length) {
      return NextResponse.json(
        { error: "Duplicate item refs in the batch." },
        { status: 400 },
      );
    }

    // ⛳ THE ACCOUNTS GATE (owner, 2026-08-14) — see
    // lib/posts/require-linked-account-campaign.ts. Resolved ONCE here
    // (one query, not one per item) but APPLIED PER ITEM, inside the loop
    // below, AFTER that item's own replay check — never as a whole-batch
    // pre-refusal. A whole-batch pre-check was tried and reverted (Codex
    // review, 2026-08-14): "the gate belongs on creating NEW work, never on
    // completing or retrying work that already exists" — a MIXED batch
    // (some items already committed, some genuinely new) must still let the
    // already-committed items replay even when every account has since
    // disconnected; only the genuinely-new items in that same batch are
    // refused. Matches the file's own "one row failing does not unwind the
    // batch" isolation.
    const hasLinkedAccount = await hasLinkedAccountCampaign(userId!);

    // ── Campaign admission — THE SAME ROW SET THE PICKER OFFERS ─────────────
    // EVERY distinct id in play, batch-level and per-row alike: a per-row deal
    // is client input, so exempting it would make the override the way around
    // this check. The admission rule is not spelled out here — it is
    // `plannableCampaignWhere` + `isCreatorScopedCampaign`, the same pair GET
    // /api/campaigns builds the creator's UGC Deal picker from, so a deal the
    // picker offers is a deal this door accepts (and a master template it
    // never offers is one this door refuses).
    //
    // ⚠️ RESTORED, NOT INVENTED (#1487, 78a4b6b2f). The `restore(batch-plan)`
    // commit d3535323a replaced this file wholesale with V2's, whose own
    // version issued one `findFirst` per deal with only `userId` +
    // `archivedAt` — so a MASTER TEMPLATE the picker never offers was admitted,
    // and a batch naming two dead deals could only ever report one of them.
    // Both of those are orthogonal to V2's feature set, so they come back.
    //
    // Checked per ROW, on the deal the row RESOLVES to (`resolveRowDeal` — its
    // own override when it sent one, else the batch's), because that is exactly
    // the id that gets written. A batch-level deal that every row overrode is
    // never stored, so it is not in play and does not refuse the batch.
    const rowDeals = items.map((i) => resolveRowDeal(i.campaignId, campaignId));
    const campaignIdsInPlay = [
      ...new Set(
        rowDeals.filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        ),
      ),
    ];
    // fulfilment rides along on this admission read so the rail stamp and the
    // premium quote cannot disagree about which campaigns are boosted.
    const campaignBoostedById = new Map<string, boolean>();
    if (campaignIdsInPlay.length > 0) {
      // ONE query for the whole batch. The per-deal loop returned on the first
      // refusal, so a batch naming two dead deals reported only one of them.
      const rows = await prisma.campaign.findMany({
        where: {
          id: { in: campaignIdsInPlay },
          ...plannableCampaignWhere(userId!),
        },
        select: { id: true, userId: true, brandId: true, fulfilment: true },
      });
      // Dual-account F1 (userId === brandId) is a two-COLUMN comparison Prisma
      // cannot express in a `where`, so it is applied here — see
      // `plannableCampaignWhere`.
      const admittedRows = rows.filter(isCreatorScopedCampaign);
      const admitted = new Set(admittedRows.map((c) => c.id));
      for (const c of admittedRows) {
        campaignBoostedById.set(
          c.id,
          c.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
        );
      }
      const refusedCampaignIds = campaignIdsInPlay.filter(
        (id) => !admitted.has(id),
      );
      if (refusedCampaignIds.length > 0) {
        /**
         * ⛳ STILL REFUSED WHOLE — BUT NO LONGER SILENTLY.
         *
         * The campaign refusal stays all-or-nothing even though the day cap
         * and a failed insert do not: a dead deal is a decision the creator
         * must make BEFORE any row is written, and planning the good rows
         * would leave them reconciling by hand. What was wrong before was not
         * the atomicity, it was the LEGIBILITY — fifty rows all vanished
         * behind one bare "Campaign not found or is archived" with no way to
         * tell WHICH row named the dead deal.
         *
         * `refusedRefs` echoes ids the CALLER sent, so it is not an
         * enumeration oracle, and the reason stays the SAME neutral sentence
         * for "not yours", "archived", "master template" and "org-root" alike
         * — those four must stay indistinguishable.
         */
        const refused = new Set(refusedCampaignIds);
        const refusedRefs = items
          .filter((_, idx) => {
            const deal = rowDeals[idx];
            return typeof deal === "string" && refused.has(deal);
          })
          .map((i) => i.ref);
        return NextResponse.json(
          {
            error:
              refusedRefs.length === items.length
                ? "Nothing was planned: this UGC Deal isn't available any more. Pick a different one, then try again."
                : `Nothing was planned: ${refusedRefs.length} of ${items.length} rows use a UGC Deal that isn't available any more. Change the deal on those rows, then try again.`,
            reason: "CAMPAIGN_UNAVAILABLE",
            refusedCampaignIds,
            refusedRefs,
          },
          { status: 404 },
        );
      }
    }

    // ── The premium quote, RE-PROVEN SERVER-SIDE ───────────────────────────
    // Campaign-stamped rows (Unit 4) AND an explicit premiumRail mark (epic
    // rail gate). The mark on a NORMAL / missing campaign must still 400
    // PREMIUM_REQUIRES_BOOSTED_CAMPAIGN rather than silently downgrade.
    const premiumCount = items.filter((i) => {
      const id = resolveRowDeal(i.campaignId, campaignId);
      return resolvedPremiumRail(
        i.premiumRail,
        Boolean(id && campaignBoostedById.get(id)),
      );
    }).length;
    const editCount = items.filter((i) => i.autoEdit === true).length;

    // ── The boosted rail's 3-hour lead time (owner, 2026-08-31) ────────────
    // This door had NO time floor of any kind, so a boosted batch could be
    // planned for ten minutes out — a handoff no partner can service. The
    // rule is the same one `POST /api/posts` and `PATCH /api/posts/[id]`
    // enforce, from the same constant (`lib/scheduling/lead-time.ts`).
    //
    // ⛔ THE WHOLE BATCH, EVEN FOR ONE ROW — the same rule the premium gate
    // below states. Planning the far-enough rows and dropping the rest is the
    // half-planned batch this route refuses everywhere else. Named rather
    // than counted, so the creator knows WHICH row to move.
    const boostedLead = scheduleLeadTime({ boosted: true });
    const nowMsForLead = Date.now();
    const tooSoonBoosted = items.filter((i) => {
      const id = resolveRowDeal(i.campaignId, campaignId);
      const isBoosted = resolvedPremiumRail(
        i.premiumRail,
        Boolean(id && campaignBoostedById.get(id)),
      );
      return (
        isBoosted &&
        new Date(i.scheduledAt).getTime() - nowMsForLead < boostedLead.ms
      );
    });
    if (tooSoonBoosted.length > 0) {
      return NextResponse.json(
        {
          error: leadTimeRefusal(boostedLead, nowMsForLead),
          code: "BOOSTED_MIN_LEAD_TIME",
          earliestAt: new Date(
            earliestScheduleMs(boostedLead, nowMsForLead),
          ).toISOString(),
          tooSoonAt: tooSoonBoosted.map((i) => i.scheduledAt),
        },
        { status: 400 },
      );
    }

    // ── Swello's posting window (incident 2026-10-04) ──────────────────────
    // These rows are targetless, so per-account spacing is judged later, when
    // PATCH /api/posts/[id] gives a row its accounts. The window does not
    // depend on accounts, so a row Swello would refuse is refused now, whole
    // batch, with the row named, like the lead-time rule above.
    const boostedItems = items.filter((i) => {
      const id = resolveRowDeal(i.campaignId, campaignId);
      return resolvedPremiumRail(i.premiumRail, Boolean(id && campaignBoostedById.get(id)));
    });
    if (boostedItems.length > 0) {
      const boostedLimits = await getBoostedLimits();
      for (const item of boostedItems) {
        const problem = findBoostedSlotProblem({
          at: new Date(item.scheduledAt).getTime(),
          now: nowMsForLead,
          earliestMs: earliestScheduleMs(boostedLead, nowMsForLead),
          limits: boostedLimits,
          siblings: [],
        });
        if (problem) {
          return NextResponse.json(
            { error: problem.message, code: problem.code, nextAllowedAt: problem.nextAllowedAt, ref: item.ref },
            { status: 400 },
          );
        }
      }
    }

    // ⛳ THE `/auto-edit` DELIVERIES PAGE'S BATCH-FOLDER ID (EditRequest.
    // batchGroupId). Minted ONCE for this whole call, and ONLY when it is
    // sending MORE THAN ONE video to the editors — a batch of exactly one is,
    // to the creator, indistinguishable from a single send from the composer
    // or the slideout, and grouping it into its own one-item folder would
    // clutter the deliveries view with folders that organise nothing. See the
    // column's doc comment in schema.prisma.
    const batchGroupId = editCount > 1 ? createId() : null;

    // ⛳ THE LAPSED TRIAL — READ ONCE, FOR EVERY BATCH, NOT ONLY A PAID ONE.
    //
    // The load used to sit behind `if (premiumCount > 0 || editCount > 0)`,
    // because the effective plan was needed only by the two paid marks. It is
    // now unconditional: the trial refusal below applies to a PLAIN batch too,
    // and the plan is the only place the answer lives.
    const planUser = await prisma.user.findUnique({
      where: { id: userId! },
      select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true, requireApprovalByDefault: true },
    });
    if (!planUser) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    // ═══ ⛳ A LAPSED TRIAL MAY NOT PLAN. FILED 2026-08-31, CLOSED HERE. ══════
    //
    // This route had NEVER consulted the trial gate — not since it was written.
    // The 403-at-zero ceiling it used to carry was built on `remainingTrialPosts`,
    // which answered `Infinity` whenever `isTrialFunded` was false, i.e. for
    // exactly the lapsed cohort; so the old refusal never fired for an expired
    // creator either, and deleting it with the rest of the post-count rule
    // removed nothing that worked.
    //
    // ─── WHY A PLANNED ROW IS NOT HARMLESS ──────────────────────────────────
    // Planning is not publishing, and a batch-planned row cannot publish itself:
    // it lands `SCHEDULED`, targetless and unenqueued, and `__tests__/design/
    // batch-plan-not-auto-publishable.test.ts` pins the three properties that
    // keep `recoverDriveTargetlessShells` from ever claiming it. But the creator
    // can still promote it BY HAND, and that promotion is UNGATED for a row that
    // already carries a video:
    //
    //   · `POST /api/posts` calls `canCreatePost` — refused. ✅
    //   · `POST /api/posts/draft` mints a VIDEOLESS shell; attaching a video to
    //     it later is a `PATCH /api/posts/[id]` on the `videoId && !post.videoId`
    //     branch, which calls `canCreatePost` — refused. ✅
    //   · a BATCH row arrives WITH its `videoId` already attached, so that
    //     branch never fires. Writing targets onto it later takes the
    //     `promotesToPublishable` seam, which charges credits and enqueues the
    //     publish and asks NOTHING about the trial. ❌
    //
    // So "plan the rows now, decide on a plan later" was in fact "publish on the
    // free API rail forever", and the day cap it fell back to was FREE's three
    // a day. The gate belongs at the moment a row gains a video — which is the
    // reason `PATCH` puts it there — and this route is the only creation path
    // that reaches that moment without asking.
    //
    // ─── ⛔ WHY NOT `canCreatePost` ITSELF ──────────────────────────────────
    // `needsTrialDecision` is the SAME predicate `canCreatePost` calls, from the
    // single authority in lib/trial-gate.ts, so no second trial rule is spelled
    // here. What is deliberately NOT reused is `canCreatePost`'s BOOLEAN, which
    // folds the trial rule together with the DAY CAP. This route must not refuse
    // on the day cap:
    //   · the cap is applied PER ITEM by `allocateDayCap` below — seventeen land
    //     and three are deferred, which is the whole design (see the header), and
    //   · a VIDEOLESS shell does not consume the cap at all, so a blanket 403
    //     would refuse a batch of shells from a creator merely at today's quota
    //     — the second, stricter cap the day-cap block explicitly refuses to
    //     invent.
    //
    // THE WHOLE BATCH, not per item: a lapsed trial is a property of the
    // ACCOUNT, so not one item in the request could ever be allowed to land.
    // Refused BEFORE any row is written, like the premium and editor refusals.
    if (planUser.adminRole !== "ADMIN" && needsTrialDecision(planUser)) {
      return NextResponse.json(
        { error: trialEndedReason(), upgradeRequired: true },
        { status: 403 },
      );
    }

    // Resolved ONCE for both paid marks. It MUST be the EFFECTIVE plan: a
    // lapsed trial still stores MAX while `effectivePlan` collapses it to FREE.
    const plan: Plan = planUser.adminRole === "ADMIN"
      ? "MAX"
      : effectivePlan(planUser as EffectivePlanUser);
    // Is this ACCOUNT credit-metered? Resolved alongside `plan` from the SAME
    // row, because a TRIALING creator resolves to MAX and is nonetheless
    // outside the credit system (owner, 2026-08-13) — see
    // `isCreditMeteredUser`, lib/credits/plans.ts.
    const creditMetered = isCreditMeteredUser({ ...planUser, plan });

    if (premiumCount > 0) {
      // ⛳ THE SHARED PREDICATE, IN ITS REAL ORDER (2026-08-15).
      //
      // `evaluatePremiumRailOffer` answers plan → rail → campaign → money.
      // This door used to 400 CAMPAIGN_NOT_BOOSTED FIRST, so a creator whose
      // plan cannot offer the rail at all (or whose rail is down) was told
      // "boost this campaign" — a lie, and a 400 that hid the real reason.
      // `evaluateBatchPremium` already forwards that order; we just have to
      // let it run instead of short-circuiting the campaign check.
      //
      // `POST /api/posts` has refused a premium post on a normal campaign
      // since 2026-08-12 (`PREMIUM_REQUIRES_BOOSTED_CAMPAIGN`). THIS door
      // still must refuse that case — after plan/rail, and as a 400 with
      // the same copy, not a 402. No campaign at all ⇒ nothing backs a
      // boost either.
      //
      // ⛔ THE WHOLE BATCH, EVEN FOR ONE ROW. Each row's deal is its own
      // (`resolveRowDeal`). Planning the boosted rows and dropping the rest
      // is the half-sold batch this route refuses everywhere else.
      const everyPremiumRowIsBoosted = items.every(
        (i) => {
          const id = resolveRowDeal(i.campaignId, campaignId);
          const campaignBoosted = Boolean(id && campaignBoostedById.get(id));
          return !resolvedPremiumRail(i.premiumRail, campaignBoosted) || campaignBoosted;
        },
      );

      // ⛳ PER-DEAL COVERAGE (owner, 2026-10-19). Every boosted deal a Boosted
      // row lands on must still be covered by the plan, or the whole batch is
      // refused with the one sentence and both ways out. Checked BEFORE the
      // plan-tier offer so a lapsed plan reads the deal's reason, not a
      // generic "not on your plan".
      const boostedRowDeals = new Set<string>();
      for (const i of items) {
        const id = resolveRowDeal(i.campaignId, campaignId);
        const campaignBoosted = Boolean(id && campaignBoostedById.get(id));
        if (id && campaignBoosted && resolvedPremiumRail(i.premiumRail, campaignBoosted)) boostedRowDeals.add(id);
      }
      for (const dealId of boostedRowDeals) {
        const coverage = await loadBoostedDealCoverage(dealId);
        if (!coverage.covered) {
          return NextResponse.json(boostedDealUncoveredBody(dealId, coverage.reason), { status: 403 });
        }
      }

      const gate = await resolvePremiumRailGate(userId!, plan!, creditMetered);
      // ⛳ BOTH EXTRA ARGUMENTS ARE REQUIRED — see `evaluateBatchPremium`.
      //
      // `platformCount: null` is the honest answer HERE: a batch row lands
      // TARGETLESS by construction, so the quote is a FLOOR. The real
      // per-platform debit falls later, at `recordScheduledPostPublishable`.
      //
      // `campaignBoosted` is the shared predicate's third input, not a
      // pre-proven `true`. The campaign 400 below reads the blocked reason
      // the predicate already computed.
      const offer = evaluateBatchPremium(
        gate,
        premiumCount,
        null,
        everyPremiumRowIsBoosted,
      );

      if (!offer.offered) {
        // PLAN_INELIGIBLE / RAIL_UNAVAILABLE. These outrank the campaign
        // check — `resolvePublishRouting` would silently downgrade, so
        // writing `premiumRail: true` and saying nothing sells the wrong
        // product. Refuse instead; un-marking is one click.
        return NextResponse.json(
          {
            // 2026-10-21: the rail is offered to nobody now, so this is the
            // only answer a stale client marking rows Boosted can get.
            error:
              "Boosted posting has ended. Un-mark these rows to plan them the normal way.",
            code: offer.reason,
          },
          { status: 400 },
        );
      }
      if (offer.blocked?.reason === "CAMPAIGN_NOT_BOOSTED") {
        return NextResponse.json(
          {
            error:
              "Boosted posting has ended. Un-mark these rows to plan them the normal way.",
            code: "PREMIUM_REQUIRES_BOOSTED_CAMPAIGN",
          },
          { status: 400 },
        );
      }
      if (offer.blocked) {
        return NextResponse.json(
          {
            error: offer.blocked.detail,
            code: offer.blocked.reason,
            requiredCredits: offer.totalCredits,
            balanceCredits: offer.balanceCredits,
            shortfallCredits: offer.shortfallCredits,
          },
          { status: 402 },
        );
      }
    }

    // ── THE EDIT ASSIGNMENT, GATED AND PRICED FOR THE WHOLE BATCH ──────────
    //
    // ⚠️ THIS IS THE SECOND REFUSAL THAT LOSES THE WHOLE BATCH, AND IT LOSES IT
    // HARDER THAN THE PREMIUM ONE. A premium mark is stored intent — nothing is
    // owed when the batch commits. An edit request is CHARGED AT SUBMIT, inside
    // `createEditRequest`'s transaction. So a batch that were allowed to run
    // "as far as the balance stretches" would take the creator's money for the
    // first two clips and refuse the other eight, having already committed
    // their planner rows. Refusing up front costs one click (un-mark, or top
    // up) and no re-upload, because the files are still staged in the browser.
    //
    // Nothing here runs for a batch that marked nothing — a plain batch must
    // never touch the credit engine, the Discord API, or the editor gate.
    let editBrandId: string | null = null;
    if (editCount > 0) {
      // Material is the whole point of an assignment, and it arrives through
      // one of TWO doors (see lib/editor/batch-edit-assign.ts): a `videoId` the
      // clip already became, or the organiser's `assetPaths` — the material the
      // creator filed under THIS video. An item with neither is only reachable
      // from a hand-built request, or from an organiser group left empty.
      if (
        items.some(
          (i) =>
            i.autoEdit === true &&
            !i.videoId &&
            (i.assetPaths?.length ?? 0) === 0,
        )
      ) {
        return NextResponse.json(
          {
            error:
              "Every video sent to the editors needs at least one clip, image or sound assigned to it.",
            code: "AUTO_EDIT_WITHOUT_MATERIAL",
          },
          { status: 400 },
        );
      }

      // ⛳ DEDUPE ACROSS GROUPS — RULE ①, RE-PROVEN SERVER-SIDE. The organiser
      // makes "one material belongs to exactly ONE video" structural
      // (lib/planner/material-groups.ts), but that is a browser fact. Two groups
      // naming one key would hand the editors the same clip twice and charge
      // for both, so the batch is refused WHOLE rather than silently
      // de-duplicated: dropping it from one group would quietly change which
      // video the creator built.
      const assignedPaths = items.flatMap((i) => i.assetPaths ?? []);
      if (new Set(assignedPaths).size !== assignedPaths.length) {
        return NextResponse.json(
          {
            error:
              "One of your files is assigned to more than one video. Put it in a single video and try again.",
            code: "MATERIAL_IN_TWO_VIDEOS",
          },
          { status: 400 },
        );
      }

      // ⛳ NO DISCORD PRE-FLIGHT HERE ANY MORE. Owner, 2026-08-29: *"auto
      // editing shoudlnt need discord connection"*, superseding their own
      // 2026-08-14 ruling (*"for autoediting the user must be in the discord
      // server, add a check to see if theyre in there"*) that this block
      // enforced. A creator with no Discord link may batch-plan with
      // auto-editing on, end to end. The nudge that remains is the composer's
      // optional panel; see lib/discord/auto-edit-gate.ts's header for both
      // rulings. ⛔ Do not restore a refusal here — and note this does NOT
      // touch the payout gate, which still requires Discord.

      const editGate = await resolveCreatorEditRequestGate(userId!, plan!, creditMetered);
      // ⛳ VALIDATE BEFORE THE CHARGE, NOT AFTER (Codex finding). A non-blank
      // string is not a reference an editor can open — see
      // `isValidReferenceUrl`'s doc for why a scheme allowlist is the floor.
      //
      // ⛳ EVERY MARKED VIDEO, NOT JUST THE BATCH. Since the per-video override
      // exists, "the batch has a link" is no longer the question — `Edit
      // Request.referenceVideoId` is NOT NULL (Q12.3) and each item creates its
      // OWN request, so the question is whether each item RESOLVES to one.
      // Refused WHOLE and up here, before the first insert: dropping the
      // reference-less items would silently plan fewer videos than were asked
      // for, and letting them through would surface as a database constraint
      // error after some of the batch had already been charged.
      const reflessRefs = items
        .filter((i) => i.autoEdit === true && !isValidReferenceUrl(resolveItemReference(i)))
        .map((i) => i.ref);
      const offer = evaluateBatchEditAssign(
        editGate,
        editCount,
        reflessRefs.length === 0,
      );

      if (!offer.offered) {
        return NextResponse.json(
          {
            error:
              offer.reason === "EDITING_PAUSED"
                ? offer.detail
                : "Sending videos to the editors is available on the Pro and Max plans. " +
                  "Un-mark these and plan them without an editor.",
            code: offer.reason,
            // `evaluateBatchEditAssign` already says whether a plan change
            // fixes it; carry that to the wire so `planRefusalAction` renders
            // the upgrade button (owner, 2026-09-04: *"Editing is only
            // included in the Pro and Max plans"*).
            upgradeRequired: offer.upgradeRequired,
          },
          { status: 403 },
        );
      }
      if (offer.blocked) {
        // TRIAL_EDIT_LIMIT is an ENTITLEMENT refusal, not a payment one, and it
        // shares 403 with the plan gate for the reason the submit route states:
        // a trialing creator who has spent their subsidised edits usually still
        // HAS credits, so the buy-top-ups upsell would sell them something that
        // does not unblock them.
        const status =
          offer.blocked.reason === "TRIAL_EDIT_LIMIT"
            ? 403
            : offer.blocked.reason === "MONTHLY_EDIT_LIMIT" ||
                offer.blocked.reason === "ACCOUNT_FROZEN"
              ? 402
              : 400;
        const missingReference = offer.blocked.reason === "NO_REFERENCE_VIDEO";
        return NextResponse.json(
          {
            // ⛳ NAME THEM. `evaluateBatchEditAssign` is shared with the
            // browser's live preview and knows nothing about which items the
            // wire carried, so the per-video sentence is written here — and
            // the refs go with it, because `ref` is the client's own stable
            // key (see `itemSchema.ref`): a POSITION would re-label the wrong
            // trays the moment a retry re-submits only the failures.
            error: missingReference
              ? `${
                  reflessRefs.length === 1
                    ? "One of these videos has"
                    : `${reflessRefs.length} of these videos have`
                } no reference link an editor can open. Give ${
                  reflessRefs.length === 1 ? "it" : "each of them"
                } one, or set a reference link for the whole batch.`
              : offer.blocked.detail,
            code: offer.blocked.reason,
            ...(missingReference ? { missingReferenceRefs: reflessRefs } : {}),
            requiredCredits: offer.totalCredits,
            balanceCredits: offer.balanceCredits,
            shortfallCredits: offer.shortfallCredits,
          },
          { status },
        );
      }

      // Snapshotted at submit, exactly as `POST /api/editing/requests` does —
      // brand editors read this column; a brand-null request is served by
      // GLOBAL editors.
      const creator = await prisma.user.findUnique({
        where: { id: userId! },
        select: { brandId: true },
      });
      editBrandId = creator?.brandId ?? null;
    }

    // ── The videos, verified as THIS creator's ─────────────────────────────
    // One query for the whole batch. A `videoId` the session user does not own
    // fails ITS item and no other — an enumeration attempt gets 50 identical
    // per-item refusals and learns nothing about which ids exist.
    const requestedVideoIds = [
      ...new Set(items.map((i) => i.videoId).filter((v): v is string => !!v)),
    ];
    const ownedVideoIds = new Set(
      requestedVideoIds.length === 0
        ? []
        : (
            await prisma.video.findMany({
              where: { id: { in: requestedVideoIds }, userId: userId! },
              select: { id: true },
            })
          ).map((v) => v.id),
    );

    // ── The day cap ────────────────────────────────────────────────────────
    // ⚠️ ONLY ITEMS THAT CARRY A VIDEO CONSUME IT. `countPostsCreatedToday`
    // counts rows with `videoId != null`, so a videoless planner shell has
    // never metered against `postsPerDay` on ANY path — charging one here would
    // invent a second, stricter cap that no other create path applies and that
    // the pricing page does not advertise.
    const allowance = await remainingPostsToday(userId!);
    const videoedIndices = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !!item.videoId && ownedVideoIds.has(item.videoId))
      .map(({ index }) => index);
    const capped = allocateDayCap({
      count: videoedIndices.length,
      remaining: allowance.remaining,
    });
    const deniedByCap = new Set(capped.denied.map((i) => videoedIndices[i]));

    // ── Create, one row at a time, each failure its own ────────────────────
    const outcomes: BatchOutcome[] = [];
    // Unique-per-row sortOrder offset, same convention as the draft route and
    // ensure-daily: one batch must not stack fifty rows on one value.
    const offsetBase = Date.now() % 1_000_000;

    for (const [index, item] of items.entries()) {
      // ═══ REPLAY OF AN ITEM THAT ALREADY COMMITTED ════════════════════════
      // FIRST in the loop, so an item whose row already exists can never reach
      // the insert or `assignBatchEditRequest` — which is what stops a second
      // planner row and a second 4-credit `EDIT` debit for the same clip.
      //
      // Reported as `planned`, carrying the ORIGINAL ids, because that is what
      // is true: the row exists and the editors already have the clip.
      const opKey = batchOperationKey("batch-plan", userId!, batchRunId, item.ref);
      /** The SAME identity, for the durable Postgres record. */
      const opId = {
        flow: "batch-plan" as const,
        userId: userId!,
        batchRunId,
        ref: item.ref,
      };
      // Redis first (cheap, the common case), then Postgres. The DB read is what
      // answers a retry whose 15-minute lease already expired — the residual
      // window lib/idempotency/batch-operations.ts documents.
      const prior =
        (await readBatchOperation(opKey)) ?? (await findBatchOperation(opId));
      if (prior) {
        outcomes.push({
          ref: item.ref,
          status: "planned",
          // ⛳ `replayed`, NOT a bare `planned`. `BatchOutcome.replayed`
          // (lib/planner/batch-plan.ts) is the honest answer to "did my retry
          // create 50 more rows?" — no, and here is which ones it recognised.
          // Omitting it made a replay indistinguishable from a fresh mint on
          // the wire, which is the one question a retrying creator has.
          replayed: true,
          postId: prior.postId,
          ...(prior.editRequestId ? { editRequestId: prior.editRequestId } : {}),
        });
        continue;
      }

      // ⛳ THE ACCOUNTS GATE, PER ITEM — only items that are NOT already a
      // replay (the check right above) reach here, so this only ever
      // refuses genuinely NEW work. See the resolution note above the loop.
      // `REFUSED` — the server applied a rule and said no; the creator has
      // to change something (link an account) before retrying identically
      // would do anything different, so it is correctly NOT in
      // RETRYABLE_FAILURE_CODES.
      if (!hasLinkedAccount) {
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "REFUSED",
          message: LINKED_ACCOUNT_CAMPAIGN_REFUSAL.error,
        });
        continue;
      }

      if (item.videoId && !ownedVideoIds.has(item.videoId)) {
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "ROW_FAILED",
          message: "That video couldn't be found. Re-upload it and try again.",
        });
        continue;
      }

      if (deniedByCap.has(index)) {
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "DAY_CAP_REACHED",
          message: dayCapMessage(allowance.limit),
        });
        continue;
      }

      // This row's deal: its own if it overrode, else the batch's. Resolved
      // ONCE so the scheduling intent, the row and the editor handoff below
      // cannot disagree about which deal this video belongs to.
      //
      // ⚠️ `resolveRowDeal`, NOT `??`: an explicit `null` from the client means
      // "No UGC Deal" and must NOT fall through to the batch's. `??` treated
      // that choice as an absence.
      const rowCampaignId = resolveRowDeal(item.campaignId, campaignId);

      // ⛳ TAKE THE KEY, HERE AND NOT EARLIER. Everything above this line is a
      // pre-commit refusal (an unowned video, the day cap) and must leave the
      // key free for a later retry; everything below writes. `SET NX` is what
      // stops two CONCURRENT submits of the same item from both reaching the
      // insert — the replay read above cannot, because both attempts pass it.
      const claim = await beginBatchOperation(opKey);
      if (claim.state === "replay") {
        outcomes.push({
          ref: item.ref,
          status: "planned",
          replayed: true,
          postId: claim.result.postId,
          ...(claim.result.editRequestId
            ? { editRequestId: claim.result.editRequestId }
            : {}),
        });
        continue;
      }
      if (claim.state === "in-flight") {
        // Another attempt is mid-write and may already have committed. Saying
        // `ROW_FAILED` here would assert "no row exists", which is exactly what
        // is not known. `UNKNOWN_COMMIT` stays retryable, and the retry is safe:
        // it resolves to a replay once the other attempt claims its result.
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "UNKNOWN_COMMIT",
          message:
            "This one is still being created from another attempt. Give it a moment, then retry.",
        });
        continue;
      }
      // `null` when Redis could not answer: the operation runs unprotected
      // (logged by `beginBatchOperation`) and there is no lease to give back.
      const claimToken = claim.state === "claimed" ? claim.token : null;

      let row: { id: string };
      try {
        // ⚠️ WRAPPED IN A TRANSACTION *ONLY* SO THE DURABLE IDENTITY COMMITS
        // WITH THE ROW. BATCH_PLAN is the free rail (no targets, no publish
        // job, no debit — see the intent below), so there is no charge to join;
        // what the transaction buys is that a committed planner row and the
        // record saying "this item is done" can never exist apart. Without it,
        // a crash between the two re-opens the exact window this table closes.
        //
        // Still one transaction PER ITEM, never one for the batch: item 13
        // failing must leave items 1-12 committed.
        row = await prisma.$transaction(async (tx) => {
          const created = await createScheduledPostRow(
          {
            // The EIGHTH origin (lib/scheduling/types.ts). FREE: no targets, no
            // publish job, so nothing can go out and nothing is owed until the
            // creator schedules the row. NO `tx` and NO `plan` are passed
            // because the charge path returns before it reads either — exactly
            // as `CREATOR_DRAFT` does.
            origin: "BATCH_PLAN",
            userId: userId!,
            campaignId: rowCampaignId,
            hasVideo: Boolean(item.videoId),
            hasTargets: false,
            willPublish: false,
          },
          () =>
            tx.scheduledPost.create({
              data: {
                userId: userId!,
                description: item.description ?? "",
                scheduledAt: new Date(item.scheduledAt),
                // ⛔ `status` AND `creativePhase` TOGETHER, FROM ONE SOURCE.
                // Do NOT re-add a literal `status: "SCHEDULED"` here — read
                // `phaseRow` first; a POSTED row MUST be born PUBLISHED.
                ...bornAs,
                sortOrder: INITIAL_TOP_SORT_ORDER + offsetBase + index,
                // Approval default — the creator's Settings switch, same
                // resolver and reasoning as POST /api/posts/draft (owner
                // 2026-10-23; OFF unless the creator turned it on). A
                // batch-planned row is targetless by design and opens in the
                // same slide-out, whose toggle reads the persisted column, so
                // the value is written explicitly.
                // ⛔ THE SHARED CONSTANT, NEVER THE LITERAL. This read
                // `creatorRequireApproval: true` after the catch-up merge
                // restored V2's route over the hoisted form. Four minting paths
                // share this default (lib/posts/new-post-defaults.ts); a
                // restated literal is how they drift apart, and it is the exact
                // drift `__tests__/design/fresh-planner-row-holds-approval.test.ts`
                // and app/api/posts/__tests__/new-post-approval-default.test.ts
                // both exist to refuse.
                creatorRequireApproval: newPostRequireApproval(planUser),
                ...(item.videoId ? { videoId: item.videoId } : {}),
                ...(rowCampaignId ? { campaignId: rowCampaignId } : {}),
                premiumRail: resolvedPremiumRail(
                  item.premiumRail,
                  Boolean(rowCampaignId && campaignBoostedById.get(rowCampaignId)),
                ),
              },
              select: { id: true },
            }),
          );
          await recordBatchOperation(tx, opId, { postId: created.id });
          return created;
        });
      } catch (err) {
        // ── THE DURABLE CONSTRAINT FIRED: THIS ITEM ALREADY COMMITTED ──────
        // Checked FIRST, because it is the one throw that proves a row EXISTS.
        // The transaction rolled back, so nothing was duplicated; report the
        // ORIGINAL ids as `planned`, exactly as the replay at the top of the
        // loop would have if the lease had survived.
        if (isDuplicateBatchOperation(err)) {
          const committed = await findBatchOperation(opId);
          outcomes.push(
            committed
              ? {
                  ref: item.ref,
                  status: "planned",
                  replayed: true,
                  postId: committed.postId,
                  ...(committed.editRequestId
                    ? { editRequestId: committed.editRequestId }
                    : {}),
                }
              : {
                  // The index fired but the row is unreadable. `UNKNOWN_COMMIT`,
                  // never `ROW_FAILED` — the latter's docblock ASSERTS no row
                  // exists, and one demonstrably does.
                  ref: item.ref,
                  status: "failed",
                  phase: "plan",
                  code: "UNKNOWN_COMMIT",
                  message:
                    "This one was already created. Refresh the planner, then retry it if it is missing.",
                },
          );
          continue;
        }
        // ⚠️ ONE ITEM'S THROW MUST NOT UNWIND THE BATCH. Each row is its own
        // transaction precisely so that item 13 failing leaves items 1-12
        // committed and lets 14-20 continue.
        //
        // ⛳ THIS CATCH IS NOW ROW-CREATION ONLY, AND THAT IS THE FIX. It used
        // to wrap the editor handoff as well, so a throw from `createEditRequest`
        // — AFTER the planner row had committed — was reported as `ROW_FAILED`,
        // a code whose docblock states it "ASSERTS no row exists". The creator's
        // Retry then bought a second row and a second 4-credit EDIT.
        console.error("[posts/batch-plan] item failed:", item.ref, err);
        // Nothing committed: the insert threw. Give the key back so the retry
        // this outcome invites can actually take it.
        if (claimToken) await releaseBatchOperation(opKey, claimToken);
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "ROW_FAILED",
          message: "Couldn't create this row. Retry it.",
        });
        continue;
      }

      // ═══ COMMITTED. NOTHING BELOW MAY REPORT "no row was created". ════════
      {
        // ── The editor handoff, per item, AFTER the row exists ─────────────
        // The row is the link target (`EditRequest.scheduledPostId`), so it has
        // to exist first — that column is what makes `addDeliveredEditToPlanner`
        // return THIS row instead of minting a second one for the same video.
        //
        // ⚠️ A FAILED ASSIGNMENT DOES NOT UN-PLAN THE ROW. The row is committed
        // and re-running the item would mint a duplicate; the failure is
        // reported ON that row with the server's own sentence, and the recovery
        // is the per-row "Send this to an editor" the slideout already carries.
        // The commonest cause is the trial-subsidy cap, which is counted under
        // an advisory lock inside `createEditRequest` and so can still bite
        // between the batch quote above and this call.
        if (item.autoEdit === true) {
          // Belt-and-suspenders: `assignBatchEditRequest` is contractually
          // non-throwing, but THIS route's invariant — a committed row is never
          // reported as "nothing was created" — must not rest on another
          // module's promise. An escape degrades to the same per-row failure
          // sentence, on the row, which is what the creator can act on.
          let assigned: Awaited<ReturnType<typeof assignBatchEditRequest>>;
          try {
            assigned = await assignBatchEditRequest({
              creatorUserId: userId!,
              plan: plan!,
              // EXACTLY ONE DOOR PER ITEM. The organiser's groups carry
              // `assetPaths` and no video; the auto-edit-off-shaped path
              // carries a `videoId` that is copied into the ingredient
              // namespace. The guard above proved one of them is present.
              ...(item.assetPaths?.length
                ? { assetPaths: item.assetPaths }
                : { videoId: item.videoId! }),
              // THIS video's own link, else the batch default. Proven openable
              // by the whole-batch guard above, which asks the same function.
              referenceVideoId: resolveItemReference(item),
              brandId: editBrandId,
              campaignId: rowCampaignId,
              scheduledPostId: row.id,
              caption: item.description || null,
              notes: batchNotes || null,
              batchGroupId,
            });
          } catch (err) {
            console.error(
              "[posts/batch-plan] editor handoff threw for a COMMITTED row:",
              item.ref,
              row.id,
              err,
            );
            assigned = {
              ok: false,
              message:
                "The row was planned, but handing the clip to the editors failed. Send it from the planner row.",
            };
          }
          // ⛳ CLAIM IT. The row is committed and — when the assignment
          // succeeded — the 4 credits are spent, so a replay must be answered
          // with THESE ids. Claimed even when the assignment FAILED: the row
          // still exists, and re-running the item would mint a duplicate of it.
          await claimBatchOperation(opKey, {
            postId: row.id,
            ...(assigned.ok ? { editRequestId: assigned.editRequestId } : {}),
          });
          // Enrich the DURABLE record too, so a replay answered from Postgres
          // (after the lease expires) still names the edit request rather than
          // inviting the creator to send the same clip a second time.
          if (assigned.ok) {
            await attachEditRequestToBatchOperation(opId, assigned.editRequestId);
          }
          outcomes.push(
            assigned.ok
              ? {
                  ref: item.ref,
                  status: "planned",
                  postId: row.id,
                  editRequestId: assigned.editRequestId,
                }
              : {
                  ref: item.ref,
                  status: "planned",
                  postId: row.id,
                  editFailure: assigned.message,
                },
          );
          continue;
        }

        // Committed — a replay of this item returns this row, never a second.
        await claimBatchOperation(opKey, { postId: row.id });
        outcomes.push({ ref: item.ref, status: "planned", postId: row.id });
      }
    }

    // The agent door has two things left to do that the manual one does not:
    // attach each row's inspiration video, and RECORD what happened so a second
    // confirm replays it instead of planning again.
    if (confirm) return finishConfirm(confirm, outcomes, userId!);

    const planned = outcomes.filter((o) => o.status === "planned").length;
    return NextResponse.json(
      { outcomes, planned, failed: outcomes.length - planned },
      // 200 even when every item failed: the REQUEST succeeded and its body is
      // the per-item report. A 4xx/5xx here would make a client's `!res.ok`
      // branch discard the very outcomes that say what to retry.
      { status: 200 },
    );
  } catch (err: unknown) {
    console.error("[posts/batch-plan] POST error:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
