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
 * Types only. No component, no `"use client"`, nothing to bundle — so importing
 * the shapes never drags a tree of UI into a caller.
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
  assets: Array<{ id: string; kind: string; filename: string; sizeBytes: number }>;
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
  /** The `/auto-edit` deliveries page's batch-folder id, or `null` for a
   *  request raised one at a time. See `EditRequest.batchGroupId`. */
  batchGroupId: string | null;
  /** Who delivered it, once claimed. `null` before a claim. */
  editor: { id: string; name: string | null } | null;
}

export interface CampaignDto {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
}
