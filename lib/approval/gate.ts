/**
 * Approval gate — the single source of truth for "must this post be HELD at
 * PENDING_APPROVAL before it publishes?".
 *
 * TWO branches, evaluated in this order, and the BRAND branch always wins.
 *
 * 1. BRAND (unchanged since the Auto Feedback gate shipped). Reuses
 *    `isBrandSponsoredCampaign` (lib/posts/warmup-gate.ts) so the brand-only
 *    rule has exactly ONE definition across the create route, the drive-watch
 *    routing, the drive-batch route, and the worker:
 *
 *      isBrandSponsoredCampaign(campaign)     (brand-managed only)
 *      AND campaign.requireApproval === true  (brand force-enable)
 *      AND campaign.approvalMode !== "NONE"   (a mode is set)
 *
 *    A creator can neither add nor remove this gate: their per-post flag is
 *    not even consulted on a brand-owned campaign.
 *
 * 2. CREATOR SELF-HOLD (added 2026-07-30, owner directive). A creator working
 *    an OPEN campaign is still answering to a campaign manager who is not a
 *    Ripple user, so they need their own pre-publish hold. It requires BOTH:
 *
 *      campaign == null || campaign.brandId == null   (no brand owns this)
 *      AND post.creatorRequireApproval === true       (explicit per-post opt-in)
 *
 * ───────────────────────────────────────────────────────────────────────────
 * WHAT "FAILS CLOSED" MEANS HERE NOW — the docblock this replaces claimed
 * "a post can NEVER enter approval by accident", which this change makes
 * false. The precise, still-true claims are:
 *
 *   - NO post is ever held without an EXPLICIT, per-post `true` on its own
 *     row. There is no campaign-level or folder-level state that can arm the
 *     creator branch, and the column has no DB default. The ONE account-level
 *     input is the creator's own "Require approval by default" switch (owner
 *     2026-10-23), and it only SEEDS that per-post column when a row is
 *     created (`newPostRequireApproval`); this gate still reads the column.
 *   - NO non-brand-sponsored post is ever held on CAMPAIGN state alone. The
 *     creator branch deliberately reads a DIFFERENT column than the brand
 *     branch, so the stale-row hazard (lib/remove-creator.ts and the admin
 *     un-link route both null `brandId` while leaving `requireApproval` /
 *     `approvalMode` set) can never arm it.
 *   - `isBrandSponsoredCampaign` still returns false unless the campaign's
 *     `brand.orgType` is loaded, so EVERY query feeding branch 1 MUST
 *     `select campaign.brand.orgType`. A query that forgot it falls THROUGH to
 *     branch 2, where the `brandId != null` guard refuses to hold — the
 *     orgType trap still fails closed, in the safe direction.
 *   - Callers that pass NO second argument are byte-identical to before. The
 *     drive-watch poller's NEW-row path now passes the creator's Settings
 *     default (owner 2026-10-23) and stamps it on the row; it is OFF unless
 *     the creator turned it on, so an untouched account never holds.
 *
 * `brandId == null` (rather than `!isBrandSponsoredCampaign`) is the creator
 * branch's guard ON PURPOSE: it is the SAME predicate the self-release route
 * refuses on, so hold-condition ≡ release-condition and a self-held post is
 * always self-releasable — no stuck state can exist. A COMMUNITY campaign
 * (brandId set, orgType COMMUNITY) therefore still NEVER holds, exactly as
 * before.
 */

import {
  isBrandSponsoredCampaign,
  type BrandSponsoredCampaignInput,
} from "@/lib/posts/warmup-gate";

/** Campaign shape the approval gate needs (brand fields + approval config). */
export interface ApprovalCampaignInput extends BrandSponsoredCampaignInput {
  readonly requireApproval?: boolean | null;
  readonly approvalMode?: string | null;
}

/**
 * The PER-POST creator intent. Absent / null / false all mean "no creator
 * hold" — only an explicit `true` arms the creator branch.
 */
export interface CreatorApprovalPostInput {
  readonly creatorRequireApproval?: boolean | null;
}

/**
 * True iff this post must be HELD at PENDING_APPROVAL before publishing. See
 * the module docblock for the exact rule and the fail-closed reasoning.
 *
 * `campaign.requireApproval` is the BRAND's force-enable: when ON, every
 * creator's post into that campaign is routed through approval and the creator
 * can't opt out. `approvalMode` is the destination (ON_SITE / DISCORD / SLACK);
 * NONE means no approval even if a stale `requireApproval` lingers.
 *
 * @param post OPTIONAL and back-compatible. Every existing call site that omits
 *   it keeps its exact current behaviour. Two of the four call sites (the drive
 *   batch import, the drive-watch poller) have no per-post user input and
 *   deliberately pass nothing, so unattended imports are unchanged.
 */
export function postNeedsApproval(
  campaign: ApprovalCampaignInput | null | undefined,
  post?: CreatorApprovalPostInput | null,
): boolean {
  // ── BRAND branch — unchanged, and it WINS. ────────────────────────────────
  if (isBrandSponsoredCampaign(campaign) && campaign) {
    return campaign.requireApproval === true && campaign.approvalMode !== "NONE";
  }
  // ── CREATOR self-hold branch. ────────────────────────────────────────────
  // A campaign with a brand on it is the brand's to gate, full stop: if we got
  // here the brand simply has approval off (or `brand.orgType` wasn't loaded,
  // the fail-closed case), and a creator flag must not second-guess either.
  if (campaign != null && campaign.brandId != null) return false;
  return post?.creatorRequireApproval === true;
}

/**
 * Does a NEW TIME, and nothing else, leave this post HELD? The rule every
 * `{ scheduledAt }` save applies, so the client's floor and the server's
 * refusal (lead-time.ts heldBoostedLeadRefusal) read one predicate:
 *   - PENDING_APPROVAL stays held;
 *   - FAILED re-derives its hold from its own creator flag and its campaign:
 *     the PATCH re-queue (`isReschedule` -> `reHoldForApproval`) and the dead
 *     Swello group (`holdDeadSwelloGroupForApproval`);
 *   - every other status keeps its state. A new time never adds a hold by
 *     itself, and a REJECTED post given only a time is not re-queued.
 */
export function rescheduleLeavesHeld(
  campaign: ApprovalCampaignInput | null | undefined,
  post: { readonly status: string } & CreatorApprovalPostInput,
): boolean {
  if (post.status === "PENDING_APPROVAL") return true;
  return post.status === "FAILED" && postNeedsApproval(campaign, post);
}
