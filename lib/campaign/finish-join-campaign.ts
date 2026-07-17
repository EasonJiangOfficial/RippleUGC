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
 *      still open / joinable / a real master / not the caller's own — fail
 *      cleanly with zero rows if any changed since entry.
 *   3. Re-run the EXISTING own-campaigns plan-cap check IN-TX. Semantics are
 *      unchanged (owner invariant 2026-07-02, lib/plan.ts:212-216): only the
 *      creator's OWN active campaigns (masterCampaignId: null) count — joined
 *      replicas NEVER do — but today the check DOES reject a join when the
 *      creator's own campaigns are at cap, and that is preserved exactly.
 *   4. Create the Campaign replica (masterCampaignId set, brand-controlled
 *      fields authoritative from the master, the joiner's edits applied only on
 *      a standalone/community replica). The AUTHORITATIVE claim is the partial
 *      unique (userId, name) WHERE archivedAt IS NULL AND isMaster = false: a
 *      P2002 from the create — and ONLY a P2002 — is mapped to an idempotent
 *      "already joined" success returning the existing replica's id. Every
 *      other error code (e.g. P2003) propagates untouched.
 *   5. Upsert the BrandMembership in the SAME transaction (load-bearing: the
 *      brand creators list reads it). An upsert never throws P2002 — it is NOT
 *      the claim mechanism.
 *
 * The P2002 recovery lookup runs OUTSIDE the transaction on purpose: once a
 * statement violates a constraint, Postgres marks the whole transaction failed
 * and refuses every later query in it — so the create's P2002 must ROLL BACK
 * the transaction (zero rows for the loser), and the winner's existing replica
 * is then read on a fresh connection.
 *
 * The best-effort side effects (inspiration auto-add, group inspiration sync,
 * niche stamp) STAY post-commit and best-effort, exactly as
 * lib/campaign/join-campaign.ts:261-268 does — they are DELIBERATELY NOT part
 * of the transaction (see the block at the end of this function).
 */
import { Prisma, type Campaign, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign } from "@/lib/plan";
import { isCreatorCapable } from "@/lib/creator/capability";
import {
  autoAddBrandCreatorsAsInspirationSources,
  syncGroupInspirationForCreator,
} from "@/lib/brand-inspiration";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import { acquireJoinCreatorLock } from "@/lib/campaign/join-creator-lock";

export type FinishJoinFailureCode =
  | "NOT_CREATOR"
  | "MASTER_NOT_FOUND"
  | "OWN_CAMPAIGN"
  | "PLAN_CAP";

export type FinishJoinResult =
  | { ok: true; status: "created" | "already-joined"; campaign: Campaign }
  | { ok: false; code: FinishJoinFailureCode; message: string };

/**
 * The joiner's edited config from client-held wizard state. Every field is
 * OPTIONAL; a missing field falls back to the master's copied value. On a BRAND
 * replica (master.brandId !== null) every field here EXCEPT `notes` is ignored
 * — brand-controlled config is authoritative from the master (the same strip
 * PATCH /api/campaigns/[id] applies). `notes` is the creator's own field and is
 * honoured for both cases.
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
  readonly notes?: string | null;
}

export interface FinishJoinInput {
  readonly creatorId: string;
  readonly masterCampaignId: string;
  readonly edits?: JoinEdits;
}

/** The master row shape the commit reads (full config copy). */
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
  | "defaultHashtags"
  | "dailyVideos"
>;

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
 * PR #280), then, ONLY for a standalone/community replica (brandId null), lays
 * the joiner's provided edits on top. For a BRAND replica every edit except
 * `notes` is dropped — the master's brand-controlled values win.
 */
function buildReplicaData(
  master: MasterRow,
  creatorId: string,
  edits: JoinEdits,
): Prisma.CampaignUncheckedCreateInput {
  const isBrand = master.brandId !== null; // CASE A brand replica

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
    defaultHashtags: master.defaultHashtags,
    dailyVideos: master.dailyVideos,
    // notes is the creator's OWN field — honoured for BOTH cases.
    notes: normalizeNotes(edits.notes),
  };

  if (isBrand) {
    // CASE A: brand-controlled config is authoritative from the master. Every
    // edit except notes (already applied above) is intentionally dropped — the
    // server-side backstop mirroring PATCH /api/campaigns/[id]'s brand strip.
    return base;
  }

  // CASE B standalone/community replica: the joiner owns every facet, so apply
  // each provided edit over the master seed (a field the joiner never touched
  // keeps the master's value). `undefined` means "not edited" → keep master.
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
  };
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
  defaultHashtags: true,
  dailyVideos: true,
} as const;

/** Discriminated result of the transactional body. */
type TxOutcome =
  | { readonly kind: "created"; readonly campaign: Campaign; readonly brandId: string | null }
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

  // Captured inside the tx so the OUTSIDE-tx P2002 recovery knows which name to
  // look the winner's replica up by (the closure survives the rollback).
  let attemptedName = "";
  let outcomeBrandId: string | null = null;

  let created: Campaign;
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
          message: "Only creator accounts can join a brand campaign.",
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
          message: "This campaign is not open for joining.",
        };
      }

      // 2c. A creator can't join a master they OWN (would corrupt the master).
      if (master.userId === creatorId) {
        return {
          kind: "fail",
          code: "OWN_CAMPAIGN",
          message:
            "This is a campaign you created — it's already yours. To test joining, use a different creator account.",
        };
      }

      // 3. Own-campaigns cap check IN-TX (same semantics, hardened by the lock).
      const planCheck = await canCreateCampaign(creatorId, tx);
      if (!planCheck.allowed) {
        return {
          kind: "fail",
          code: "PLAN_CAP",
          message: planCheck.reason ?? "Campaign limit reached.",
        };
      }

      // 4. Create the replica. The partial unique (userId, name) is the claim:
      //    a P2002 here ROLLS BACK the whole tx and is recovered OUTSIDE (below).
      const data = buildReplicaData(master, creatorId, edits);
      attemptedName = data.name;
      const campaign = await tx.campaign.create({ data });

      // 5. Load-bearing membership upsert IN-TX (the brand creators list reads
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
    created = outcome.campaign;
    outcomeBrandId = outcome.brandId;
  } catch (err) {
    // ONLY a P2002 (partial-unique race) is idempotent success — the transaction
    // has already rolled back (zero rows for this loser), so we read the winner's
    // existing replica on a fresh connection and hand it back. Every other error
    // (P2003 foreign-key, connection reset, ...) propagates untouched.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const existing = await db.campaign.findFirst({
        where: { userId: creatorId, name: attemptedName, archivedAt: null },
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

  return { ok: true, status: "created", campaign: created };
}
