/**
 * joinBrandCampaign — the ONE way a creator gets attached to a brand's master
 * campaign (campaign overhaul Phase 1b/2; plan:
 * docs/plans/admin-campaigns-and-join.md).
 *
 * Extracted from POST /api/campaigns/connect so every attach path shares the
 * same semantics: invite-code connect, admin link-creators, the admin
 * fuzzy-merge group route, and the creator browse-and-join flow.
 *
 * Behavior (mirrors the battle-tested connect route):
 *   1. Creator must be role CREATOR; master must be an unarchived brand row.
 *   2. If the creator already has an ACTIVE same-name campaign:
 *        - linked to a DIFFERENT brand → NAME_CONFLICT (never silently
 *          re-point someone else's brand relationship)
 *        - else → link it (brandId + masterCampaignId + FULL pay field copy —
 *          the creator copy is what campaign-pay-snapshot snapshots from, so
 *          a missing field makes new joiners snapshot defaults; Codex HIGH
 *          PR #280)
 *      Otherwise → create the replica. The plan-cap gate (canCreateCampaign)
 *      runs only for a row the cap counts (lib/campaign/deal-cap-scope.ts), and
 *      a replica never is one.
 *   3. AWAIT BrandMembership upsert (load-bearing: the brand creators list
 *      reads it; fire-and-forget was dropped on serverless freeze) + the
 *      inspiration auto-add + the campaign-niche stamp (both best-effort).
 */
import { Prisma, type Campaign } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign } from "@/lib/plan";
import { countsTowardDealCap } from "@/lib/campaign/deal-cap-scope";
import { isCreatorCapable } from "@/lib/creator/capability";
import {
  autoAddBrandCreatorsAsInspirationSources,
  syncGroupInspirationForCreator,
} from "@/lib/brand-inspiration";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import {
  getBrandApprovalCarryFields,
  getBrandApprovalRelinkFields,
} from "@/lib/campaign/brand-approval-carry";

export type JoinFailureCode =
  | "NOT_CREATOR"
  | "MASTER_NOT_FOUND"
  | "OWN_CAMPAIGN"
  | "NAME_CONFLICT"
  | "PLAN_CAP";

export type JoinResult =
  | { ok: true; status: "linked" | "created"; campaign: Campaign }
  | { ok: false; code: JoinFailureCode; message: string };

export interface JoinOptions {
  creatorId: string;
  masterCampaignId: string;
  /**
   * Copy the master's pay lane onto the creator's campaign. Default true (the
   * connect-route contract). The admin GROUP flow passes false when the master
   * is freshly created with blank pay — an unconditional copy would wipe each
   * creator's existing manual pay settings (audit-corrected assumption).
   */
  copyPay?: boolean;
  /**
   * Skip the plan-cap gate. Default false. The admin group flow sets true:
   * grouping RE-POINTS an existing campaign (no new active row), and when it
   * does create nothing the cap is irrelevant — an admin action must not fail
   * because a creator is at their plan limit.
   */
  bypassPlanCap?: boolean;
}

export async function joinBrandCampaign({
  creatorId,
  masterCampaignId,
  copyPay = true,
  bypassPlanCap = false,
}: JoinOptions): Promise<JoinResult> {
  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). This is the
  // SHARED gate for every attach path (invite-code connect, open-join, admin
  // link-creators), so all of them accept a dual-account creator identically. A
  // dedicated VA account and a non-enabled BRAND still fail NOT_CREATOR.
  const me = await prisma.user.findUnique({
    where: { id: creatorId },
    select: { role: true, isCreatorEnabled: true },
  });
  if (!isCreatorCapable(me)) {
    return {
      ok: false,
      code: "NOT_CREATOR",
      message: "Only creator accounts can join a brand UGC deal.",
    };
  }

  // Masters may be brand-linked (legacy invite-code rows included) OR
  // STANDALONE (isMaster, brandId null — owner 2026-07-01).
  // `include: { brand: { select: { orgType: true } } }` is REQUIRED (task
  // #53) — the brand-approval-carry helper fails closed without a loaded
  // `brand.orgType` (mirrors isBrandSponsoredCampaign's read-side contract).
  const master = await prisma.campaign.findFirst({
    where: {
      id: masterCampaignId,
      archivedAt: null,
      OR: [{ brandId: { not: null } }, { isMaster: true }],
    },
    include: { brand: { select: { orgType: true } } },
  });
  // Reject explicit REPLICAS (rows that themselves point at a master): joining
  // one would write replica-to-replica masterCampaignId links the admin list
  // neither counts nor manages (Codex #1). Legacy invite-code rows without a
  // master link keep working as before.
  if (!master || master.masterCampaignId) {
    return {
      ok: false,
      code: "MASTER_NOT_FOUND",
      message: "This UGC deal is no longer active.",
    };
  }

  // A creator can't join a master they OWN (admins own the standalone masters
  // they create). Without this, the same-name "existing" row below IS the
  // master itself, and linking it would set masterCampaignId to its own id —
  // corrupting the master. The joinable list now shows own masters (so the
  // owner sees their open campaigns); this guard stops the self-join cleanly.
  if (master.userId === creatorId) {
    return {
      ok: false,
      code: "OWN_CAMPAIGN",
      message:
        "This is a UGC deal you created — it's already yours. To test joining, use a different creator account.",
    };
  }

  // NB: this object is spread into prisma data OUTSIDE the call expression, so
  // it doesn't get Prisma's contextual typing — the two Json columns need the
  // explicit InputJsonValue cast (a read-side JsonValue / Prisma.JsonNull is
  // what the inline connect-route original passed contextually).
  const payFields = copyPay
    ? {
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
        // Stack 2 counting rules + retainer config travel to the replica —
        // the engine and sync paths resolve them from the post's account's
        // campaign (this replica). Mirrors finish-join-campaign's base copy.
        viewAggregationMode: master.viewAggregationMode,
        viewFreezeDays: master.viewFreezeDays,
        retainerEnabled: master.retainerEnabled,
        retainerAmount: master.retainerAmount,
        // One-time flat rate — brand-controlled, same replica-copy rationale
        // as the retainer above.
        flatRateEnabled: master.flatRateEnabled,
        flatRateAmount: master.flatRateAmount,
        // Non-pay DEFAULTS also seed a NEW joiner (owner 2026-07-02): the
        // campaign's default hashtags, daily video limit, and logo. This
        // object is only ever spread on create / FIRST link (the alreadyLinked
        // guard below skips it on re-joins), so existing members are untouched.
        defaultHashtags: master.defaultHashtags,
        dailyVideos: master.dailyVideos,
        logo: master.logo,
      }
    : {};

  // ACTIVE same-name row: link it. A soft-archived same-name campaign is
  // hidden and excluded from the cap — never auto-relinked (matches the
  // partial unique on active rows).
  const existing = await prisma.campaign.findFirst({
    where: { userId: creatorId, name: master.name, archivedAt: null },
    select: { id: true, brandId: true, masterCampaignId: true, isMaster: true },
  });

  let campaign: Campaign;
  let status: "linked" | "created";

  if (existing) {
    // Same-class sweep (Codex R2 #2): a same-name row that is a MASTER the creator
    // OWNS is NEVER a link target. Masters are exempt from the active-name unique
    // index, so a creator-capable leader whose own standalone master shares this
    // name would otherwise fall through to the link-update below, which sets
    // masterCampaignId on the master itself — corrupting the hierarchy and
    // orphaning its replicas. Force a rename-first conflict instead.
    if (existing.isMaster) {
      return {
        ok: false,
        code: "NAME_CONFLICT",
        message:
          "You already have a UGC deal with this name that you own as a master UGC deal. Rename it first, then join.",
      };
    }
    if (existing.brandId && existing.brandId !== master.brandId) {
      return {
        ok: false,
        code: "NAME_CONFLICT",
        message:
          "You already have a UGC deal with this name linked to another brand. Rename it first, then join.",
      };
    }
    // Same brand, but the row is already grouped under a DIFFERENT master:
    // silently re-pointing would detach its posts/history from that group and
    // overwrite its pay with the new master's (Codex #2).
    if (
      existing.masterCampaignId &&
      existing.masterCampaignId !== master.id
    ) {
      return {
        ok: false,
        code: "NAME_CONFLICT",
        message:
          "You already have a UGC deal with this name in another UGC deal group. Rename it first, then join.",
      };
    }
    // Idempotent re-join (verification-sweep HIGH): a row ALREADY linked to
    // this master keeps its pay untouched — the group flow deliberately
    // preserves creators' manual pay (copyPay=false), and a later invite-code
    // re-paste or admin link must not blow it away with the master's (often
    // blank) lane. Pay copies only on the FIRST link.
    const alreadyLinked = existing.masterCampaignId === master.id;
    campaign = await prisma.campaign.update({
      where: { id: existing.id },
      data: {
        brandId: master.brandId,
        masterCampaignId: master.id,
        ...(alreadyLinked ? {} : payFields),
        // Brand-approval carry (task #53, owner 2026-07-18): a re-link is a
        // fresh join event, so brand rules travel EVERY time (unlike
        // payFields, which is deliberately skipped once already-linked to
        // protect a creator's own pay edits) — requireApproval/approvalMode
        // ALWAYS align to the master; postIntervalMin only overwrites when
        // the master has a non-null value (an admin-customized replica
        // value survives when the master has no cadence set).
        ...(getBrandApprovalRelinkFields(master) ?? {}),
      },
    });
    status = "linked";
  } else {
    // The cap refuses only a row the cap counts (lib/campaign/deal-cap-scope.ts).
    // The replica written below carries `masterCampaignId`, which the count has
    // always left out, so a brand, standalone or community join never runs it
    // (owner, 2026-10-23: a community join is not a UGC deal; the same holds
    // for every program replica).
    if (
      !bypassPlanCap &&
      countsTowardDealCap(creatorId, {
        masterCampaignId: master.id,
        brandId: master.brandId,
        brandOrgType: master.brand?.orgType,
      })
    ) {
      const planCheck = await canCreateCampaign(creatorId);
      if (!planCheck.allowed) {
        return {
          ok: false,
          code: "PLAN_CAP",
          message: planCheck.reason ?? "UGC Deal limit reached.",
        };
      }
    }
    try {
      campaign = await prisma.campaign.create({
        data: {
          userId: creatorId,
          name: master.name,
          description: master.description,
          color: master.color,
          brandId: master.brandId,
          masterCampaignId: master.id,
          ...payFields,
          // Brand-approval carry (task #53): unconditional on CREATE — a
          // brand-sponsored master's requireApproval/approvalMode/
          // postIntervalMin travel onto the new replica; `null` (standalone/
          // COMMUNITY/orgType-unloaded) carries NOTHING, replica keeps
          // schema defaults.
          ...(getBrandApprovalCarryFields(master) ?? {}),
        },
      });
      status = "created";
    } catch (err) {
      // Graceful concurrent first-join (verifier F2): two parallel first-joins
      // (two tabs) both read `existing` as null, then race this create against
      // the partial unique Campaign_userId_name_active_key. The data invariant
      // already holds either way (the DB refuses the duplicate row) — only the
      // LOSER's response needs to look graceful instead of a generic 500. On a
      // unique-constraint miss, re-run the same existing-replica lookup the
      // alreadyLinked branch above uses and hand back its row with alreadyLinked
      // semantics; the winner's own call already ran the membership/inspiration/
      // niche side effects, so this loser does NOT re-run the best-effort ones
      // (would race the winner's still-in-flight inspiration/niche work and
      // duplicate it). The BrandMembership upsert is the one exception: it is
      // idempotent BY DESIGN (unique on brandId+creatorId, `update: {}` on a
      // hit) specifically so both the winner and a racing loser can safely call
      // it — and callers (e.g. the invite-code connect route) hand this loser's
      // response a brand-scoped redirect, so it must be a member before this
      // returns (verifier finding, PR #1120: a brand-linked master with no
      // upsert here left the loser 404-ing on /community-view/{brandId}). Any
      // other error (including the pathological case where the race lookup
      // finds nothing) propagates untouched.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const racedExisting = await prisma.campaign.findFirst({
          where: { userId: creatorId, name: master.name, archivedAt: null },
        });
        if (racedExisting) {
          if (master.brandId) {
            await prisma.brandMembership.upsert({
              where: {
                brandId_creatorId: { brandId: master.brandId, creatorId },
              },
              create: { brandId: master.brandId, creatorId },
              update: {},
            });
          }
          return { ok: true, status: "linked", campaign: racedExisting };
        }
      }
      throw err;
    }
  }

  // Load-bearing membership FIRST (the brand creators list reads it), then the
  // best-effort side effects — all awaited (fire-and-forget is dropped when
  // the serverless function freezes after responding).
  if (master.brandId) {
    await prisma.brandMembership.upsert({
      where: {
        brandId_creatorId: { brandId: master.brandId, creatorId },
      },
      create: { brandId: master.brandId, creatorId },
      update: {},
    });
    await autoAddBrandCreatorsAsInspirationSources(campaign.id, creatorId).catch(
      (e) => console.error("[join-campaign] inspiration auto-add failed:", e),
    );
  } else {
    // Standalone group: mutual inspiration among the master's members.
    await syncGroupInspirationForCreator(master.id, creatorId);
  }
  await stampCreatorNicheFromCampaign(campaign.id, creatorId);

  return { ok: true, status, campaign };
}
