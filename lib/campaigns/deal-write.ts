/**
 * THE ONE WRITE PATH for a creator's own UGC deal: create and edit.
 *
 * POST /api/campaigns and PATCH /api/campaigns/[id] (the creator, on their own
 * deal) delegate here, and so do a community coach's routes acting for a
 * student. Same validation, same strips, same guards, same write, so the two
 * doors can never drift apart. The routes keep only their own session gate
 * and turn each result kind into their own status and sentence.
 *
 * Results are discriminated, never thrown, except a database failure that is
 * not a name clash (the route's 500).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign, type Plan } from "@/lib/plan";
import { toNumOrNull } from "@/lib/money";
import {
  FLAT_DECREASING_RATE_MESSAGE,
  violatesFlatMonotonicRates,
} from "@/lib/pay-validation";
import { syncDriveCustomTimesForCampaigns } from "@/lib/drive/custom-times";
import { DEAL_CHANGED_MESSAGE } from "@/lib/org/member-deal-edit";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import { acquireDealCapLock, dealCapLockKey } from "@/lib/campaign/deal-cap-scope";
import {
  dealCreateSchema,
  dealPatchSchema,
  type CpmTier,
  type DealCreate,
  type DealEditableField,
  type DealEditableValues,
  type DealPatch,
  type ViewBonusTier,
} from "@/lib/campaigns/deal-fields";

/** zod's `flatten().fieldErrors`, or one sentence. Sent as the 400's `error`. */
export type DealFieldErrors = Record<string, string[] | undefined> | string;

/** Every editable column, named. Never `*`. */
export const DEAL_EDITABLE_SELECT = {
  name: true,
  description: true,
  color: true,
  defaultHashtags: true,
  dailyVideos: true,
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
  viewAggregationMode: true,
  viewFreezeDays: true,
  retainerEnabled: true,
  retainerAmount: true,
  flatRateEnabled: true,
  flatRateAmount: true,
} as const satisfies Record<DealEditableField, true>;

type DealEditableRow = Prisma.CampaignGetPayload<{ select: typeof DEAL_EDITABLE_SELECT }>;

const tiersOrNull = <T>(v: Prisma.JsonValue): T[] | null => (Array.isArray(v) ? (v as T[]) : null);

/** A row's editable values, JSON-safe (Decimals as numbers, Json tiers as arrays). */
export function toDealEditableValues(row: DealEditableRow): DealEditableValues {
  return {
    name: row.name,
    description: row.description,
    color: row.color,
    defaultHashtags: row.defaultHashtags,
    dailyVideos: row.dailyVideos,
    paymentPerVideo: toNumOrNull(row.paymentPerVideo),
    basePayMinViews: row.basePayMinViews,
    viewBonuses: tiersOrNull<ViewBonusTier>(row.viewBonuses),
    // The mode columns are free text with schema defaults; every write path
    // validates them against these enums.
    viewBonusMode: row.viewBonusMode as DealEditableValues["viewBonusMode"],
    cpmRate: toNumOrNull(row.cpmRate),
    cpmViewUnit: row.cpmViewUnit,
    cpmCapViews: row.cpmCapViews,
    cpmTiers: tiersOrNull<CpmTier>(row.cpmTiers),
    cpmMode: row.cpmMode as DealEditableValues["cpmMode"],
    cpmMinViews: row.cpmMinViews,
    tierEvaluationMode: row.tierEvaluationMode as DealEditableValues["tierEvaluationMode"],
    viewAggregationMode: row.viewAggregationMode as DealEditableValues["viewAggregationMode"],
    viewFreezeDays: row.viewFreezeDays,
    retainerEnabled: row.retainerEnabled,
    retainerAmount: toNumOrNull(row.retainerAmount),
    flatRateEnabled: row.flatRateEnabled,
    flatRateAmount: toNumOrNull(row.flatRateAmount),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";
}

/**
 * Whether this campaign is BRAND-SPONSORED — its brand-controlled lanes
 * (name/hashtags/daily/pay) are owned by the brand, so the PATCH strip fires and
 * the creator-facing page hides the edit affordances. Computed from the canonical
 * isBrandSponsoredCampaign predicate (brandId set AND brand.orgType !==
 * "COMMUNITY"). A COMMUNITY-org replica carries a brandId but is creator-owned →
 * NOT sponsored → editable. FAIL CLOSED: a brand-linked row whose orgType didn't
 * load reads as sponsored (isBrandSponsoredCampaign returns false for a missing
 * orgType — fail-OPEN for this lock decision — so treat "brandId set but orgType
 * absent" as sponsored). Callers MUST select/include `brand.orgType`.
 */
export function isBrandSponsoredReplica(campaign: {
  brandId: string | null;
  brand?: { orgType?: string | null } | null;
}): boolean {
  if (campaign.brandId !== null && campaign.brand?.orgType == null) return true;
  return isBrandSponsoredCampaign(campaign);
}

// ─── create ─────────────────────────────────────────────────────────────────

// The per-creator deal-cap lock lives beside the cap's own scope
// (lib/campaign/deal-cap-scope.ts), so light callers (invite accept, archive)
// take it without loading this module.
export { acquireDealCapLock, dealCapLockKey };

/**
 * The create response's account projection. A bare
 * `include: { connectedAccounts: true }` would serialize every ConnectedAccount
 * column into a browser-facing response: the AES-256-GCM ciphertexts
 * (accessToken / refreshToken / pageAccessToken / browserCookies), the
 * residential proxyUrl, the anti-detection fingerprintSeed and the raw
 * cookie / re-auth lifecycle timestamps. A new deal has zero accounts, but the
 * bare include is a token-leak footgun. LIVE accounts only: a cross-provider
 * reconnect soft-retires the superseded row but KEEPS its `campaignId` (see
 * lib/accounts/retire-superseded.ts), so `campaignId` alone is not "live".
 */
export const DEAL_CREATE_INCLUDE = {
  connectedAccounts: {
    where: { disconnectedAt: null },
    select: {
      id: true,
      platform: true,
      username: true,
      tokenExpiresAt: true,
      provider: true,
    },
  },
} satisfies Prisma.CampaignInclude;

export type CreatedDeal = Prisma.CampaignGetPayload<{ include: typeof DEAL_CREATE_INCLUDE }>;

/**
 * The owner is at the cap. `message` is the owner's own sentence (second
 * person, lib/plan.ts `dealCapRefusalReason`); `reason`, `plan`, `limit` and
 * `count` are the same numbers, for a caller speaking about the owner.
 */
export type DealCapRefusal = {
  kind: "cap";
  reason: "TRIAL_ENDED" | "LIMIT";
  plan: Plan;
  limit: number;
  count: number;
  message: string;
};

export type CreateCreatorDealResult =
  | { kind: "ok"; campaign: CreatedDeal }
  | DealCapRefusal
  | { kind: "name-taken" }
  | { kind: "invalid"; error: DealFieldErrors }
  /** The owner user does not exist. */
  | { kind: "not-found" };

export type CreateCreatorDealInput = {
  ownerUserId: string;
  /**
   * Re-checked on the owner's user row INSIDE the transaction, after the lock:
   * no match is `not-found`. A coach create passes the roster membership, so a
   * student who left the community after the gate read gets no new deal.
   */
  ownerWhere?: Prisma.UserWhereInput;
} & DealCreate;

/**
 * Create a personal UGC deal owned by `ownerUserId`. The cap check, the name
 * check and the create run in ONE transaction under the owner's deal-cap lock.
 */
export async function createCreatorDeal(
  input: CreateCreatorDealInput,
): Promise<CreateCreatorDealResult> {
  const { ownerUserId, ownerWhere, ...fields } = input;
  const parsed = dealCreateSchema.safeParse(fields);
  if (!parsed.success) return { kind: "invalid", error: parsed.error.flatten().fieldErrors };
  const { name } = parsed.data;
  if (!name.trim()) {
    return { kind: "invalid", error: { name: ["UGC deal name must be a non-empty string"] } };
  }

  try {
    return await prisma.$transaction(async (tx): Promise<CreateCreatorDealResult> => {
      // FIRST, before the count: the second of two concurrent creates waits
      // here and then counts the first one's committed row.
      await acquireDealCapLock(tx, ownerUserId);

      if (
        ownerWhere &&
        !(await tx.user.findFirst({ where: { ...ownerWhere, id: ownerUserId }, select: { id: true } }))
      ) {
        return { kind: "not-found" };
      }

      const check = await canCreateCampaign(ownerUserId, tx);
      if (!check.allowed) {
        const { cap } = check;
        if (!cap) return { kind: "not-found" };
        return {
          kind: "cap",
          reason: cap.trialEnded ? "TRIAL_ENDED" : "LIMIT",
          plan: cap.plan,
          limit: cap.limit,
          count: cap.count,
          message: check.reason,
        };
      }

      // Only ACTIVE campaigns count for the name-conflict check. Soft-archived
      // campaigns remain in the table but are hidden and excluded from the plan
      // cap, so a creator with headroom may reuse an archived campaign's name
      // for a new active one. (The DB enforces this too via a PARTIAL unique
      // index on (userId, name) WHERE archivedAt IS NULL — see schema +
      // migration 20260608110000_campaign_active_name_unique.)
      const existing = await tx.campaign.findFirst({
        where: { userId: ownerUserId, name, archivedAt: null },
        select: { id: true },
      });
      if (existing) return { kind: "name-taken" };

      const campaign = await tx.campaign.create({
        data: { userId: ownerUserId, ...parsed.data },
        include: DEAL_CREATE_INCLUDE,
      });
      return { kind: "ok", campaign };
    });
  } catch (err) {
    // A same-name row committed by another path (a rename) after the check:
    // the partial unique index answers. The transaction already rolled back.
    if (isUniqueViolation(err)) return { kind: "name-taken" };
    throw err;
  }
}

// ─── edit ───────────────────────────────────────────────────────────────────

/** The Swello mapping fields the PATCH (and GET) response derives capabilities from. */
export const FACEBOOK_CAPABILITY_SELECT = {
  remoteAccountId: true, connectedAccountId: true, platform: true, schedulable: true, facebookLinked: true, trialReelEligible: true,
  creatorMapping: { select: { campaignId: true, creatorUserId: true, revokedAt: true } },
} as const;

/**
 * The edit response's account projection.
 *
 * Display surface (the PATCH response's connectedAccounts, mirrored into client
 * campaign state) — exclude soft-disconnected rows so a rename/recolor response
 * can't resurrect a disconnected account as "connected". Mirrors the GET
 * handler's filter (#838).
 *
 * CREDENTIAL SENTINEL (P1-GATE2 F5 + codex F4): a bare `include` shipped EVERY
 * ConnectedAccount column into this browser response — the AES-256-GCM
 * ciphertexts (accessToken, refreshToken, pageAccessToken, browserCookies), the
 * residential proxyUrl and the anti-detection fingerprintSeed. This is an
 * explicit response-safe field set so the secrets are never queried, let alone
 * serialized. cookieLinkedAt / cookieExpiresAt are raw account lifecycle
 * metadata — the shared forbidden-field sentinel classifies both as
 * never-serialize. needsReauthAt is NOT selected: the GET handler only queries
 * it to derive tokenExpired then strips it, and this response derives nothing,
 * so the two verbs' raw-column projections stay identical (codex F4 round-2).
 */
export const DEAL_PATCH_INCLUDE = {
  connectedAccounts: {
    where: { disconnectedAt: null },
    select: {
      id: true,
      platform: true,
      username: true,
      platformUserId: true,
      provider: true,
      providerAccountId: true,
      swelloAccountMapping: { select: FACEBOOK_CAPABILITY_SELECT },
      tokenExpiresAt: true,
      createdAt: true,
    },
  },
} satisfies Prisma.CampaignInclude;

export type PatchedDeal = Prisma.CampaignGetPayload<{ include: typeof DEAL_PATCH_INCLUDE }>;

export type ApplyCreatorDealPatchResult =
  /** `isOrgOwnedRow`: the org's own master (the only row whose budgetCap a caller may echo back). */
  | { kind: "ok"; campaign: PatchedDeal; isOrgOwnedRow: boolean }
  | { kind: "invalid"; error: DealFieldErrors }
  | { kind: "name-taken" }
  | { kind: "not-found" }
  /** The compare-and-set lost: the row changed since `expectedUpdatedAt`. */
  | { kind: "conflict"; message: string };

export interface ApplyCreatorDealPatchInput {
  ownerUserId: string;
  campaignId: string;
  /** The raw PATCH body, parsed here by `dealPatchSchema`. */
  body: unknown;
  /**
   * Compare-and-set: write only while the row still has this `updatedAt`.
   * Omitted = last write wins (the creator's own PATCH, as before).
   */
  expectedUpdatedAt?: Date | string;
  /**
   * Narrows which of the owner's rows this call may touch, on the read AND on
   * the compare-and-set write (a coach's editable set and roster membership),
   * so a row that leaves the set between the two is never written.
   */
  scopeWhere?: Prisma.CampaignWhereInput;
}

/**
 * Brand-SPONSORED campaigns: ALL fields below are owned by the brand and
 * propagated from /api/brand/campaign. Creators editing them would either be a
 * no-op (clobbered on next brand PATCH) or a real ownership conflict, so we
 * strip them. A COMMUNITY-org replica (brandId set, orgType COMMUNITY) is
 * creator-owned — the joiner controls these via the join wizard — so it is NOT
 * stripped (mirrors finish-join's isBrandSponsoredCampaign gate). FAIL CLOSED:
 * a brand-linked row whose orgType didn't load is treated as sponsored (strip),
 * so a load failure can never silently unlock brand config.
 * Keep this list in sync with BRAND_CONTROLLED_KEYS in /api/brand/campaign/route.ts
 */
function stripBrandControlled(updateData: DealPatch): void {
  delete updateData.name;
  delete updateData.paymentPerVideo;
  delete updateData.basePayMinViews;
  delete updateData.viewBonuses;
  delete updateData.viewBonusMode;
  delete updateData.cpmRate;
  delete updateData.cpmViewUnit;
  delete updateData.cpmCapViews;
  delete updateData.cpmTiers;
  delete updateData.cpmMode;
  delete updateData.cpmMinViews;
  delete updateData.tierEvaluationMode;
  // Stack 2 counting rules + retainer are brand-controlled on a sponsored
  // replica (mirrors BRAND_CONTROLLED_KEYS in /api/brand/campaign/route.ts).
  delete updateData.viewAggregationMode;
  delete updateData.viewFreezeDays;
  delete updateData.retainerEnabled;
  delete updateData.retainerAmount;
  delete updateData.flatRateEnabled;
  delete updateData.flatRateAmount;
  delete updateData.description;
  delete updateData.defaultHashtags;
  delete updateData.dailyVideos;
  delete updateData.color;
  // payCycleFrequency isn't in dealPatchSchema today but if it's added, it
  // belongs in this strip list too.
  // budgetCap is NOT stripped here — it has its own broader, ownership-based
  // gate (isOrgOwnedRow) that covers this branch too, plus self-serve and
  // COMMUNITY-org replicas this branch never reaches.
}

/**
 * Edit a UGC deal owned by `ownerUserId`: everything PATCH /api/campaigns/[id]
 * always did, plus an optional compare-and-set on `expectedUpdatedAt`.
 */
export async function applyCreatorDealPatch(
  input: ApplyCreatorDealPatchInput,
): Promise<ApplyCreatorDealPatchResult> {
  const { ownerUserId, campaignId, body, scopeWhere } = input;
  const where: Prisma.CampaignWhereInput = {
    id: campaignId,
    userId: ownerUserId,
    ...(scopeWhere ? { AND: [scopeWhere] } : {}),
  };

  const campaign = await prisma.campaign.findFirst({
    where,
    // brand.orgType — REQUIRED to decide brand-SPONSORED (isBrandSponsoredReplica)
    // vs a creator-owned COMMUNITY-org replica. A COMMUNITY-org replica carries a
    // brandId but its creator owns hashtags/daily/pay/name, so its edits must NOT
    // be stripped.
    include: { brand: { select: { orgType: true } } },
  });
  if (!campaign) return { kind: "not-found" };

  const parsed = dealPatchSchema.safeParse(body);
  if (!parsed.success) return { kind: "invalid", error: parsed.error.flatten().fieldErrors };

  let expectedUpdatedAt: Date | null = null;
  if (input.expectedUpdatedAt !== undefined) {
    expectedUpdatedAt = new Date(input.expectedUpdatedAt);
    if (Number.isNaN(expectedUpdatedAt.getTime())) {
      return { kind: "invalid", error: { expectedUpdatedAt: ["Invalid date"] } };
    }
  }

  const updateData: DealPatch = { ...parsed.data };
  if (isBrandSponsoredReplica(campaign)) stripBrandControlled(updateData);

  // budgetCap ownership gate (owner 2026-07-23 widening #981 — "budget cap is
  // a brand campaign type thing... it shouldn't appear on open campaigns or
  // campaigns you create yourself... budget cap is for brands"). Strip it
  // from EVERY creator-owned row's write — self-serve, COMMUNITY-org replica,
  // AND brand-sponsored replica alike — server-side consistency with the UI,
  // which no longer exposes a budget-cap control anywhere on the creator
  // page. Only the org's own MASTER row (`isMaster`, userId === the org's own
  // account) may actually set its own planning number. Independent of the
  // brand-controlled strip above, which still governs the brand-CONTROLLED
  // fields (name/pay/hashtags/dailyVideos/color) on isBrandSponsoredReplica
  // only — a COMMUNITY replica and a self-serve campaign keep editing those,
  // just never budgetCap.
  const isOrgOwnedRow = campaign.isMaster === true;
  if (!isOrgOwnedRow) {
    delete updateData.budgetCap;
  }

  // Bonus lanes are freely combinable (owner 2026-07-22): view bonuses, CPM,
  // both, or neither may be active on top of base pay. The former view
  // bonuses XOR CPM edit-boundary gate is removed — the aggregate engine
  // always composed a both-active structure (see lib/pay-validation.ts).

  // COMBINED_FLAT monotonic-rate guard on the RESULTING mode + schedule
  // (payload merged over the current row), post-strip so brand campaigns —
  // whose tier fields are stripped above — never trip it (their pay is owned
  // and validated by PATCH /api/brand/campaign). For a creator's OWN campaign,
  // COMBINED_FLAT reprices EVERY view at the highest crossed tier's rate, so a
  // downward rate step at a higher threshold cuts total pay when crossed (a
  // payout cliff). Only COMBINED_FLAT is restricted — marginal brackets
  // (PER_VIDEO / COMBINED_BRACKETED) never invert. Runs BEFORE the write (F5).
  if (
    updateData.tierEvaluationMode !== undefined ||
    updateData.cpmRate !== undefined ||
    updateData.cpmTiers !== undefined
  ) {
    const resultingMode =
      updateData.tierEvaluationMode ?? campaign.tierEvaluationMode;
    if (resultingMode === "COMBINED_FLAT") {
      const resultingRate =
        updateData.cpmRate !== undefined
          ? updateData.cpmRate
          : campaign.cpmRate;
      const resultingTiers =
        updateData.cpmTiers !== undefined
          ? updateData.cpmTiers
          : ((campaign.cpmTiers as ReadonlyArray<{
              views: number;
              ratePerUnit: number;
            }> | null) ?? null);
      if (
        violatesFlatMonotonicRates({
          cpmRate: resultingRate,
          cpmTiers: resultingTiers,
        })
      ) {
        return { kind: "invalid", error: FLAT_DECREASING_RATE_MESSAGE };
      }
    }
  }

  let updated: PatchedDeal;
  try {
    if (expectedUpdatedAt) {
      const { count } = await prisma.campaign.updateMany({
        where: { ...where, updatedAt: expectedUpdatedAt },
        data: updateData,
      });
      if (count === 0) return { kind: "conflict", message: DEAL_CHANGED_MESSAGE };
      updated = await prisma.campaign.findUniqueOrThrow({
        where: { id: campaignId },
        include: DEAL_PATCH_INCLUDE,
      });
    } else {
      updated = await prisma.campaign.update({
        where: { id: campaignId },
        data: updateData,
        include: DEAL_PATCH_INCLUDE,
      });
    }
  } catch (err) {
    // A rename onto another live deal's name hits the partial unique index
    // Campaign_userId_name_active_key (prisma/schema.prisma, model Campaign).
    // `name` is the only unique column this write touches.
    if (isUniqueViolation(err)) return { kind: "name-taken" };
    throw err;
  }

  if (typeof updateData.dailyVideos === "number" && updateData.dailyVideos > 0) {
    try {
      await syncDriveCustomTimesForCampaigns([campaignId], updateData.dailyVideos);
    } catch (err) {
      console.error(
        "[Campaign PATCH] drive customTimes sync failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  return { kind: "ok", campaign: updated, isOrgOwnedRow };
}
