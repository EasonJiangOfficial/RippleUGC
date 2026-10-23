/**
 * Shared wire types for the RESTRICTED (read-mostly) planner shown to org-side
 * staff — editors and VAs — on the /editor and /va workspaces.
 *
 * These are the ONLY fields that may cross the wire to a non-creator staff
 * session. The projection is deliberately money- and account-free:
 *
 *   SHOWN   — the reference video (link/inspiration), the caption
 *             (`description`), the personal `script` notes, the creator's own
 *             uploaded video (thumbnail always; the raw `url` only for editors,
 *             who need the file to edit), plus scheduling/phase metadata for
 *             grouping.
 *   OMITTED — `hashtags`, `firstComment`, every `PostTarget` / connected-account
 *             identifier or token, and any pay/earnings/payout field. A field
 *             that is hidden in the UI but present in the payload still leaks, so
 *             these are stripped at the projection layer (defense in depth). The
 *             server routes that build these objects must never widen the select.
 *
 * Pure types only — NO server imports — so both the server projections
 * (lib/editor/planner.ts, lib/va/planner.ts) and the client board
 * (components/posts/PlannerViewerBoard.tsx) can share one contract.
 */

/** Editor sub-workflow within the creator's EDITING phase. */
export type ViewerEditorState = "NOT_STARTED" | "IN_PROGRESS" | "DONE";

/** Which restricted workspace is rendering the planner. */
export type PlannerViewerRole = "CREATOR" | "EDITOR" | "VA";

/**
 * Campaign display metadata — ONLY what the planner needs for brand grouping
 * (label + color). No connected accounts, no default hashtags, no pay-cycle or
 * approval config.
 */
export interface ViewerPlannerCampaign {
  readonly id: string;
  readonly name: string;
  readonly color: string | null;
  readonly brandId: string | null;
  readonly brand: { id: string; brandName: string | null } | null;
}

/** The creator's own uploaded video. `url` is populated for editors only. */
export interface ViewerPlannerVideo {
  readonly id: string;
  readonly filename: string | null;
  readonly durationSec: number | null;
  readonly thumbnailUrl: string | null;
  /** Public URL to the raw file. Editors get it (they edit); VAs get null. */
  readonly url: string | null;
}

/**
 * One planner row, restricted. Structurally compatible with
 * `lib/planner/grouping.ts` `PlannerPost` (id/status/creativePhase/description/
 * scheduledAt/campaignId/sortOrder) so the read-only board can reuse the exact
 * same `groupPosts` two-level grouping the creator planner uses.
 *
 * Intentionally carries NO `targets`, `hashtags`, `firstComment`, or any
 * pay/earnings field.
 */
export interface ViewerPlannerPost {
  readonly id: string;
  readonly status: string;
  readonly creativePhase: string;
  /** The post CAPTION (shown, read-only). */
  readonly description: string | null;
  /** Personal SCRIPT notes (shown, read-only — never posted to platforms). */
  readonly script: string | null;
  readonly scheduledAt: string;
  /** Provider-chosen times only: no account identity or publishing permission. */
  readonly providerTimes?: string[];
  readonly campaignId: string | null;
  readonly sortOrder: number | null;
  readonly editorState: ViewerEditorState;
  readonly video: ViewerPlannerVideo | null;
  // ─── Reference video (inspiration link) — SHOWN, read-only ───────────────
  readonly referenceVideoType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  readonly referenceVideoId: string | null;
  readonly referenceVideoSnapshot: unknown;
  // ─── Editor timing — MONEY-FREE, all optional ────────────────────────────
  // ACCUMULATED net editing ms across every revision round + the accumulated
  // closed-break count (both stored on ScheduledPost, emitted by the editor
  // planner projection). `openBreak` is the currently OPEN break if the post is
  // paused (presence = paused) — attached per-post by the editor planner, never
  // by the pure projection. Surfaces that don't compute these leave them
  // undefined; the shape is money-free (net time + counts, never any pay field).
  readonly editNetMs?: number | null;
  readonly editBreakCount?: number | null;
  readonly openBreak?: { readonly id: string; readonly startedAt: string } | null;
  // ─── Durable revision note (owner directive 2026-07-10) — MONEY-FREE ─────
  // The most recent PostRevisionEvent.note for this post (any source), so an
  // assigned editor sees WHY a cut was sent back. Attached per-post by the
  // editor planner only (lib/editor/planner.ts), never by the pure
  // projection — undefined on the VA / creator boards.
  readonly latestRevisionNote?: string | null;
  // ─── Creator's hand-off note — editor and the creator's own views only ───
  // ScheduledPost.editorHandOffNote, set by a non-pool hand-off. Absent on the
  // VA / dashboard / leader projections (includeVideoUrl=false).
  readonly handOffNote?: string | null;
}

export interface ViewerPlanner {
  readonly campaigns: ViewerPlannerCampaign[];
  readonly posts: ViewerPlannerPost[];
}
