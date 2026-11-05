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
 * TWO PASSES, in priority order (owner report 2026-08: step 5 listed every
 * account the creator owns, sent PLATFORMS only, and let the server guess which
 * one to bind — "it loaded accounts from other campaigns for some reason"):
 *   1. `accountIds` — the accounts the joiner EXPLICITLY ticked. Their choice
 *      is final for that platform's slot.
 *   2. `platforms`  — the original marker / newest-orphan heuristic, for any
 *      platform pass 1 did not settle (e.g. a same-tab OAuth return whose new
 *      account id the client never observed).
 *
 * INVARIANTS (owner contract):
 *   - SERVER-VERIFIED OWNERSHIP: only ever touches (a) a campaign owned by the
 *     session creator and (b) ConnectedAccount rows whose `userId` is that same
 *     creator. A client-supplied account id is a REQUEST, never a grant: every
 *     id is re-fetched under a `userId: creatorId` fence, so a tampered id can
 *     at worst name one of the CALLER'S OWN accounts. Platforms (the fallback
 *     hint) are re-derived server-side from (creatorId, platform). Another
 *     user's account can never be attached by either path.
 *   - NEVER MUTATES THE MASTER: refuses outright if the target campaign is a
 *     master row (a replica never is; this is a defensive backstop). It writes
 *     ONLY ConnectedAccount.campaignId — never any Campaign row.
 *   - NEVER STEALS AN IN-USE ACCOUNT: an account actively bound to a DIFFERENT
 *     campaign is reported via `boundElsewhere` (surfaced on the campaign page
 *     after finish) and left exactly where it is — the join still succeeds.
 *   - ONE ACCOUNT PER PLATFORM PER CAMPAIGN, PER RAIL: if the replica already
 *     has an active API-RAIL account on a platform, that platform is a no-op.
 *     A boosted deal's partner handle sits on the OTHER rail and never blocks
 *     the creator's own account for the same platform (owner 2026-08-29 — see
 *     API_RAIL below).
 */
import type { Platform, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  decideCampaignAttach,
  type BoundElsewhereOutcome,
} from "@/lib/providers/pfm-reconcile";
import { getPfmLinkedAccount } from "@/lib/oauth-pfm-pending-attach";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { kickFirstSyncOnAttach } from "@/lib/sync/first-sync-on-attach";

/**
 * THE WIZARD ONLY EVER TOUCHES THE API RAIL (2026-08-29).
 *
 * Every account this helper can legitimately adopt was connected through OAuth
 * moments earlier, so it carries a real token. The token-less `provider:
 * "PARTNER"` handles an admin binds to a boosted deal are the OTHER set, and
 * they are neither the wizard's to move nor the wizard's to be blocked BY:
 *
 *   - as a CANDIDATE — a partner handle must never be adopted by a creator's
 *     join. Filtering every candidate lookup to the API rail makes that
 *     structural rather than a check someone can forget.
 *   - as an OCCUPANT — the one-account-per-platform slot is now per RAIL (see
 *     `sameRailWhere`), so a partner Instagram no longer makes the creator's
 *     own Instagram "already taken" on the same deal. That refusal is exactly
 *     the blocker the owner hit: *"there would be 2 sets of accounts for a ugc
 *     deal"*.
 */
const API_RAIL = sameRailWhere(true);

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

/**
 * Hard cap on how many EXPLICIT account ids one finish may carry. There are
 * four connectable platforms and at most one account per platform per campaign,
 * so anything past a small multiple of that is noise or an attempt to widen the
 * `id: { in: [...] }` lookup. Bounded input, bounded query.
 */
const MAX_WIZARD_ACCOUNT_IDS = 12;

/**
 * Narrow an unknown/loose account-id hint to a bounded list of non-empty
 * strings (dedup, order preserved). Never trusted as ownership — the caller
 * re-fetches every id under a `userId` fence.
 */
export function normalizeWizardAccountIds(
  raw: readonly string[] | null | undefined,
): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed === "" || trimmed.length > 64) continue;
    if (out.includes(trimmed)) continue;
    out.push(trimmed);
    if (out.length >= MAX_WIZARD_ACCOUNT_IDS) break;
  }
  return out;
}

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
  /**
   * Accounts the joiner EXPLICITLY ticked on wizard step 5 — "post this
   * campaign from these accounts of mine".
   *
   * WHY THIS EXISTS (owner report 2026-08: "when I got to the connect account
   * section, it loaded accounts from other campaigns for some reason"). Step 5
   * lists every account the creator owns, and before this it sent PLATFORMS
   * only — so the server picked the newest orphan / marker account for that
   * platform and the creator had no say in WHICH of their four Instagram
   * accounts the campaign would post from. The card said "Connected" and the
   * commit attached something else, or nothing.
   *
   * An id here is a REQUEST, never a grant: the row is re-fetched under a
   * `userId: creatorId` fence, so a tampered id can at worst name one of the
   * CALLER'S OWN accounts, and it still runs the same decideCampaignAttach
   * safety line — an account live on another campaign is REPORTED, never
   * stolen. Ids are honoured FIRST; `platforms` remains the fallback for a
   * platform no id covered (e.g. a same-tab OAuth return whose new account id
   * the client never observed).
   */
  readonly accountIds?: readonly string[];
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
  const accountIds = normalizeWizardAccountIds(
    input.accountIds as string[] | undefined,
  );
  const attached: Array<{ id: string; platform: Platform }> = [];
  const boundElsewhere: BoundElsewhereOutcome[] = [];

  if (platforms.length === 0 && accountIds.length === 0) {
    return { attached, boundElsewhere };
  }

  // Server-verified ownership: the target campaign must belong to this creator
  // AND must not be a master (never attach into / mutate a master). A replica
  // is never a master, so isMaster true here means a caller aimed the helper at
  // the wrong row — refuse rather than risk mutating shared config.
  const campaign = await db.campaign.findFirst({
    where: { id: campaignId, userId: creatorId },
    select: { id: true, isMaster: true },
  });
  if (!campaign || campaign.isMaster) return { attached, boundElsewhere };

  // ATOMIC CLAIM helper (mirrors pfm-reconcile's occupied-slot updateMany):
  // a findFirst→update gap is racy — a concurrent finish/assignment could bind
  // the row in between, and an UNCONDITIONAL update({ where:{id} }) would
  // silently STEAL it off that campaign, violating the never-steal invariant.
  // Assert the EXACT pre-state in the WHERE (this row, this creator, still
  // orphaned, still active). count===0 means we lost the race → skip, and do
  // NOT report it attached (no false success on a row some other writer owns).
  // Shared by BOTH passes below so explicit-id and platform-fallback attaches
  // can never diverge on the safety rule.
  const claimOrphan = async (id: string): Promise<boolean> => {
    const claim = await db.connectedAccount.updateMany({
      where: {
        id,
        userId: creatorId,
        campaignId: null,
        disconnectedAt: null,
        ...API_RAIL,
      },
      data: { campaignId },
    });
    return claim.count === 1;
  };

  /**
   * Record a claimed account and schedule its first read right after its
   * claim (owner 2026-11-05; lib/sync/first-sync-on-attach.ts), so a throw
   * later in this pass can never skip it. The kick never throws.
   */
  const markAttached = (id: string, platform: Platform): void => {
    attached.push({ id, platform });
    kickFirstSyncOnAttach(id, "join-wizard");
  };

  /** Name the OTHER campaign, scoped to this creator so no foreign tenant's
   *  campaign name can ever leak. */
  const reportBoundElsewhere = async (
    platform: Platform,
    otherCampaignId: string,
  ): Promise<void> => {
    const boundCamp = await db.campaign.findFirst({
      where: { id: otherCampaignId, userId: creatorId },
      select: { name: true },
    });
    boundElsewhere.push({
      platform,
      campaignId: otherCampaignId,
      campaignName: boundCamp?.name ?? null,
      reason: "bound_elsewhere",
    });
  };

  // ── PASS 1: the accounts the joiner EXPLICITLY ticked on step 5 ──────────
  // The creator SAID which of their accounts this campaign posts from, so that
  // choice outranks the platform heuristic. Every id is re-fetched under a
  // `userId: creatorId` fence (a tampered id can at worst name one of the
  // caller's OWN accounts) and still runs decideCampaignAttach, so an account
  // live on another campaign is REPORTED, never stolen. A platform settled here
  // is skipped by pass 2, so the two passes can't fight over one slot.
  const settled = new Set<Platform>();
  if (accountIds.length > 0) {
    const requested = await db.connectedAccount.findMany({
      where: {
        id: { in: accountIds },
        userId: creatorId,
        disconnectedAt: null,
        ...API_RAIL,
      },
      select: { id: true, platform: true, campaignId: true, disconnectedAt: true },
    });
    // Honour the CLIENT'S order so "first ticked wins" the one-per-platform
    // slot, instead of whatever order the DB happened to return.
    const byId = new Map(requested.map((row) => [row.id, row]));
    for (const id of accountIds) {
      const row = byId.get(id);
      if (!row) continue; // unknown / foreign / disconnected → silently ignored
      // ONE ACCOUNT PER PLATFORM PER CAMPAIGN: a second tick on a platform this
      // pass already settled is dropped (the UI enforces the same rule).
      if (settled.has(row.platform)) continue;
      const occupied = await db.connectedAccount.findFirst({
        where: {
          campaignId,
          platform: row.platform,
          disconnectedAt: null,
          ...API_RAIL,
        },
        select: { id: true },
      });
      if (occupied) {
        settled.add(row.platform);
        continue;
      }
      const decision = decideCampaignAttach(
        { campaignId: row.campaignId, disconnectedAt: row.disconnectedAt },
        campaignId,
      );
      if (decision.action === "attach") {
        if (await claimOrphan(row.id)) {
          markAttached(row.id, row.platform);
          settled.add(row.platform);
        }
        // A LOST race leaves the platform unsettled on purpose — pass 2 may
        // still find a legitimate orphan for it.
      } else if (decision.action === "bound_elsewhere") {
        await reportBoundElsewhere(row.platform, decision.currentCampaignId);
        settled.add(row.platform);
      } else {
        // "noop" — already on THIS replica; nothing to do, slot is taken.
        settled.add(row.platform);
      }
    }
  }

  // ── PASS 2: the platform fallback (unchanged) ───────────────────────────
  for (const platform of platforms) {
    // A platform pass 1 already resolved must not be re-derived here — the
    // creator's explicit choice is final for that slot.
    if (settled.has(platform)) continue;
    // One-per-platform-per-campaign: if the replica already has an active
    // account on this platform, there is nothing to adopt.
    const occupied = await db.connectedAccount.findFirst({
      where: { campaignId, platform, disconnectedAt: null, ...API_RAIL },
      select: { id: true },
    });
    if (occupied) continue;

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
          ...API_RAIL,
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
          ...API_RAIL,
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
            markAttached(markerAccount.id, platform);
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
              markAttached(staleOrphan.id, platform);
            }
          } else {
            await reportBoundElsewhere(platform, decision.currentCampaignId);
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
          markAttached(orphan.id, platform);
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
        ...API_RAIL,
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
      await reportBoundElsewhere(platform, decision.currentCampaignId);
    }
    // decision.action === "noop" (already on this campaign — impossible past
    // the occupied check) or "attach" (unreachable for a bound row) → nothing.
  }

  return { attached, boundElsewhere };
}
