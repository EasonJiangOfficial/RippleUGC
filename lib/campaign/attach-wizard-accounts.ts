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
import { getPfmLinkedAccount } from "@/lib/oauth-pfm-pending-attach";

/**
 * Resolve the SERVER-VERIFIED just-linked PFM provider-account id for a
 * (creator, platform) — the webhook-recorded marker. Injectable so unit tests
 * stay hermetic (no Redis); defaults to the real Redis-backed reader, which
 * FAILS OPEN (returns null) so the newest-orphan fallback always applies when
 * no marker exists / Redis is down.
 */
type LinkedAccountResolver = (
  userId: string,
  platform: Platform,
) => Promise<string | null>;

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
  getLinkedAccountId: LinkedAccountResolver = getPfmLinkedAccount,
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

    // ATOMIC CLAIM helper (mirrors pfm-reconcile's occupied-slot updateMany):
    // the findFirst→update gap is racy — a concurrent finish/assignment could
    // bind the row in between, and an UNCONDITIONAL update({ where:{id} }) would
    // silently STEAL it off that campaign, violating the never-steal invariant.
    // Assert the EXACT pre-state in the WHERE (this row, this creator, still
    // orphaned, still active). count===0 means we lost the race → skip, and do
    // NOT report it attached (no false success on a row some other writer owns).
    const claimOrphan = async (id: string): Promise<boolean> => {
      const claim = await db.connectedAccount.updateMany({
        where: { id, userId: creatorId, campaignId: null, disconnectedAt: null },
        data: { campaignId },
      });
      return claim.count === 1;
    };

    // The NEWEST claimable orphan for THIS platform (same creator, still
    // unbound, still active). Shared by the D1 stale-marker rule and the
    // no-marker fallback below so both consult the exact same slot.
    const findNewestOrphan = () =>
      db.connectedAccount.findFirst({
        where: {
          userId: creatorId,
          platform,
          campaignId: null,
          disconnectedAt: null,
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, campaignId: true, disconnectedAt: true },
      });

    // Prefer the SERVER-VERIFIED identity the PFM webhook recorded for THIS
    // connect — a marker keyed by (creator, platform) holding the exact PFM
    // providerAccountId it just linked. Newest-first alone is WRONG when the
    // just-connected account is a RECONNECT: an upsert keeps the row's original
    // createdAt, so a newer, unrelated orphan on the same platform would win the
    // slot and the campaign would post from the wrong account. When the marker
    // resolves to a FREE account we bind EXACTLY that account and never guess;
    // when it resolves to an already-BOUND account we treat it as presumptively
    // STALE if a fresh orphan is claimable (the marker is last-writer-wins — see
    // the bound_elsewhere branch below), else report bound_elsewhere.
    //
    // The lookup is fenced to the same creator + platform + active, but
    // deliberately does NOT filter campaignId: if the just-connected account is
    // already bound to ANOTHER campaign we must SEE it here and report
    // bound_elsewhere. The old campaignId:null filter HID that row, so the
    // newest-orphan fallback then bound a DIFFERENT, unrelated orphan and the
    // campaign posted from the wrong account (the bug this fixes). A stale /
    // foreign / last-writer-wins marker that names no owned active row (the
    // userId fence rejects a foreign one) resolves to null here and falls through
    // to the newest-orphan path below, exactly as a missing marker would.
    const linkedProviderAccountId = await getLinkedAccountId(creatorId, platform);
    if (linkedProviderAccountId) {
      const markerAccount = await db.connectedAccount.findFirst({
        where: {
          userId: creatorId,
          platform,
          disconnectedAt: null,
          providerAccountId: linkedProviderAccountId,
        },
        select: { id: true, campaignId: true, disconnectedAt: true },
      });
      if (markerAccount) {
        const decision = decideCampaignAttach(
          {
            campaignId: markerAccount.campaignId,
            disconnectedAt: markerAccount.disconnectedAt,
          },
          campaignId,
        );
        if (decision.action === "attach") {
          // rule 3 — the marker resolves to a FREE (orphaned) account: claim
          // EXACTLY that account atomically. No fallback (guessing would risk a
          // wrong account).
          if (await claimOrphan(markerAccount.id)) {
            attached.push({ id: markerAccount.id, platform });
          }
        } else if (decision.action === "bound_elsewhere") {
          // The marker resolves to an account already live on a DIFFERENT
          // campaign — but the marker is keyed (creator, platform) and is
          // LAST-WRITER-WINS: every social.account.updated webhook overwrites
          // it, so a STALE bound marker can name an old account while the
          // ACTUAL just-connected account sits fresh and orphaned. Distinguish:
          //   rule 1 (stale marker): a claimable orphan exists → presume the
          //     marker stale and adopt the NEWEST orphan via the same atomic
          //     conditional claim (a lost race skips WITHOUT reporting — never
          //     steals; the multi-orphan wrong-account residual stays the
          //     deferred per-attempt-nonce fix). This corrects round 2, which
          //     trusted the bound marker outright and both suppressed the real
          //     attach AND emitted a false bound_elsewhere.
          //   rule 2 (genuine reconnect): NO claimable orphan → the account is
          //     truly in use elsewhere → report bound_elsewhere, never move it.
          const staleOrphan = await findNewestOrphan();
          if (staleOrphan) {
            if (await claimOrphan(staleOrphan.id)) {
              attached.push({ id: staleOrphan.id, platform });
            }
          } else {
            // Name the OTHER campaign, scoped to this creator so no foreign
            // tenant's campaign name can ever leak.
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
        }
        // decision.action === "noop" (already on this replica — excluded by the
        // occupied check above) → nothing to do.
        continue;
      }
    }

    // rule 4 — NO resolved marker (Redis miss, no marker written, or a marker
    // that named no owned active row): fall back to the NEWEST orphan of this
    // platform. KNOWN RESIDUAL (documented, not fixed this round): newest-first
    // can still bind the WRONG account when the just-connected account is a
    // RECONNECT — an upsert keeps the row's original createdAt, so a newer
    // unrelated orphan wins the slot. The complete fix is a per-attempt nonce
    // marker (intentionally NOT built in this round).
    const orphan = await findNewestOrphan();

    if (orphan) {
      // decideCampaignAttach on an orphaned (campaignId null) row returns
      // "attach" — the shared adopt path.
      const decision = decideCampaignAttach(
        { campaignId: orphan.campaignId, disconnectedAt: orphan.disconnectedAt },
        campaignId,
      );
      if (decision.action === "attach") {
        if (await claimOrphan(orphan.id)) {
          attached.push({ id: orphan.id, platform });
        }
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
