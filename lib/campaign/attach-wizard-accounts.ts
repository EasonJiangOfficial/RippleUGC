/**
 * attachWizardConnectedAccounts — attach the accounts a creator connected
 * INLINE during the join wizard (step 5) to the replica the wizard just
 * created at FINISH.
 *
 * The join wizard connects accounts at the ACCOUNT LEVEL (no campaignId — no
 * campaign exists during the wizard), so those accounts land ORPHANED
 * (campaignId null). Once FINISH commits the replica, this attaches them,
 * reusing the SAME campaign-attach safety line the reconciler + PFM webhook
 * share — {@link decideCampaignAttach} — so the three writers can never
 * diverge on when an account may (or may not) move onto a campaign.
 *
 * INVARIANTS (owner contract):
 *   - SERVER-VERIFIED OWNERSHIP: only ever touches (a) a campaign owned by the
 *     session creator and (b) ConnectedAccount rows whose `userId` is that same
 *     creator. A client-supplied account id is NEVER trusted — callers pass
 *     PLATFORMS only, and the account is re-derived server-side from
 *     (creatorId, platform). Another user's account can never be attached.
 *   - NEVER MUTATES THE MASTER: refuses outright if the target campaign is a
 *     master row (a replica never is; this is a defensive backstop). It writes
 *     ONLY ConnectedAccount.campaignId — never any Campaign row.
 *   - NEVER STEALS AN IN-USE ACCOUNT: an account actively bound to a DIFFERENT
 *     campaign is reported via `boundElsewhere` (surfaced on the campaign page
 *     after finish) and left exactly where it is — the join still succeeds.
 *   - ONE ACCOUNT PER PLATFORM PER CAMPAIGN: if the replica already has an
 *     active account on a platform, that platform is a no-op.
 */
import type { Platform, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  decideCampaignAttach,
  type BoundElsewhereOutcome,
} from "@/lib/providers/pfm-reconcile";

/** Platforms the wizard can connect — mirrors the accounts-page connect set. */
const VALID_PLATFORMS: readonly Platform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

/** Narrow an unknown/loose platform hint to the supported enum set (dedup). */
export function normalizeWizardPlatforms(
  raw: readonly string[] | null | undefined,
): Platform[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<Platform>();
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const upper = value.toUpperCase();
    if ((VALID_PLATFORMS as readonly string[]).includes(upper)) {
      out.add(upper as Platform);
    }
  }
  return Array.from(out);
}

export interface AttachWizardResult {
  /** Rows newly attached to the replica (orphans adopted). */
  readonly attached: ReadonlyArray<{ readonly id: string; readonly platform: Platform }>;
  /**
   * Platforms whose account is actively bound to ANOTHER campaign, so it was
   * NOT moved. Surfaced on the campaign page (via the shared be_* channel) so
   * the creator sees "already connected to <campaign>" instead of a silent
   * no-op. Shares BoundElsewhereOutcome with the reconciler.
   */
  readonly boundElsewhere: readonly BoundElsewhereOutcome[];
}

export interface AttachWizardInput {
  readonly creatorId: string;
  /** The replica the wizard just created (finish result). */
  readonly campaignId: string;
  /** Platforms the joiner connected during the wizard (hint; server re-derives). */
  readonly platforms: readonly Platform[];
}

/** Minimal Prisma surface — injectable so unit tests pass a mock. */
type AttachWizardDb = Pick<PrismaClient, "campaign" | "connectedAccount">;

export async function attachWizardConnectedAccounts(
  input: AttachWizardInput,
  db: AttachWizardDb = prisma,
): Promise<AttachWizardResult> {
  const { creatorId, campaignId } = input;
  const platforms = normalizeWizardPlatforms(input.platforms as string[]);
  const attached: Array<{ id: string; platform: Platform }> = [];
  const boundElsewhere: BoundElsewhereOutcome[] = [];

  if (platforms.length === 0) return { attached, boundElsewhere };

  // Server-verified ownership: the target campaign must belong to this creator
  // AND must not be a master (never attach into / mutate a master). A replica
  // is never a master, so isMaster true here means a caller aimed the helper at
  // the wrong row — refuse rather than risk mutating shared config.
  const campaign = await db.campaign.findFirst({
    where: { id: campaignId, userId: creatorId },
    select: { id: true, isMaster: true },
  });
  if (!campaign || campaign.isMaster) return { attached, boundElsewhere };

  for (const platform of platforms) {
    // One-per-platform-per-campaign: if the replica already has an active
    // account on this platform, there is nothing to adopt.
    const occupied = await db.connectedAccount.findFirst({
      where: { campaignId, platform, disconnectedAt: null },
      select: { id: true },
    });
    if (occupied) continue;

    // Prefer an ORPHANED account of this platform (the just-connected inline
    // account is orphaned — no campaign existed at connect time). Newest first
    // so a fresh connect wins over an older orphan.
    const orphan = await db.connectedAccount.findFirst({
      where: {
        userId: creatorId,
        platform,
        campaignId: null,
        disconnectedAt: null,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, campaignId: true, disconnectedAt: true },
    });

    if (orphan) {
      // decideCampaignAttach on an orphaned (campaignId null) row returns
      // "attach" — the shared adopt path.
      const decision = decideCampaignAttach(
        { campaignId: orphan.campaignId, disconnectedAt: orphan.disconnectedAt },
        campaignId,
      );
      if (decision.action === "attach") {
        await db.connectedAccount.update({
          where: { id: orphan.id },
          data: { campaignId },
        });
        attached.push({ id: orphan.id, platform });
      }
      continue;
    }

    // No orphan → is there an account of this platform actively bound to a
    // DIFFERENT campaign? If so, report it (never move it); the join succeeds.
    const bound = await db.connectedAccount.findFirst({
      where: {
        userId: creatorId,
        platform,
        disconnectedAt: null,
        campaignId: { not: null },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, campaignId: true, disconnectedAt: true },
    });
    if (!bound || bound.campaignId == null) continue;

    const decision = decideCampaignAttach(
      { campaignId: bound.campaignId, disconnectedAt: bound.disconnectedAt },
      campaignId,
    );
    if (decision.action === "bound_elsewhere") {
      // Name the OTHER campaign, scoped to this creator so no foreign tenant's
      // campaign name can ever leak.
      const boundCamp = await db.campaign.findFirst({
        where: { id: decision.currentCampaignId, userId: creatorId },
        select: { name: true },
      });
      boundElsewhere.push({
        platform,
        campaignId: decision.currentCampaignId,
        campaignName: boundCamp?.name ?? null,
        reason: "bound_elsewhere",
      });
    }
    // decision.action === "noop" (already on this campaign — impossible past
    // the occupied check) or "attach" (unreachable for a bound row) → nothing.
  }

  return { attached, boundElsewhere };
}
