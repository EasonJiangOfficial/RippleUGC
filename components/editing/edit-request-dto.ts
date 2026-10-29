import type { AssignedEditorContact } from "@/lib/editor/editor-contact-types";
/**
 * The CREATOR-facing edit-request WIRE SHAPES — the JSON
 * `GET /api/editing/requests` and `GET /api/posts/[id]/edit-request` return.
 *
 * ═══ WHY THESE ARE THEIR OWN MODULE ════════════════════════════════════════
 * They used to live in `components/editing/EditRequestBoard.tsx`, the standalone
 * /editing page's board. Owner, 2026-08-08: *"editing shouldnt be it's own page.
 * this should be built into the plan post flow and also the auto poster slideout
 * when I click on a row."* — so the board is gone and the shapes now have THREE
 * consumers that must not import each other:
 *
 *   - `components/posts/composer/ComposerAssetsStep.tsx` (the Plan path),
 *   - `components/editing/PostEditRequestPanel.tsx`      (the row slideout),
 *   - `e2e/visual/fixtures/edit-requests.ts`             (the visual harness).
 *
 * Types, plus two pure helpers that read nothing but the gate. No component, no
 * `"use client"`, nothing to bundle — so importing the shapes never drags a
 * tree of UI into a caller.
 */
export type { StagedIngredient } from "@/lib/editor/ingredient-upload-client";

export interface EditRequestGateDto {
  plan: string;
  planEligible: boolean;
  creditMetered: boolean;
  balanceCredits: number;
  requiredCredits: number;
  accountStatus: "ACTIVE" | "FROZEN" | null;
  /**
   * How many of the free trial's SUBSIDISED edits are left, or `null` when the
   * creator is not trial-funded and the subsidy does not apply.
   *
   * Owner, 2026-08-08: posting and warm-up are covered by the partnership,
   * "auto-editing is not. I'm going to have to subsidize that." A delivered
   * edit accrues real cash to a human editor, so the trial includes a fixed
   * number of them.
   *
   * ⚠️ OPTIONAL ON THE WIRE, because an OLDER CLIENT bundle is served for the
   * life of an open tab across a deploy and would parse a response without the
   * field. Absent reads as "unknown", which the shared predicate treats as
   * "do not block" — i.e. exactly today's behaviour, with the server's own cap
   * still refusing on submit. Never absent from a current server.
   */
  trialEditsRemaining?: number | null;
  /**
   * How many of this month's INCLUDED edits are left (Pro and Max include
   * editing; credits are only for what goes past the allowance), or `null` when
   * no monthly allowance applies to this creator.
   *
   * ⚠️ OPTIONAL ON THE WIRE for the cross-deploy reason on `trialEditsRemaining`.
   * Absent reads as "unknown", which {@link paidEditUnits} prices at ZERO: the
   * page shows no cost and blocks nothing, and the server's own
   * `MONTHLY_EDIT_LIMIT` 402 stays the authority on submit.
   */
  monthlyEditsRemaining?: number | null;
  /**
   * An admin set this plan's monthly edit limit to 0. Optional on the wire for
   * the cross-deploy reason above; absent reads as not paused, and the
   * server's 403 stays the authority on submit.
   */
  editingPaused?: boolean;
}

/**
 * How many of `videoCount` finished videos go PAST the month's included edits,
 * i.e. the only ones that cost credits. `null`/absent allowance is zero paid.
 */
export function paidEditUnits(
  gate: Pick<EditRequestGateDto, "monthlyEditsRemaining"> | null | undefined,
  videoCount: number,
): number {
  const left = gate?.monthlyEditsRemaining;
  return left == null ? 0 : Math.max(0, videoCount - left);
}

/** Credits owed for `videoCount` videos: paid units only, at the gate's price. */
export function paidEditCost(
  gate: Pick<EditRequestGateDto, "monthlyEditsRemaining" | "requiredCredits"> | null | undefined,
  videoCount: number,
): number {
  return paidEditUnits(gate, videoCount) * (gate?.requiredCredits ?? 0);
}

/**
 * Wider than `EditRequest.status` on purpose — Q14's two timeout outcomes and a
 * voluntary withdrawal all land on the same CANCELLED row and mean three
 * different things to the person who paid. Mirrors `CreatorRequestState` in
 * lib/editor/creator-requests.ts.
 */
export type CreatorRequestStateDto =
  | "AVAILABLE"
  | "CLAIMED"
  | "DELIVERED"
  | "TIMED_OUT_UNCLAIMED"
  | "TIMED_OUT_UNDELIVERED"
  | "WITHDRAWN"
  | "CANCELLED";

export interface CreatorRequestDto {
  id: string;
  state: CreatorRequestStateDto;
  title: string | null;
  caption: string | null;
  notes: string | null;
  campaignId: string | null;
  referenceVideoId: string;
  /**
   * ⚠️ ALREADY ON THE WIRE SINCE THE ROUTE EXISTED, MERELY UNDECLARED HERE.
   * `listCreatorEditRequests` returns `CreatorRequestRow`, which has carried
   * `referenceVideoType` and `referenceVideoSnapshot` all along, and
   * `NextResponse.json` serialises the whole row — so declaring them costs no
   * server change and no extra column. They are what lets the queue's detail
   * view render the REFERENCE video the job was based on (owner, 2026-08-14:
   * *"it should show the vid, ref vid"*) through the shared `VideoDetailBody`
   * instead of a second preview component.
   *
   * Optional for the cross-deploy reason described on `autoEdit` below; a
   * missing snapshot renders as "reference unavailable", never as a crash.
   */
  referenceVideoType?: string | null;
  referenceVideoSnapshot?: unknown;
  assets: Array<{ id: string; kind: string; filename: string; sizeBytes: number }>;
  videoCount?: number;
  deliveries?: Array<{ index: number; assetPath: string; addedScheduledPostId: string | null }>;
  creditsCharged: number;
  refundedAt: string | null;
  claimDeadlineAt: string;
  deliveryDeadlineAt: string | null;
  claimedAt: string | null;
  deliveredAt: string | null;
  deliveryNote: string | null;
  hasDelivery: boolean;
  addedScheduledPostId: string | null;
  reclaimCount: number;
  createdAt: string;
  /**
   * `EditRequest.autoEdit` — "auto editing" in the OWNER's sense, i.e. the
   * HUMAN editing service (2026-08-08: *"auto editing is human editing… the
   * editor is doing it for them"*), not the engine-less machine pre-pass that
   * shares the column name.
   *
   * ⚠️ OPTIONAL ON THE WIRE, for the same reason `trialEditsRemaining` is: an
   * older client bundle is served for the life of an open tab across a deploy.
   * Absent reads as "not an auto-edit job", which is what every pre-2026-08-08
   * row genuinely is. Never absent from a current server.
   */
  autoEdit?: boolean;
  /**
   * The remake rounds on this job, NEWEST FIRST, capped at
   * `MAX_REVISIONS_ON_THE_WIRE` (lib/editor/creator-requests.ts).
   *
   * Optional for the cross-deploy reason described on `autoEdit`; absent reads
   * as "no rounds", which is what every pre-2026-08-14 row genuinely has.
   */
  revisions?: Array<{
    id: string;
    revisionNumber: number;
    note: string;
    createdAt: string;
  }>;
  /**
   * The TRUE number of rounds, which may exceed `revisions.length`. That gap is
   * the whole reason both fields are sent: revisions are unlimited, the payload
   * is not, and the page must not imply a cap it invented by truncating.
   */
  revisionCount?: number;
  /**
   * The planner row this request was raised FROM, or null when it was raised
   * standalone. The same `EditRequest.scheduledPostId` that
   * `ScheduledPost.plannedEditRequests` is the reverse of — see the field's
   * docblock in lib/editor/creator-requests.ts. Optional on the wire for the
   * cross-deploy reason above.
   */
  scheduledPostId?: string | null;
  /** The `/auto-edit` deliveries page's batch-folder id, or `null` for a
   *  request raised one at a time. See `EditRequest.batchGroupId`. */
  batchGroupId: string | null;
  /** Who delivered it, once claimed. `null` before a claim. */
  editor: { id: string; name: string | null } | null;
  editorContact?: AssignedEditorContact | null;
}

export interface CampaignDto {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
}
