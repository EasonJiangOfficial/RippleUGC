/**
 * POST /api/posts/draft — create a minimal DRAFT ScheduledPost row.
 *
 * Bound to the planner's Notion-style "+ Add" rows. Click → row appears in
 * the table INSTANTLY (optimistic on the client) → slideout opens for
 * optional editing. Closing the slideout without saving keeps the row,
 * because it's already persisted by this endpoint.
 *
 * Contrast with POST /api/posts:
 *   - POST /api/posts is the regular schedule path. Requires a real
 *     videoId + accountIds + scheduledAt in the future + per-platform
 *     compliance settings. Enqueues the BullMQ publish job + warmups.
 *   - POST /api/posts/draft creates a STUB row with no video, no targets,
 *     no queue work. Nothing reaches the publish path until the user
 *     fills it in via the slideout's edit flow (PATCH /api/posts/[id]
 *     for fields + the existing "schedule" UI for finalizing).
 *
 * Defaults applied:
 *   - userId           — session user
 *   - campaignId       — caller-supplied (optional, ownership-verified)
 *   - videoId          — NULL (schema nullable as of 20260523 migration)
 *   - description      — "" (empty; the slideout will collect real copy)
 *   - scheduledAt      — caller-supplied OR today @ 09:00 local-ish
 *   - status           — SCHEDULED (existing default; status is independent
 *                        of whether the draft has a video yet)
 *   - creativePhase    — "NOT_STARTED" (planner-only label; the
 *                        CreativePhase enum lives on ScheduledPost since
 *                        the 20260523_creative_phase migration)
 *
 * Rate-limited (60/min) and plan-gated identically to POST /api/posts so
 * a free-trial-expired user can't flood the planner with draft rows.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { checkRateLimit } from "@/lib/rate-limit";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { PLANNER_OPTIMISTIC_DRAFTS } from "@/lib/feature-flags";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import { requireLinkedAccountCampaign } from "@/lib/posts/require-linked-account-campaign";
import {
  findBatchOperation,
  recordBatchOperation,
  isDuplicateBatchOperation,
  type BatchOperationIdentity,
} from "@/lib/idempotency/batch-operation-record";

// ─── Schema ────────────────────────────────────────────────────────────────

const draftSchema = z.object({
  /** Optional — the planner can call without a campaign (forces picker open). */
  campaignId: z.string().min(1).optional(),
  /**
   * Optional ISO 8601 scheduledAt. We do NOT enforce the future-time buffer
   * the regular create path uses: drafts are not in the publish queue, so a
   * "today" timestamp is fine. The user picks the real time later.
   */
  scheduledAt: z.string().datetime().optional(),
  /**
   * Initial creative-pipeline phase. Defaults to "NOT_STARTED" — the
   * CreativePhase enum value used by ScheduledPost.creativePhase for
   * fresh drafts that haven't entered filming/editing/feedback yet.
   */
  creativePhase: z
    .enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "ERROR", "POSTED"])
    .optional(),
  /**
   * ⛳ OPTIONAL RETRY IDENTITY (Codex finding). Without one, every call mints
   * a fresh row — the flag-off behaviour, unchanged for any caller that
   * doesn't send it.
   *
   * `PostPlannerTable`'s "+ Add" click sends its `addKey`
   * (`campaignId:slotIndex:scheduledAtIso[:dedupeSalt]`) — the SAME string
   * it already uses to de-dupe a double-click in-flight. That key is stable
   * across a client-perceived failure and a same-slot retry (the failed
   * optimistic row is rolled back before the next click, so
   * `nextAddRowSlot` picks the identical slot again), which is exactly what
   * a retry-after-an-ambiguous-outcome needs: the create committed but the
   * response was lost, the creator pressed the button again, and this
   * ties the second request to the first instead of minting a second row.
   * See `lib/idempotency/batch-operation-record.ts`.
   */
  clientRef: z.string().trim().min(1).max(200).optional(),
});

// ─── Helpers ───────────────────────────────────────────────────────────────

/** Default `scheduledAt` for a draft = today at 09:00 in the server's TZ. */
function defaultScheduledAt(now: Date = new Date()): Date {
  const d = new Date(now);
  d.setHours(9, 0, 0, 0);
  return d;
}

// ─── POST ──────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    // Re-enabled (see lib/feature-flags.ts) — default ON. Set
    // PLANNER_OPTIMISTIC_DRAFTS=false in the env to disable this endpoint
    // (returns 410) if the orphan-draft-row hotfix issue resurfaces.
    if (!PLANNER_OPTIMISTIC_DRAFTS) {
      return NextResponse.json(
        { error: "Endpoint disabled" },
        { status: 410 },
      );
    }

    const { userId, error } = await requireSession();
    if (error) return error;

    // Same rate-limit budget as POST /api/posts. A planner "+ Add" click is
    // a single POST so 60/min is generous but bounded — a misbehaving client
    // can't carpet-bomb draft rows.
    const rl = await checkRateLimit(`posts:draft:${userId}`, {
      maxRequests: 60,
      windowSec: 60,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please slow down." },
        { status: 429 },
      );
    }

    const body = await req.json().catch(() => ({}));
    const parsed = draftSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const { campaignId, scheduledAt, creativePhase, clientRef } = parsed.data;

    const draftInclude = {
      campaign: {
        select: { id: true, name: true, color: true, brandId: true },
      },
    } as const;
    type DraftRow = Prisma.ScheduledPostGetPayload<{ include: typeof draftInclude }>;

    // NOTE: Pure drafts (videoId = null) are intentionally excluded from the
    // daily post quota — canCreatePost counts only rows with videoId NOT null.
    // Gating draft creation here would block users from creating planning rows
    // that don't consume any quota. The gate is enforced when the draft is
    // converted to a real post (videoId attached) via PATCH /api/posts/[id].

    // ⛳ THE IDEMPOTENT REPLAY, HOISTED IN FRONT OF EVERY CREATE PRECONDITION
    // (Codex review, 2026-08-14: "the gate belongs on creating NEW work,
    // never on completing or retrying work that already exists"). This used
    // to sit further down inside `if (clientRef)`, AFTER the accounts gate
    // and the campaign-ownership check — so a retry of an already-committed
    // draft (same `clientRef`) that arrived after the creator's last account
    // disconnected was refused 403 instead of replayed 200. A committed
    // draft is EXISTING work; the whole point of `clientRef` is "tell me if
    // this already happened" before any precondition gets a chance to
    // re-litigate it.
    const opId: BatchOperationIdentity | null = clientRef
      ? { flow: "draft-create", userId: userId!, batchRunId: undefined, ref: clientRef }
      : null;
    if (opId) {
      const prior = await findBatchOperation(opId);
      if (prior) {
        const existing = (await prisma.scheduledPost.findUnique({
          where: { id: prior.postId },
          include: draftInclude,
        })) as DraftRow | null;
        if (existing) {
          return NextResponse.json(shapeDraftResponse(existing), {
            status: 200,
          });
        }
        // The durable record points at a row that is gone (e.g. the creator
        // deleted it themselves) — fall through; a stale pointer must never
        // permanently block this ref, and a genuinely new row is subject to
        // every precondition below same as any other create.
      }
    }

    // ⛳ THE ACCOUNTS GATE (owner, 2026-08-14) — see
    // lib/posts/require-linked-account-campaign.ts. This is the ONE creation
    // path the quota exemption above does NOT extend to: a videoless draft
    // shell is free, but it is still a planner row, and an unlinked creator
    // manufacturing rows they can never fill is the exact bug that gate
    // exists to stop. AFTER the replay check above — reaching here means
    // this request is either clientRef-less (always a fresh attempt) or a
    // clientRef whose prior attempt never committed, i.e. genuinely new work.
    const linkedAccountRefusal = await requireLinkedAccountCampaign(userId!);
    if (linkedAccountRefusal) return linkedAccountRefusal;

    // Campaign ownership verification — mirrors POST /api/posts. Archived
    // campaigns are read-only and excluded so a draft can't be parked in a
    // soft-archived (downgrade-dropped) campaign.
    if (campaignId) {
      const campaign = await prisma.campaign.findFirst({
        where: { id: campaignId, userId: userId!, archivedAt: null },
        select: { id: true, userId: true, brandId: true },
      });
      // Dual-account F1: an `isCreatorEnabled` brand owner's session userId IS the
      // brand id, so this ownership match ALSO matches the org's ROOT program
      // campaign (userId === brandId) — a creator draft must never be parked in
      // it (it is the create-path for a schedulable post). Reject with the SAME
      // 404 as not-found/archived (no enumeration signal). Mirrors POST /api/posts.
      if (!campaign || isOrgRootBrandCampaign(campaign)) {
        return NextResponse.json(
          { error: "Campaign not found or is archived" },
          { status: 404 },
        );
      }
    }

    const scheduledDate = scheduledAt
      ? new Date(scheduledAt)
      : defaultScheduledAt();

    // The row payload. Built once and shared by the plain path and the
    // idempotent (`clientRef`) path below so the two can never drift apart.
    const draftData = {
      userId: userId!,
      // videoId omitted → NULL via the new nullable column.
      description: "",
      scheduledAt: scheduledDate,
      status: "SCHEDULED" as const,
      // creativePhase is the canonical planner-section column on
      // ScheduledPost (see prisma/schema.prisma CreativePhase enum).
      // NOT_STARTED is the spec'd default for fresh drafts.
      creativePhase: creativePhase ?? "NOT_STARTED",
      // Explicit sortOrder so drafts never inherit the 0 sentinel from
      // the column default — see lib/planner/sort-order.ts.
      //
      // Codex HIGH 5: layer a `Date.now() % 1_000_000` offset on top of
      // INITIAL_TOP_SORT_ORDER so two clicks within the same render
      // frame get distinct values. The wraparound is ~1000s (~16min)
      // of ms-resolution offsets before two non-concurrent clicks
      // could collide — far outside any realistic rapid-fire window.
      // The next reorder still trips needsRebalance and the rebalance
      // endpoint cleans up if the section drifts.
      sortOrder: INITIAL_TOP_SORT_ORDER + (Date.now() % 1_000_000),
      // ⛳ APPROVAL IS OPT-OUT, AND THIS IS THE ONLY PLACE THAT CAN SAY SO
      // (owner, 2026-08-10: "this should be on by default not off it
      // should be opt out not opt in").
      //
      // `PlannerSlideout` has had `useState(true)` for the toggle since
      // forever, but that local default is consulted ONLY for a post with
      // no row yet — `effectiveRequireApproval` reads the PERSISTED column
      // the moment one exists, which is the fix for the owner's
      // thrice-reported #1198/#1199 bug (the control showed green while
      // the column said null). The planner PRE-CREATES this row before it
      // opens the slide-out, so on the real path the local default is dead
      // code and every planner row rendered the toggle OFF.
      //
      // The honest fix is to make the row itself carry the default, so the
      // control and the data agree. Writing it at CREATION (rather than
      // teaching the client to read null as "on") is deliberate:
      // `lib/approval/gate.ts` treats null and false alike as "no hold",
      // so a client-side reinterpretation would put the toggle back out of
      // step with what actually publishes — the exact bug this codebase
      // already paid for twice.
      //
      // Nothing retroactive: existing rows keep their null and stay
      // unheld, and an explicit opt-OUT is stored as `false`, which
      // survives untouched. Inert on a brand-managed campaign (the brand's
      // setting wins — see gate.ts's creator branch) and inert until the
      // row has targets, which it does not have here.
      creatorRequireApproval: true,
      ...(campaignId ? { campaignId } : {}),
    };

    // Shared scheduling layer (lib/scheduling/create.ts). This row is
    // DELIBERATELY a bare shell: no video, no targets, and NO publishJobId, so
    // the worker's `!post.publishJobId` refusal makes it unpublishable by
    // construction (see the invariant documented in prisma/schema.prisma).
    // That is by design for a planner "+ Add" row — hence
    // `hasVideo/hasTargets/willPublish: false` rather than an omission.
    //
    // ⚠️ DELIBERATELY FREE, AND `hasVideo: false` IS WHAT MAKES IT SO. A "+ Add"
    // shell has nothing to publish, so it costs no credit (owner spec Q1 prices
    // a POST, not a row). It also matches the OLD daily quota, which counts only
    // rows with a video — charging here would meter something neither system
    // ever metered. Consequently NO `tx` and NO `plan` are passed: the charge
    // path in lib/scheduling/hooks.ts returns before it reads either.
    //
    // ⚠️ THE MATCHING CHARGE DOES NOT EXIST YET. A shell becomes a real post
    // when the creator attaches a video via `PATCH /api/posts/[id]`, which is
    // an UPDATE and therefore never reaches this row-CREATION seam. That route
    // already has the same hole in the OLD quota — the comment above claims the
    // quota is "enforced via PATCH" and there is no such call — so a shell
    // promoted to a real post is currently free in BOTH metering systems. It is
    // not this unit's file to change; see the cross-unit note in
    // lib/scheduling/hooks.ts (`PROMOTION_GAP`).
    //
    // ⚠️ THE INTENT LITERAL IS DELIBERATELY REPEATED BELOW, NOT HOISTED TO A
    // SHARED VARIABLE. `lib/scheduling/__tests__/charge-call-sites.test.ts`
    // statically scans the repo for `createScheduledPostRow({ origin: "…" `
    // call sites — an inline object literal is what makes every real charge
    // seam auditable without running the app. Hoisting this into a `const`
    // would make the (identical, harmless) idempotent branch invisible to
    // that sentinel.
    let draft: DraftRow;

    if (opId) {
      // ⛳ THE IDEMPOTENT PATH (Codex finding — see the schema doc above and
      // lib/idempotency/batch-operations.ts's `"draft-create"` doc). Only
      // taken when the caller sends a retry identity; every existing caller
      // that omits `clientRef` falls through to the unchanged branch below.
      // The replay-of-an-already-committed-attempt check now lives ABOVE,
      // before the accounts gate — reaching here means it found nothing, so
      // this really is a fresh create.
      try {
        draft = await prisma.$transaction(async (tx) => {
          const created = (await createScheduledPostRow(
            {
              origin: "CREATOR_DRAFT",
              userId: userId!,
              campaignId: campaignId ?? null,
              hasVideo: false,
              hasTargets: false,
              willPublish: false,
            },
            () => tx.scheduledPost.create({ data: draftData, include: draftInclude }),
          )) as DraftRow;
          // Written in the SAME transaction as the row: a duplicate raises
          // P2002 and takes the just-created row down with it, so Postgres —
          // not a code path that remembered to check — is what stops the
          // second insert.
          await recordBatchOperation(tx, opId, { postId: created.id });
          return created;
        });
      } catch (err) {
        if (isDuplicateBatchOperation(err)) {
          // A concurrent attempt (or one this process cannot see committed
          // yet) won the race. Answer with ITS row.
          const committed = await findBatchOperation(opId);
          if (committed) {
            const existing = (await prisma.scheduledPost.findUnique({
              where: { id: committed.postId },
              include: draftInclude,
            })) as DraftRow | null;
            if (existing) {
              return NextResponse.json(shapeDraftResponse(existing), {
                status: 200,
              });
            }
          }
        }
        console.error("[posts/draft] POST error:", err);
        return NextResponse.json(
          { error: "Internal server error" },
          { status: 500 },
        );
      }
    } else {
      draft = (await createScheduledPostRow(
        {
          origin: "CREATOR_DRAFT",
          userId: userId!,
          campaignId: campaignId ?? null,
          hasVideo: false,
          hasTargets: false,
          willPublish: false,
        },
        () => prisma.scheduledPost.create({ data: draftData, include: draftInclude }),
      )) as DraftRow;
    }

    return NextResponse.json(shapeDraftResponse(draft), { status: 201 });
  } catch (err: unknown) {
    console.error("[posts/draft] POST error:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

/**
 * Shape mirrors GET /api/posts list items so the client can splice this row
 * directly into its local `posts` array without a follow-up fetch. Shared by
 * the fresh-create and the replay-of-a-committed-row responses so the two
 * can never disagree about what the client receives.
 */
function shapeDraftResponse(draft: {
  id: string;
  status: string;
  description: string;
  scheduledAt: Date;
  campaignId: string | null;
  creativePhase: string;
  referenceVideoType: string | null;
  referenceVideoId: string | null;
  referenceVideoSnapshot: unknown;
  campaign: unknown;
}) {
  return {
    id: draft.id,
    status: draft.status,
    description: draft.description,
    scheduledAt: draft.scheduledAt.toISOString(),
    campaignId: draft.campaignId,
    video: null,
    targets: [],
    creativePhase: draft.creativePhase,
    referenceVideoType: draft.referenceVideoType,
    referenceVideoId: draft.referenceVideoId,
    referenceVideoSnapshot: draft.referenceVideoSnapshot,
    campaign: draft.campaign,
  };
}
