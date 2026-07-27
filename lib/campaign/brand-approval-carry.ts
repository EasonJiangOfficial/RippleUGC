/**
 * Shared brand-approval-carry helper — task #53 (owner requirement,
 * verbatim 2026-07-18: "Approval before posting should only be on brand
 * Campaigns"). Ratified interpretation (memory owner-product-decisions.md,
 * 07-18 batch): a join of a BRAND master must CARRY requireApproval /
 * approvalMode / postIntervalMin onto the replica; standalone/community
 * masters never carry (their existing no-carry behavior is correct).
 *
 * BOTH join paths — finishJoinOpenCampaign (lib/campaign/finish-join-campaign.ts)
 * and the legacy joinBrandCampaign (lib/campaign/join-campaign.ts) — call the
 * functions here so the carry condition has exactly ONE definition, mirroring
 * the read-side single-source-of-truth convention (isBrandSponsoredCampaign,
 * lib/posts/warmup-gate.ts; postNeedsApproval, lib/approval/gate.ts).
 *
 * FAIL CLOSED: reuses isBrandSponsoredCampaign, which requires `brand.orgType`
 * to be LOADED — a master fetch that forgot to select/include `brand.orgType`
 * makes this return null (no carry) too, never a false-positive carry. Callers
 * MUST select/include `brand.orgType` on every master fetch that feeds this
 * helper (mirrors the existing read-side requirement).
 */
import {
  isBrandSponsoredCampaign,
  type BrandSponsoredCampaignInput,
} from "@/lib/posts/warmup-gate";

/** Master row shape the carry helper needs: the brand-sponsored predicate
 *  fields plus the three fields that travel onto the replica. */
export interface BrandApprovalCarryMaster extends BrandSponsoredCampaignInput {
  readonly requireApproval: boolean;
  readonly approvalMode: string;
  readonly postIntervalMin: number | null;
}

/** The three fields carried onto a brand replica, verbatim from the master. */
export interface BrandApprovalCarryFields {
  readonly requireApproval: boolean;
  readonly approvalMode: string;
  readonly postIntervalMin: number | null;
}

/**
 * CREATE-path carry: returns the fields to set on a brand new replica, or
 * `null` when the master is NOT brand-sponsored (standalone brandId-null
 * master, a COMMUNITY-org master, or brand.orgType wasn't loaded — fail
 * closed). Callers spread the result conditionally (`...(carry ?? {})`) so a
 * `null` carries NOTHING and the replica lands on the column's schema
 * defaults (requireApproval false, approvalMode "NONE", postIntervalMin 120).
 */
export function getBrandApprovalCarryFields(
  master: BrandApprovalCarryMaster,
): BrandApprovalCarryFields | null {
  if (!isBrandSponsoredCampaign(master)) return null;
  return {
    requireApproval: master.requireApproval,
    approvalMode: master.approvalMode,
    postIntervalMin: master.postIntervalMin,
  };
}

/** LINK/re-link-path carry: `postIntervalMin` is present only when non-null. */
export interface BrandApprovalRelinkFields {
  readonly requireApproval: boolean;
  readonly approvalMode: string;
  readonly postIntervalMin?: number;
}

/**
 * LINK/UPDATE-path carry: a re-link is a fresh join event, so brand rules
 * travel here too — requireApproval + approvalMode ALWAYS align to the
 * master (brand-controlled; no creator/admin surface has ever set these on a
 * replica, so nothing legitimate can be stomped). `postIntervalMin` is the
 * ONE exception: it is only included (and so only overwrites the existing
 * replica row) when the master has a non-null value. When the master's
 * `postIntervalMin` is null the key is OMITTED from the returned object —
 * never set to null — so an admin who customized the replica's own
 * `postIntervalMin` directly is never silently wiped by a re-link.
 *
 * Returns `null` under the same fail-closed condition as the create-path
 * helper (not brand-sponsored / orgType unloaded) — callers spread the
 * result conditionally.
 */
export function getBrandApprovalRelinkFields(
  master: BrandApprovalCarryMaster,
): BrandApprovalRelinkFields | null {
  const carry = getBrandApprovalCarryFields(master);
  if (!carry) return null;
  return {
    requireApproval: carry.requireApproval,
    approvalMode: carry.approvalMode,
    ...(carry.postIntervalMin != null
      ? { postIntervalMin: carry.postIntervalMin }
      : {}),
  };
}
