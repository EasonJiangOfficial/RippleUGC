/**
 * WHICH CAMPAIGN ROWS COUNT TOWARD THE UGC DEAL CAP — one rule, two forms.
 *
 * The cap has two halves that must never disagree:
 *   - the COUNT (`ownActiveCampaignWhere`, a Prisma WHERE): how many deals a
 *     creator holds against their plan's limit;
 *   - the GATE (`canCreateCampaign`, lib/plan.ts): whether a NEW row may be
 *     written at the limit.
 *
 * They drifted twice. Joining a community still ran the gate although its row
 * was never counted (fixed 2026-10-23, #1851), and every brand or standalone
 * program join kept running it after that, although a joined replica
 * (`masterCampaignId` set) has never been counted at all. A creator at their
 * cap was refused a join that would not have moved the count by one.
 *
 * ⛔ THE RULE: THE CAP REFUSES ONLY A ROW THE CAP COUNTS. Every path that
 * writes a new campaign row asks {@link countsTowardDealCap} about the row it
 * is about to write and runs `canCreateCampaign` only when the answer is yes.
 * The JS predicate and the WHERE below live in this file, side by side, so a
 * change to one is a change in front of the other.
 *
 * Pure: no Prisma client, no server imports, so every join path can import it
 * without dragging in the archive service.
 */
import { Prisma } from "@prisma/client";

import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/**
 * The WHERE clause for campaigns that COUNT TOWARD THE PERSONAL PLAN CAP —
 * the creator's OWN campaigns only. A joined brand/community program replica
 * (created by lib/campaign/join-campaign.ts with `masterCampaignId` set) is
 * NOT the creator's own campaign: it must never consume a plan slot, never
 * force a downgrade reconcile, and never be archived by one. Owner-reported
 * bug 2026-07-02: joining open programs (Cantina, "UGC Program" campaigns,
 * communities) was eating the campaign cap and those programs were being
 * archived on downgrade with no way to reactivate. `masterCampaignId: null`
 * is the single discriminator (own standalone campaign).
 *
 * Re-exported from lib/campaign-archive.ts, which every reader imports it from.
 */
export function ownActiveCampaignWhere(
  userId: string,
): Prisma.CampaignWhereInput {
  return {
    userId,
    archivedAt: null,
    masterCampaignId: null,
    // Community program replicas + open master templates (isMaster/isJoinable)
    // never consume a personal plan slot — archiving them hides programs other
    // creators joined (owner bug 2026-07-03: Cantina/Liftoff masters vanished).
    AND: [
      { NOT: { isMaster: true, isJoinable: true } },
      // SQL NOT (brandId = userId) is UNKNOWN for ordinary brandId=NULL
      // campaigns, so it silently drops every personal deal. Spell out the
      // null branch. The other branch admits only foreign non-community brands;
      // org-root campaigns remain excluded from count, chooser and archive.
      {
        OR: [
          { brandId: null },
          {
            brandId: { not: userId },
            brand: { orgType: { not: COMMUNITY_ORG_TYPE } },
          },
        ],
      },
    ],
  };
}

/** The shape of a row about to be written, as far as the cap cares. */
export interface DealCapRow {
  readonly masterCampaignId: string | null | undefined;
  readonly brandId: string | null | undefined;
  /**
   * The linked brand's `orgType` (`BRAND` | `COMMUNITY`). Only read when
   * `brandId` is set. Not loaded (`undefined`) is treated as COUNTING, so a
   * caller that forgot to load it keeps the cap rather than skipping it.
   */
  readonly brandOrgType?: string | null;
  readonly isMaster?: boolean | null;
  readonly isJoinable?: boolean | null;
}

/**
 * Would this row, once written ACTIVE for `userId`, be counted by
 * {@link ownActiveCampaignWhere}? The same branches in the same order:
 *
 *   - a joined replica (`masterCampaignId` set) never counts;
 *   - an open master template (`isMaster && isJoinable`) never counts;
 *   - a personal deal (`brandId` null) counts;
 *   - the org-root shape (`brandId === userId`) never counts;
 *   - a row linked to a foreign COMMUNITY org never counts; any other foreign
 *     brand counts.
 */
export function countsTowardDealCap(userId: string, row: DealCapRow): boolean {
  if (row.masterCampaignId != null) return false;
  if (row.isMaster === true && row.isJoinable === true) return false;
  if (row.brandId == null) return true;
  if (row.brandId === userId) return false;
  return row.brandOrgType !== COMMUNITY_ORG_TYPE;
}

/**
 * The per-creator deal-cap lock. Every path that checks a creator's cap and
 * then adds an active deal for them takes it FIRST in its transaction, before
 * the count, so a coach and the student adding a deal at the same moment
 * cannot both pass a cap with room for one. Released at COMMIT/ROLLBACK.
 * Same idiom as lib/campaign/join-creator-lock.ts. Takers: createCreatorDeal,
 * restoreMemberDeal, restoreCampaign, restoreCampaignsOnUpgrade and the
 * brand-org invite accept.
 */
export function dealCapLockKey(ownerUserId: string): string {
  return `deal-create:${ownerUserId}`;
}

export async function acquireDealCapLock(
  tx: Pick<Prisma.TransactionClient, "$executeRaw">,
  ownerUserId: string,
): Promise<void> {
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${dealCapLockKey(ownerUserId)}, 0))`,
  );
}
