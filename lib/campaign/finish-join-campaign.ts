/**
 * finishJoinOpenCampaign — commit an open-campaign join at wizard FINISH
 * (Resolution B; plan: docs/plans/admin-campaigns-and-join.md).
 *
 * The open-campaign join wizard now performs ZERO DB writes at entry (it only
 * PREVIEWS the master's config into client-held, editable state). EVERYTHING is
 * committed here, at FINISH, inside ONE interactive Prisma transaction:
 *
 *   1. Take a per-creator transaction-scoped advisory lock FIRST
 *      (lib/campaign/join-creator-lock.ts — the pg_advisory_xact_lock idiom
 *      shared with lib/pay-cycle-boundary-lock.ts / lib/campaign-archive.ts),
 *      so two concurrent finish-commits for the same creator serialise and the
 *      cap check below can't be double-spent.
 *   2. Re-validate IN-TX that the caller is creator-capable and the master is
 *      still open / joinable / a real master — fail cleanly with zero rows if any
 *      changed since entry. SELF-JOIN IS ALLOWED for STANDALONE masters (owner
 *      report 2026-07-17, NARROWED after Codex R2 #1): a creator who OWNS an open
 *      STANDALONE (brandId null) master may run the join wizard and end up with
 *      their own linked replica, exactly like any other creator; the master itself
 *      is NEVER mutated. A BRANDED master the creator OWNS is REJECTED (OWN_CAMPAIGN)
 *      — its replica would take the org-root userId===brandId shape and be filtered
 *      out of every creator surface / rejected by the post + draft writers (an
 *      unusable campaign), so the carve-out is standalone-only.
 *   3. The plan cap never refuses the replica. Only the creator's OWN active
 *      campaigns (masterCampaignId: null) count toward it (owner invariant
 *      2026-07-02) and a joined replica never does, so a creator AT their cap
 *      still joins (owner, 2026-10-23, community first; every program replica
 *      since). The create branch asks countsTowardDealCap
 *      (lib/campaign/deal-cap-scope.ts) and runs canCreateCampaign IN-TX only
 *      for a row the cap counts.
 *   4. IDEMPOTENCY FIRST — look up an ACTIVE replica of THIS master for this
 *      creator by { userId, masterCampaignId: master.id, archivedAt: null },
 *      INDEPENDENT of the (possibly edited) name. If one exists the finish is a
 *      genuine double-submit → idempotent "already-joined" (ZERO mutation). This
 *      closes the two-tabs / rejoin-after-rename DUPLICATE hazard (Codex R2 #1):
 *      the second finish sees the first replica regardless of the edited name, so
 *      the (userId, name) partial unique can no longer admit a second replica of
 *      the same master under two different edited names.
 *   5. PAY INVARIANTS — for a STANDALONE replica (brandId null) enforce the SAME
 *      cross-field pay guards every other pay writer runs on the RESULTING
 *      structure (edits merged over the master): COMBINED_FLAT non-decreasing
 *      rates (violatesFlatMonotonicRates). Bonus lanes are freely combinable
 *      (owner 2026-07-22). Brand replicas strip edits, so their pay is
 *      the master's already-validated lane — skipped, exactly as PATCH
 *      /api/campaigns/[id] skips its post-strip pay checks (Codex R2 #4).
 *   6. NAME-COLLISION classification on the attempted name, with isMaster:false
 *      as the ONLY valid LINK target, mirroring the legacy joinBrandCampaign
 *      existing-row rules (lib/campaign/join-campaign.ts:152-197) so the decision
 *      is ATOMIC under the advisory lock. A replica of THIS master was already
 *      handled by step 4, so any row found here is NOT one. SELF-JOIN CARVE-OUT
 *      (owner 2026-07-17, made DETERMINISTIC per Codex R2 #2): the same-name row can
 *      be the STANDALONE MASTER BEING JOINED itself when the owner keeps — or edits
 *      back to — the master's own name; the query EXCLUDES it (`id: { not:
 *      master.id }`) so the master can NEVER be returned and the flow falls through
 *      to CREATE a same-name replica (the master is exempt from the active-name
 *      partial unique, so a same-name replica is valid). For any OTHER existing
 *      (userId, name) row:
 *        - a MASTER the creator OWNS (a DIFFERENT master, id !== master.id) →
 *          NAME_CONFLICT (409): masters are exempt from the active-name unique, so
 *          the collision is valid input, and linking it would assign the master a
 *          foreign masterCampaignId and orphan its replicas (Codex R2 #2)
 *        - linked to a DIFFERENT brand → NAME_CONFLICT (409, rename first)
 *        - grouped under a DIFFERENT master → NAME_CONFLICT (409, rename first)
 *        - otherwise eligible → LINK it into this master (brandId +
 *          masterCampaignId + legacy pay base + the joiner's PERMITTED wizard
 *          edits on top — Codex R2 #3), status "linked"
 *      Only when NO same-name row exists does the replica get created. The
 *      AUTHORITATIVE claim is still the partial unique (userId, name) WHERE
 *      archivedAt IS NULL AND isMaster = false.
 *   7. Upsert the BrandMembership in the SAME transaction (load-bearing: the
 *      brand creators list reads it) for both the create and the link branch. An
 *      upsert never throws P2002 — it is NOT the claim mechanism.
 *
 * The P2002 recovery lookup runs OUTSIDE the transaction and is SCOPED to THIS
 * master { userId, masterCampaignId: master.id, archivedAt: null }: once a
 * statement violates a constraint, Postgres marks the whole transaction failed
 * and refuses every later query in it — so the create's P2002 must ROLL BACK
 * the transaction (zero rows for the loser), and the winner's genuine replica of
 * THIS master is then read on a fresh connection. The recovery is DELIBERATELY
 * scoped (not name-only): a raced same-name row that is NOT a replica of this
 * master is never returned as false "already-joined" — it dead-ends (rethrow).
 *
 * The best-effort side effects (inspiration auto-add, group inspiration sync,
 * niche stamp) STAY post-commit and best-effort, exactly as
 * lib/campaign/join-campaign.ts:261-268 does — they are DELIBERATELY NOT part
 * of the transaction (see the block at the end of this function).
 */
import { Prisma, type Campaign, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign } from "@/lib/plan";
import { countsTowardDealCap } from "@/lib/campaign/deal-cap-scope";
import { isCreatorCapable } from "@/lib/creator/capability";
import {
  autoAddBrandCreatorsAsInspirationSources,
  syncGroupInspirationForCreator,
} from "@/lib/brand-inspiration";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import { acquireJoinCreatorLock } from "@/lib/campaign/join-creator-lock";
import {
  violatesFlatMonotonicRates,
  FLAT_DECREASING_RATE_MESSAGE,
} from "@/lib/pay-validation";
import {
  getBrandApprovalCarryFields,
  getBrandApprovalRelinkFields,
} from "@/lib/campaign/brand-approval-carry";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";

export type FinishJoinFailureCode =
  | "NOT_CREATOR"
  | "MASTER_NOT_FOUND"
  | "OWN_CAMPAIGN"
  | "NAME_CONFLICT"
  | "PAY_INVALID"
  | "PLAN_CAP";

export type FinishJoinResult =
  | { ok: true; status: "created" | "already-joined" | "linked"; campaign: Campaign }
  | { ok: false; code: FinishJoinFailureCode; message: string };

/**
 * The joiner's edited config from client-held wizard state. Every field is
 * OPTIONAL; a missing field falls back to the master's copied value. On a
 * brand-SPONSORED replica (isBrandSponsoredCampaign(master) — brandId set AND
 * orgType !== COMMUNITY) every field here EXCEPT `notes` is ignored — brand-
 * controlled config is authoritative from the master (the same strip PATCH
 * /api/campaigns/[id] applies). A COMMUNITY-org master, though it HAS a brandId,
 * is NOT sponsored, so its joiner's edits ARE honoured. `notes` is the creator's
 * own field and is honoured for all cases.
 */
export interface JoinEdits {
  readonly name?: string;
  readonly color?: string;
  readonly description?: string | null;
  readonly defaultHashtags?: string | null;
  readonly dailyVideos?: number;
  readonly paymentPerVideo?: number | null;
  readonly basePayMinViews?: number;
  readonly viewBonuses?: ReadonlyArray<{ views: number; bonus: number }> | null;
  readonly viewBonusMode?: "REPLACE" | "ADD";
  readonly cpmRate?: number | null;
  readonly cpmViewUnit?: number;
  readonly cpmCapViews?: number | null;
  readonly cpmTiers?: ReadonlyArray<{ views: number; ratePerUnit: number }> | null;
  readonly cpmMode?: "ADD" | "REPLACE";
  readonly cpmMinViews?: number | null;
  readonly tierEvaluationMode?: "PER_VIDEO" | "COMBINED_BRACKETED" | "COMBINED_FLAT";
  /**
   * Stack 2 counting rules + the retainer / one-time flat-rate lanes. These
   * were DELIBERATELY absent until 2026-08 and the join wizard froze their
   * controls with a "Set by the campaign" chip as a result. On a NOT-sponsored
   * master (standalone brandId-null OR COMMUNITY-org) there is no brand to have
   * set them — the replica is the creator's own campaign, and PATCH
   * /api/campaigns/[id] already lets that creator edit every one of these the
   * moment the join finishes. Declaring them here removes a schema limitation
   * that was being presented to the joiner as a business rule (owner report:
   * "there are no brands controlling them").
   *
   * They remain BRAND-CONTROLLED on a brand-SPONSORED master: buildReplicaData
   * drops every edit except `notes` there, so a sponsored replica still copies
   * the master's numbers verbatim. That is what keeps the FLAT RATE safe — it
   * is a ONE-TIME payment the brand commits to, and a joiner who could raise it
   * would be resizing a payment that can only ever be made once.
   */
  readonly viewAggregationMode?: "HIGHEST" | "COMBINED";
  readonly viewFreezeDays?: number | null;
  readonly retainerEnabled?: boolean;
  readonly retainerAmount?: number | null;
  readonly flatRateEnabled?: boolean;
  readonly flatRateAmount?: number | null;
  readonly notes?: string | null;
}

export interface FinishJoinInput {
  readonly creatorId: string;
  readonly masterCampaignId: string;
  readonly edits?: JoinEdits;
  /**
   * Refuse the LINK branch (an eligible same-name row of the joiner's) with
   * NAME_CONFLICT instead of re-pointing it, decided INSIDE the transaction so
   * no same-name row can slip in between a caller's check and the commit. A
   * coach joining for a student sets it: re-pointing the student's own deal is
   * the student's call (lib/org/member-deal-join.ts).
   */
  readonly refuseLink?: boolean;
}

/**
 * The master row shape the commit reads (full config copy). `brand` is a
 * manual addition (not a Campaign scalar column) — it carries ONLY the
 * `orgType` the brand-approval-carry helper needs to fail closed when it
 * isn't loaded; every fetch below MUST select/include it.
 */
type MasterRow = Pick<
  Campaign,
  | "id"
  | "userId"
  | "brandId"
  | "isMaster"
  | "masterCampaignId"
  | "archivedAt"
  | "isJoinable"
  | "name"
  | "description"
  | "color"
  | "logo"
  | "paymentPerVideo"
  | "basePayMinViews"
  | "viewBonuses"
  | "viewBonusMode"
  | "cpmRate"
  | "cpmViewUnit"
  | "cpmCapViews"
  | "cpmTiers"
  | "cpmMode"
  | "cpmMinViews"
  | "tierEvaluationMode"
  | "viewAggregationMode"
  | "viewFreezeDays"
  | "retainerEnabled"
  | "retainerAmount"
  | "flatRateEnabled"
  | "flatRateAmount"
  | "defaultHashtags"
  | "dailyVideos"
  | "requireApproval"
  | "approvalMode"
  | "postIntervalMin"
> & {
  readonly brand: { readonly orgType: string | null } | null;
};

/** Trim an incoming notes value; empty string collapses to null. */
function normalizeNotes(notes: string | null | undefined): string | null {
  if (notes == null) return null;
  const trimmed = notes.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Assemble the replica's create data. Starts from a FULL copy of the master's
 * config (the creator copy is what campaign-pay-snapshot snapshots from, so a
 * missing pay field would make new joiners snapshot defaults — Codex HIGH
 * PR #280), then, ONLY for a NOT-brand-sponsored replica, lays the joiner's
 * provided edits on top. NOT-sponsored = a standalone master (brandId null) OR a
 * COMMUNITY-org master (brandId set, brand.orgType COMMUNITY) — both are
 * creator-owned, so the joiner controls hashtags/daily/pay/name. For a
 * brand-SPONSORED replica every edit except `notes` is dropped — the master's
 * brand-controlled values win (the same strip PATCH /api/campaigns/[id] applies).
 * The predicate is the canonical isBrandSponsoredCampaign (MASTER_SELECT loads
 * brand.orgType), so a COMMUNITY-org master — which HAS a brandId — no longer
 * discards the joiner's edits.
 */
function buildReplicaData(
  master: MasterRow,
  creatorId: string,
  edits: JoinEdits,
): Prisma.CampaignUncheckedCreateInput {
  const isBrandSponsored = isBrandSponsoredCampaign(master); // CASE A

  // Full master copy — the baseline both cases share.
  const base: Prisma.CampaignUncheckedCreateInput = {
    userId: creatorId,
    name: master.name,
    description: master.description,
    color: master.color,
    brandId: master.brandId,
    masterCampaignId: master.id,
    logo: master.logo,
    paymentPerVideo: master.paymentPerVideo,
    basePayMinViews: master.basePayMinViews,
    viewBonuses: (master.viewBonuses ?? Prisma.JsonNull) as Prisma.InputJsonValue,
    viewBonusMode: master.viewBonusMode,
    cpmRate: master.cpmRate,
    cpmViewUnit: master.cpmViewUnit,
    cpmCapViews: master.cpmCapViews,
    cpmTiers: (master.cpmTiers ?? Prisma.JsonNull) as Prisma.InputJsonValue,
    cpmMode: master.cpmMode,
    cpmMinViews: master.cpmMinViews,
    tierEvaluationMode: master.tierEvaluationMode,
    // Stack 2 counting rules + retainer config travel to the replica: the
    // engine resolves viewAggregationMode from the post's account's campaign
    // (this replica) and the sync paths resolve viewFreezeDays the same way.
    viewAggregationMode: master.viewAggregationMode,
    viewFreezeDays: master.viewFreezeDays,
    retainerEnabled: master.retainerEnabled,
    retainerAmount: master.retainerAmount,
    // One-time flat rate — brand-controlled, copied verbatim like the
    // retainer. The engine pays it from the BRAND'S MASTER campaign and keys
    // CampaignFlatRateClaim by that master id, so this replica copy is
    // display parity only and can never mint a second claim.
    flatRateEnabled: master.flatRateEnabled,
    flatRateAmount: master.flatRateAmount,
    defaultHashtags: master.defaultHashtags,
    dailyVideos: master.dailyVideos,
    // notes is the creator's OWN field — honoured for BOTH cases.
    notes: normalizeNotes(edits.notes),
    // Brand-approval carry (task #53, owner 2026-07-18): requireApproval /
    // approvalMode / postIntervalMin travel from a brand-sponsored master
    // onto every NEW replica — never from JoinEdits (that type has no such
    // fields, and finishSchema strips them if a client sends them anyway).
    // `null` (standalone/COMMUNITY/orgType-unloaded) carries NOTHING, so the
    // replica lands on the column's schema defaults.
    ...(getBrandApprovalCarryFields(master) ?? {}),
  };

  if (isBrandSponsored) {
    // CASE A brand-SPONSORED: brand-controlled config is authoritative from the
    // master. Every edit except notes (already applied above) is intentionally
    // dropped — the server-side backstop mirroring PATCH /api/campaigns/[id]'s
    // brand strip.
    return base;
  }

  // CASE B NOT-sponsored (standalone brandId-null OR COMMUNITY-org) replica: the
  // joiner owns every facet, so apply each provided edit over the master seed (a
  // field the joiner never touched keeps the master's value). `undefined` means
  // "not edited" → keep master.
  return {
    ...base,
    ...(edits.name !== undefined ? { name: edits.name } : {}),
    ...(edits.color !== undefined ? { color: edits.color } : {}),
    ...(edits.description !== undefined ? { description: edits.description } : {}),
    ...(edits.defaultHashtags !== undefined
      ? { defaultHashtags: edits.defaultHashtags }
      : {}),
    ...(edits.dailyVideos !== undefined ? { dailyVideos: edits.dailyVideos } : {}),
    ...(edits.paymentPerVideo !== undefined
      ? { paymentPerVideo: edits.paymentPerVideo }
      : {}),
    ...(edits.basePayMinViews !== undefined
      ? { basePayMinViews: edits.basePayMinViews }
      : {}),
    ...(edits.viewBonuses !== undefined
      ? {
          viewBonuses: (edits.viewBonuses ??
            Prisma.JsonNull) as Prisma.InputJsonValue,
        }
      : {}),
    ...(edits.viewBonusMode !== undefined
      ? { viewBonusMode: edits.viewBonusMode }
      : {}),
    ...(edits.cpmRate !== undefined ? { cpmRate: edits.cpmRate } : {}),
    ...(edits.cpmViewUnit !== undefined ? { cpmViewUnit: edits.cpmViewUnit } : {}),
    ...(edits.cpmCapViews !== undefined ? { cpmCapViews: edits.cpmCapViews } : {}),
    ...(edits.cpmTiers !== undefined
      ? { cpmTiers: (edits.cpmTiers ?? Prisma.JsonNull) as Prisma.InputJsonValue }
      : {}),
    ...(edits.cpmMode !== undefined ? { cpmMode: edits.cpmMode } : {}),
    ...(edits.cpmMinViews !== undefined ? { cpmMinViews: edits.cpmMinViews } : {}),
    ...(edits.tierEvaluationMode !== undefined
      ? { tierEvaluationMode: edits.tierEvaluationMode }
      : {}),
    // Stack 2 counting rules + the retainer / one-time flat-rate lanes. A
    // NOT-sponsored master has no brand to own them, so the joiner's edit wins
    // over the master's copied value here — exactly as PATCH /api/campaigns/[id]
    // already lets this creator edit them once the join has finished. A
    // brand-SPONSORED master never reaches this overlay (its edits are stripped
    // to `notes`), so a brand's committed retainer / one-time flat rate is
    // still copied verbatim and unreachable from the join wizard.
    ...(edits.viewAggregationMode !== undefined
      ? { viewAggregationMode: edits.viewAggregationMode }
      : {}),
    ...(edits.viewFreezeDays !== undefined
      ? { viewFreezeDays: edits.viewFreezeDays }
      : {}),
    ...(edits.retainerEnabled !== undefined
      ? { retainerEnabled: edits.retainerEnabled }
      : {}),
    ...(edits.retainerAmount !== undefined
      ? { retainerAmount: edits.retainerAmount }
      : {}),
    ...(edits.flatRateEnabled !== undefined
      ? { flatRateEnabled: edits.flatRateEnabled }
      : {}),
    ...(edits.flatRateAmount !== undefined
      ? { flatRateAmount: edits.flatRateAmount }
      : {}),
  };
}

/**
 * The legacy pay/defaults lane copied onto a same-name row when it is LINKED
 * into the master — a BYTE-FOR-BYTE mirror of joinBrandCampaign's `copyPay:true`
 * payFields (lib/campaign/join-campaign.ts:126-146): the full pay columns plus
 * the non-pay defaults (defaultHashtags, dailyVideos, logo). The joiner's wizard
 * edits are DELIBERATELY not applied on a link — legacy has no edits concept and
 * copies the master's lane; matching it literally is the required semantics.
 */
function buildLegacyPayFields(
  master: MasterRow,
): Prisma.CampaignUncheckedUpdateInput {
  return {
    paymentPerVideo: master.paymentPerVideo,
    basePayMinViews: master.basePayMinViews,
    viewBonuses: (master.viewBonuses ?? Prisma.JsonNull) as Prisma.InputJsonValue,
    viewBonusMode: master.viewBonusMode,
    cpmRate: master.cpmRate,
    cpmViewUnit: master.cpmViewUnit,
    cpmCapViews: master.cpmCapViews,
    cpmTiers: (master.cpmTiers ?? Prisma.JsonNull) as Prisma.InputJsonValue,
    cpmMode: master.cpmMode,
    cpmMinViews: master.cpmMinViews,
    tierEvaluationMode: master.tierEvaluationMode,
    // Stack 2 counting rules + retainer — same replica-copy rationale as
    // buildReplicaData's base.
    viewAggregationMode: master.viewAggregationMode,
    viewFreezeDays: master.viewFreezeDays,
    retainerEnabled: master.retainerEnabled,
    retainerAmount: master.retainerAmount,
    flatRateEnabled: master.flatRateEnabled,
    flatRateAmount: master.flatRateAmount,
    defaultHashtags: master.defaultHashtags,
    dailyVideos: master.dailyVideos,
    logo: master.logo,
  };
}

/**
 * The joiner's PERMITTED editable facets for a NOT-sponsored replica (standalone
 * brandId-null OR COMMUNITY-org), as an update overlay — the exact CASE B set
 * buildReplicaData applies on create, each present ONLY when the joiner actually
 * edited it (`!== undefined`). Used on the LINK path so a link no longer DISCARDS
 * the wizard edits (Codex R2 #3): it lays these OVER the legacy pay base, so a
 * field the joiner never touched keeps the master's copied value. `notes` is
 * handled by the caller (it is permitted for BOTH cases). Not applied to a
 * brand-SPONSORED replica — brand-controlled fields win there.
 */
function buildStandaloneEditOverlay(
  edits: JoinEdits,
): Prisma.CampaignUncheckedUpdateInput {
  return {
    ...(edits.name !== undefined ? { name: edits.name } : {}),
    ...(edits.color !== undefined ? { color: edits.color } : {}),
    ...(edits.description !== undefined ? { description: edits.description } : {}),
    ...(edits.defaultHashtags !== undefined
      ? { defaultHashtags: edits.defaultHashtags }
      : {}),
    ...(edits.dailyVideos !== undefined ? { dailyVideos: edits.dailyVideos } : {}),
    ...(edits.paymentPerVideo !== undefined
      ? { paymentPerVideo: edits.paymentPerVideo }
      : {}),
    ...(edits.basePayMinViews !== undefined
      ? { basePayMinViews: edits.basePayMinViews }
      : {}),
    ...(edits.viewBonuses !== undefined
      ? {
          viewBonuses: (edits.viewBonuses ??
            Prisma.JsonNull) as Prisma.InputJsonValue,
        }
      : {}),
    ...(edits.viewBonusMode !== undefined
      ? { viewBonusMode: edits.viewBonusMode }
      : {}),
    ...(edits.cpmRate !== undefined ? { cpmRate: edits.cpmRate } : {}),
    ...(edits.cpmViewUnit !== undefined ? { cpmViewUnit: edits.cpmViewUnit } : {}),
    ...(edits.cpmCapViews !== undefined ? { cpmCapViews: edits.cpmCapViews } : {}),
    ...(edits.cpmTiers !== undefined
      ? { cpmTiers: (edits.cpmTiers ?? Prisma.JsonNull) as Prisma.InputJsonValue }
      : {}),
    ...(edits.cpmMode !== undefined ? { cpmMode: edits.cpmMode } : {}),
    ...(edits.cpmMinViews !== undefined ? { cpmMinViews: edits.cpmMinViews } : {}),
    ...(edits.tierEvaluationMode !== undefined
      ? { tierEvaluationMode: edits.tierEvaluationMode }
      : {}),
    // Stack 2 counting rules + the retainer / one-time flat-rate lanes. A
    // NOT-sponsored master has no brand to own them, so the joiner's edit wins
    // over the master's copied value here — exactly as PATCH /api/campaigns/[id]
    // already lets this creator edit them once the join has finished. A
    // brand-SPONSORED master never reaches this overlay (its edits are stripped
    // to `notes`), so a brand's committed retainer / one-time flat rate is
    // still copied verbatim and unreachable from the join wizard.
    ...(edits.viewAggregationMode !== undefined
      ? { viewAggregationMode: edits.viewAggregationMode }
      : {}),
    ...(edits.viewFreezeDays !== undefined
      ? { viewFreezeDays: edits.viewFreezeDays }
      : {}),
    ...(edits.retainerEnabled !== undefined
      ? { retainerEnabled: edits.retainerEnabled }
      : {}),
    ...(edits.retainerAmount !== undefined
      ? { retainerAmount: edits.retainerAmount }
      : {}),
    ...(edits.flatRateEnabled !== undefined
      ? { flatRateEnabled: edits.flatRateEnabled }
      : {}),
    ...(edits.flatRateAmount !== undefined
      ? { flatRateAmount: edits.flatRateAmount }
      : {}),
  };
}

/**
 * Cross-field pay validation of the RESULTING standalone replica structure —
 * the joiner's edits merged over the master (an untouched field keeps the
 * master's value), the SAME "payload over current row" shape every other pay
 * writer validates (Codex R2 #4). Returns the client-facing message to fail with,
 * or null when the structure is valid. Only meaningful for a NOT-sponsored
 * replica (standalone OR COMMUNITY-org, which now applies edits); the caller
 * gates on !isBrandSponsoredCampaign (a brand-sponsored replica strips edits).
 */
function resultingPayViolation(
  master: MasterRow,
  edits: JoinEdits,
): string | null {
  const cpmRate = edits.cpmRate !== undefined ? edits.cpmRate : master.cpmRate;
  const cpmTiers =
    edits.cpmTiers !== undefined
      ? edits.cpmTiers
      : (master.cpmTiers as
          | ReadonlyArray<{ views: number; ratePerUnit: number }>
          | null);
  const mode =
    edits.tierEvaluationMode !== undefined
      ? edits.tierEvaluationMode
      : master.tierEvaluationMode;

  // Bonus lanes are freely combinable (owner 2026-07-22): the former view
  // bonuses XOR CPM gate is removed — a join may carry both lanes.
  // COMBINED_FLAT reprices every view at the highest crossed tier — a downward
  // rate step is a payout cliff, so rates must be non-decreasing by threshold.
  if (
    mode === "COMBINED_FLAT" &&
    violatesFlatMonotonicRates({ cpmRate, cpmTiers })
  ) {
    return FLAT_DECREASING_RATE_MESSAGE;
  }
  return null;
}

/** The master re-validation query the commit runs INSIDE the transaction. */
const MASTER_SELECT = {
  id: true,
  userId: true,
  brandId: true,
  isMaster: true,
  masterCampaignId: true,
  archivedAt: true,
  isJoinable: true,
  name: true,
  description: true,
  color: true,
  logo: true,
  paymentPerVideo: true,
  basePayMinViews: true,
  viewBonuses: true,
  viewBonusMode: true,
  cpmRate: true,
  cpmViewUnit: true,
  cpmCapViews: true,
  cpmTiers: true,
  cpmMode: true,
  cpmMinViews: true,
  tierEvaluationMode: true,
  // Stack 2 counting rules + retainer — copied onto replicas (see
  // buildReplicaData).
  viewAggregationMode: true,
  viewFreezeDays: true,
  retainerEnabled: true,
  retainerAmount: true,
  flatRateEnabled: true,
  flatRateAmount: true,
  defaultHashtags: true,
  dailyVideos: true,
  requireApproval: true,
  approvalMode: true,
  postIntervalMin: true,
  // brand.orgType — REQUIRED by the brand-approval-carry helper to fail
  // closed (isBrandSponsoredCampaign returns false without it).
  brand: { select: { orgType: true } },
} as const;

/** Discriminated result of the transactional body. */
type TxOutcome =
  | { readonly kind: "created"; readonly campaign: Campaign; readonly brandId: string | null }
  | { readonly kind: "linked"; readonly campaign: Campaign; readonly brandId: string | null }
  | { readonly kind: "already-joined"; readonly campaign: Campaign }
  | { readonly kind: "fail"; readonly code: FinishJoinFailureCode; readonly message: string };

/**
 * The minimal Prisma surface the commit needs. Defaults to the shared
 * singleton; injectable so unit tests can pass a mock and the integration
 * suite can pass a test-bound client. `$transaction` must be present for the
 * atomic guarantee; a client lacking it is a degraded/legacy mock only.
 */
type FinishJoinDb = Pick<PrismaClient, "$transaction" | "campaign">;

export async function finishJoinOpenCampaign(
  input: FinishJoinInput,
  db: FinishJoinDb = prisma,
): Promise<FinishJoinResult> {
  const { creatorId, masterCampaignId } = input;
  const edits = input.edits ?? {};

  let outcomeBrandId: string | null = null;

  let created: Campaign;
  let finalStatus: "created" | "linked" = "created";
  try {
    const outcome = await db.$transaction(async (tx): Promise<TxOutcome> => {
      // 1. Per-creator advisory lock FIRST — before any read the cap acts on.
      await acquireJoinCreatorLock(tx, creatorId);

      // 2a. Creator-capable? (classic CREATOR or a dual-account BRAND opt-in.)
      const me = await tx.user.findUnique({
        where: { id: creatorId },
        select: { role: true, isCreatorEnabled: true },
      });
      if (!isCreatorCapable(me)) {
        return {
          kind: "fail",
          code: "NOT_CREATOR",
          message: "Only creator accounts can join a brand UGC deal.",
        };
      }

      // 2b. Master still open / joinable / a real (non-replica) master?
      const master = (await tx.campaign.findFirst({
        where: {
          id: masterCampaignId,
          isJoinable: true,
          archivedAt: null,
          OR: [{ brandId: { not: null } }, { isMaster: true }],
        },
        select: MASTER_SELECT,
      })) as MasterRow | null;
      // Strict master check — a replica (masterCampaignId set) or a row that
      // isn't a real master (isMaster false and not the legacy userId==brandId
      // shape) must never be open-joinable even if its isJoinable bit is set.
      if (
        !master ||
        master.masterCampaignId ||
        !(master.isMaster || master.userId === master.brandId)
      ) {
        return {
          kind: "fail",
          code: "MASTER_NOT_FOUND",
          message: "This UGC deal is not open for joining.",
        };
      }

      // 2c. SELF-JOIN carve-out is STANDALONE-ONLY (owner report 2026-07-17,
      //     NARROWED after Codex R2 #1). A creator who OWNS a STANDALONE master
      //     (master.brandId === null) may still join it: the wizard creates their
      //     OWN linked replica (masterCampaignId set), exactly like any other
      //     joiner. The master row itself is never absorbed or mutated — the
      //     idempotency lookup (step 3) keys on masterCampaignId so the master
      //     (masterCampaignId null) is never matched, and the same-name lookup
      //     (step 5) EXCLUDES the master by id so it is never a link target.
      //
      //     A BRANDED master the creator OWNS (master.brandId !== null) is REJECTED:
      //     its replica would take userId === creatorId, brandId === master.brandId.
      //     For an org-root branded master (userId === brandId === creatorId) that
      //     replica is userId === brandId → isOrgRootBrandCampaign(replica) true →
      //     filtered out of the dashboard / campaigns / finances surfaces and
      //     rejected by the posts / draft / drive-watch writers (an UNUSABLE
      //     campaign), or it collides with the exempt-but-isMaster=false legacy
      //     shape on the partial unique → P2002 500. The root-cause scope of the
      //     self-join allowance was STANDALONE masters only, so keep OWN_CAMPAIGN
      //     for the branded case.
      if (master.userId === creatorId && master.brandId !== null) {
        return {
          kind: "fail",
          code: "OWN_CAMPAIGN",
          message:
            "This UGC deal belongs to your brand — it's already yours. Manage it from your brand's UGC deals instead of joining it.",
        };
      }

      // 3. IDEMPOTENCY FIRST (Codex R2 #1): an ACTIVE replica of THIS master for
      //    this creator — looked up by masterCampaignId INDEPENDENT of the
      //    (possibly edited) name — is a genuine double-submit → idempotent
      //    already-joined, ZERO mutation. Keying on the name would MISS the first
      //    replica when the second finish used a DIFFERENT edited name (two tabs /
      //    rejoin-after-rename), letting the (userId, name) partial unique admit a
      //    SECOND replica of the same master. The per-creator advisory lock above
      //    serialises same-creator finishes, so this lookup sees the committed
      //    winner. (There is no @@unique(userId, masterCampaignId) — this ordering
      //    is what enforces one-replica-per-master without a schema change.)
      const priorReplica = await tx.campaign.findFirst({
        where: {
          userId: creatorId,
          masterCampaignId: master.id,
          archivedAt: null,
        },
      });
      if (priorReplica) {
        return { kind: "already-joined", campaign: priorReplica };
      }

      // 4. PAY INVARIANTS (Codex R2 #4): a NOT-sponsored replica (standalone OR
      //    COMMUNITY-org) applies the joiner's edits, so the RESULTING pay
      //    structure (edits merged over the master) must satisfy the SAME
      //    cross-field guards every other pay writer runs — bonuses XOR CPM, and
      //    COMBINED_FLAT non-decreasing rates — BEFORE any write. A brand-SPONSORED
      //    replica strips edits (its pay is the master's already-validated lane) →
      //    skip, exactly as PATCH /api/campaigns/[id] skips its post-strip pay
      //    checks. Applies to both create and link (both apply the edits), so it
      //    runs before the classification below.
      if (!isBrandSponsoredCampaign(master)) {
        const payError = resultingPayViolation(master, edits);
        if (payError) {
          return { kind: "fail", code: "PAY_INVALID", message: payError };
        }
      }

      // Build the replica data so the name-collision classification looks the
      // existing row up by the SAME (userId, name) the create would claim (a
      // standalone replica may use an EDITED name; the collision is on that name).
      const data = buildReplicaData(master, creatorId, edits);
      const attemptedName = data.name;

      // 5. NAME-COLLISION classification of any ACTIVE same-name row — mirrors the
      //    legacy joinBrandCampaign existing-row rules (join-campaign.ts:152-197).
      //    Under the per-creator advisory lock this makes the create/link/conflict
      //    decision ATOMIC for this creator. A replica of THIS master was already
      //    handled by step 3, so any row found here is NOT one. The scoped P2002
      //    recovery below is only the race backstop against non-lock paths.
      // SELF-JOIN CARVE-OUT (owner 2026-07-17, made DETERMINISTIC per Codex R2 #2):
      // a STANDALONE creator joining their OWN open master whose wizard name still
      // equals (or was edited back to) the master's own name would otherwise surface
      // the MASTER ITSELF as the same-name row (creatorId === master.userId,
      // attemptedName === master.name). The master is exempt from the active-name
      // partial unique (isMaster=false only), so a same-name REPLICA is valid input
      // and the master must NEVER be a link target or conflict. Exclude the master
      // IN THE QUERY (`id: { not: master.id }`) rather than post-filtering a
      // findFirst result: an ordering-based carve-out (`orderBy: isMaster asc` then
      // drop id === master.id) was NON-deterministic when a DIFFERENT active
      // same-name MASTER the owner ALSO holds tied with the target on the sort key
      // (both isMaster=true) — findFirst could return either row, so the outcome
      // depended on Postgres row order (CREATE the replica vs NAME_CONFLICT). With
      // the target excluded in the WHERE, any row returned is a genuine
      // conflict/link candidate — the master being joined can never be returned —
      // and a DIFFERENT same-name master the owner owns is deterministically a
      // NAME_CONFLICT via the isMaster guard below.
      const existing = await tx.campaign.findFirst({
        where: {
          userId: creatorId,
          name: attemptedName,
          archivedAt: null,
          id: { not: master.id },
        },
      });
      if (existing) {
        // Codex R2 #2: a same-name row that is a MASTER the creator OWNS is NEVER
        // a link target — masters are exempt from the active-name unique index, so
        // this collision is valid input, and linking it would assign the master a
        // foreign masterCampaignId and orphan its replicas. Rename-first conflict.
        // (The master BEING joined was already EXCLUDED by the `id: { not:
        // master.id }` self-join carve-out above, so any isMaster row reaching here
        // is a DIFFERENT owned master — deterministically a rename-first conflict.)
        if (existing.isMaster) {
          return {
            kind: "fail",
            code: "NAME_CONFLICT",
            message:
              "You already have a UGC deal with this name that you own as a master UGC deal. Rename this join first, then join.",
          };
        }
        // Legacy rule (join-campaign.ts:161-167): a same-name row already linked
        // to a DIFFERENT brand is a hard conflict — never silently re-point it.
        if (existing.brandId && existing.brandId !== master.brandId) {
          return {
            kind: "fail",
            code: "NAME_CONFLICT",
            message:
              "You already have a UGC deal with this name linked to another brand. Rename it first, then join.",
          };
        }
        // Legacy rule (join-campaign.ts:172-182): same brand, but the row is
        // grouped under a DIFFERENT master — re-pointing would detach its posts/
        // history from that group and overwrite its pay. Hard conflict.
        if (existing.masterCampaignId && existing.masterCampaignId !== master.id) {
          return {
            kind: "fail",
            code: "NAME_CONFLICT",
            message:
              "You already have a UGC deal with this name in another UGC deal group. Rename it first, then join.",
          };
        }
        // Defensive backstop: a genuine replica of THIS master is already returned
        // by step 3 (masterCampaignId lookup) before we reach here — but if one
        // slips through (name matched, masterCampaignId === master.id) treat it as
        // idempotent already-joined (ZERO mutation) rather than re-linking.
        if (existing.masterCampaignId === master.id) {
          return { kind: "already-joined", campaign: existing };
        }
        if (input.refuseLink) {
          return {
            kind: "fail",
            code: "NAME_CONFLICT",
            message: "There is already a UGC deal with this name. Rename it first, then join.",
          };
        }
        // Otherwise an eligible existing row (no master group; brand null or the
        // SAME brand) → LINK it into this master: the legacy FULL pay base, then
        // the joiner's PERMITTED wizard edits on top (Codex R2 #3 — a finish-time
        // link must not DISCARD the edits the previous flow PATCHed). Legacy runs
        // NO cap gate on a link (it re-points an existing row, creates nothing).
        const linked = await tx.campaign.update({
          where: { id: existing.id },
          data: {
            brandId: master.brandId,
            masterCampaignId: master.id,
            ...buildLegacyPayFields(master),
            // NOT-sponsored (standalone OR COMMUNITY-org): every editable facet
            // the joiner touched overrides the master pay base. Brand-SPONSORED:
            // only notes (brand-controlled fields win).
            ...(!isBrandSponsoredCampaign(master)
              ? buildStandaloneEditOverlay(edits)
              : {}),
            ...(edits.notes !== undefined
              ? { notes: normalizeNotes(edits.notes) }
              : {}),
            // Brand-approval carry: a re-link is a fresh join event, so brand
            // rules travel here too. requireApproval/approvalMode ALWAYS
            // align to the master; postIntervalMin only overwrites when the
            // master has a non-null value (an admin-customized replica value
            // survives a re-link against a master with no cadence set).
            ...(getBrandApprovalRelinkFields(master) ?? {}),
          },
        });
        // Load-bearing membership upsert IN-TX (same as the create branch).
        if (master.brandId) {
          await tx.brandMembership.upsert({
            where: {
              brandId_creatorId: { brandId: master.brandId, creatorId },
            },
            create: { brandId: master.brandId, creatorId },
            update: {},
          });
        }
        return { kind: "linked", campaign: linked, brandId: master.brandId };
      }

      // 6. No same-name row → create the replica. The partial unique
      //    (userId, name) is the claim: a P2002 here ROLLS BACK the whole tx and is
      //    recovered OUTSIDE (below).
      //    The cap refuses only a row the cap counts (lib/campaign/deal-cap-scope.ts).
      //    This replica carries `masterCampaignId`, which the count has always
      //    left out, so a brand, standalone or community join never runs it
      //    (owner, 2026-10-23: a community join is not a UGC deal; the same holds
      //    for every program replica). Were a counted row ever written here, the
      //    check runs IN-TX under the per-creator lock.
      const planCheck = countsTowardDealCap(creatorId, {
        masterCampaignId: data.masterCampaignId,
        brandId: data.brandId,
        brandOrgType: master.brand?.orgType,
      })
        ? await canCreateCampaign(creatorId, tx)
        : { allowed: true as const };
      if (!planCheck.allowed) {
        return {
          kind: "fail",
          code: "PLAN_CAP",
          message: planCheck.reason ?? "UGC Deal limit reached.",
        };
      }
      const campaign = await tx.campaign.create({ data });

      // 7. Load-bearing membership upsert IN-TX (the brand creators list reads
      //    it). An upsert never throws P2002 — it is NOT the claim mechanism.
      if (master.brandId) {
        await tx.brandMembership.upsert({
          where: {
            brandId_creatorId: { brandId: master.brandId, creatorId },
          },
          create: { brandId: master.brandId, creatorId },
          update: {},
        });
      }

      return { kind: "created", campaign, brandId: master.brandId };
    });

    if (outcome.kind === "fail") {
      return { ok: false, code: outcome.code, message: outcome.message };
    }
    // Idempotent already-joined: return the genuine replica untouched. NO
    // post-commit side effects — the original join already ran them (matches the
    // legacy loser path, join-campaign.ts:239-244).
    if (outcome.kind === "already-joined") {
      return { ok: true, status: "already-joined", campaign: outcome.campaign };
    }
    created = outcome.campaign;
    outcomeBrandId = outcome.brandId;
    finalStatus = outcome.kind; // "created" | "linked"
  } catch (err) {
    // ONLY a P2002 (partial-unique race) is idempotent success — the transaction
    // has already rolled back (zero rows for this loser). The recovery is SCOPED
    // to THIS master: only a genuine replica of the master being joined is a valid
    // "already-joined". A raced same-name row that is NOT a replica of this master
    // is never returned as false success — it dead-ends (rethrow). Every other
    // error (P2003 foreign-key, connection reset, ...) also propagates untouched.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const existing = await db.campaign.findFirst({
        where: {
          userId: creatorId,
          masterCampaignId: masterCampaignId,
          archivedAt: null,
        },
      });
      if (existing) {
        return { ok: true, status: "already-joined", campaign: existing };
      }
    }
    throw err;
  }

  // ─── POST-COMMIT SIDE EFFECTS (DELIBERATELY OUTSIDE THE TRANSACTION) ────────
  // These are the SAME side effects, in the SAME order and with the SAME
  // failure handling, as lib/campaign/join-campaign.ts:261-268 — kept byte-for-
  // byte on purpose ("exactly as today"): only the brand inspiration auto-add is
  // `.catch`-swallowed best-effort; the standalone group-inspiration sync and
  // the niche stamp are awaited bare (a throw there surfaces as a 500 exactly as
  // it does today). They run AFTER the tx has COMMITTED (the replica + membership
  // are durable) and are NOT in the transaction: they touch many rows / other
  // creators, and holding the per-creator lock across them would serialise
  // unrelated work and risk the K-5 nested-connection hazard.
  if (outcomeBrandId) {
    await autoAddBrandCreatorsAsInspirationSources(created.id, creatorId).catch(
      (e) => console.error("[finish-join] inspiration auto-add failed:", e),
    );
  } else if (created.masterCampaignId) {
    // Standalone group: mutual inspiration among the master's members.
    await syncGroupInspirationForCreator(created.masterCampaignId, creatorId);
  }
  await stampCreatorNicheFromCampaign(created.id, creatorId);

  // "created" (new replica) or "linked" (an eligible same-name row re-pointed
  // into this master) — both are real joins that ran the side effects above.
  return { ok: true, status: finalStatus, campaign: created };
}
