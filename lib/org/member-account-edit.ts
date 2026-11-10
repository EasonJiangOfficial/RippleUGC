/**
 * A community coach manages a student's accounts
 * (/api/org/members/[creatorId]/accounts/**, ?orgKind=community).
 *
 * Owner, 2026-11-03: "connecting accounts via username instead of connecting
 * via oatuh". A username is TRACKING ONLY: Ripple reads the account's public
 * posts and views, and can never post to it. Posting needs the student's own
 * login, and Ripple never stores social passwords.
 *
 * WHAT A COACH MAY DO:
 *  - add an Instagram, TikTok or YouTube account by username
 *    (lib/connected-account/public-handle.ts writes the row);
 *  - link or unlink ANY live account of the student to and from ANY of the
 *    student's active UGC deals ({@link coachLinkableDealWhere}: personal,
 *    joined and brand-sponsored alike, never a community's own program row),
 *    and move one OFF this community's program row onto a deal (joining binds
 *    the student's accounts there; owner, 2026-11-10: "i should be able to
 *    move it"),
 *    and put picked accounts on a deal made or joined for the student
 *    (lib/org/member-deal-join.ts). A tracking-only account never goes on a
 *    brand-sponsored deal (refusesTrackingOnlyOnBrandDeal);
 *  - remove a tracking-only account (soft disconnect, history kept).
 * Owner, 2026-11-04: "I should be able to connect social media accounts to
 * campaigns ... from my side".
 * A coach can NEVER disconnect a logged-in account: only the student can.
 *
 * Legacy PARTNER (retired boosted) rows are not shown and not touched here.
 * Every write of `ConnectedAccount.campaignId` asks the shared bind guard
 * (refuseAdminControlledCampaignWrite) about BOTH ends of the move.
 *
 * SILENT (owner, 2026-10-29): no bell, email or Discord. One console.info line
 * per write. NEVER selects a token column.
 */
import { Prisma, type Platform } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { normalizeHandle } from "@/lib/connected-account/handle-format";
import {
  disconnectPublicHandleAccount,
  refusesTrackingOnlyOnBrandDeal,
  TRACKING_ONLY_BRAND_DEAL_MESSAGE,
  upsertPublicHandleAccount,
  type UpsertPublicHandleResult,
} from "@/lib/connected-account/public-handle";
import type { AccountBindError } from "@/lib/org/coach-joinable-types";
import { isTrackingOnlyAccount, PARTNER_PROVIDER, sameRailWhere } from "@/lib/connected-account/rails";
import {
  refuseAdminControlledCampaignWrite,
  type CampaignBindRefusal,
} from "@/lib/connected-account/campaign-bind-guard";
import { probeBoostedReadability } from "@/lib/connected-account/boosted-readability";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";
import { platformLabel } from "@/lib/community/platform-labels";
import {
  campaignPlatformHolderWhere,
  campaignPlatformTakenMessage,
} from "@/lib/accounts/campaign-slot-conflict";
import { syncInspirationAfterAccountMove } from "@/lib/accounts/account-move-inspiration";
import { findCreatorPayOverride } from "@/lib/sync/campaign-pay-snapshot";
import { resolveEffectivePayFields } from "@/lib/pay-overrides";
import { triggerMatchIfCampaignCrossPlatform } from "@/lib/matching/trigger";
import { kickFirstSyncOnAttach } from "@/lib/sync/first-sync-on-attach";
import {
  COACH_DEAL_SELECT,
  coachEditableDealWhere,
  rosterUserWhere,
  toDealTerms,
  type CoachDealTerms,
  type DealGate,
} from "@/lib/org/member-deal-edit";
import {
  ACCOUNT_CHANGED,
  ACCOUNT_ON_LOCKED_DEAL,
  accountAlreadyConnected,
  accountHeldByOtherUser,
  accountNotFoundWarning,
  LOGIN_ACCOUNT_DISCONNECT_REFUSED,
} from "@/lib/org/coach-deal-copy";

type ActorGate = DealGate & { userId: string };

/** The detail payload's `studentAccounts` row and every account write's `account`. */
export interface StudentAccount {
  id: string;
  platform: Platform;
  username: string;
  kind: "LOGIN" | "TRACKING";
  campaignId: string | null;
}

/** Named columns. ⛔ Never a token field (CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS). */
export const STUDENT_ACCOUNT_SELECT = {
  id: true,
  platform: true,
  username: true,
  provider: true,
  campaignId: true,
} as const;

type AccountRow = { id: string; platform: Platform; username: string; provider: string; campaignId: string | null };

/** The student's live accounts this module shows and touches. */
export function studentAccountWhere(creatorId: string): Prisma.ConnectedAccountWhereInput {
  return { userId: creatorId, disconnectedAt: null, provider: { not: PARTNER_PROVIDER } };
}

export function toStudentAccount(row: AccountRow): StudentAccount {
  return {
    id: row.id,
    platform: row.platform,
    username: row.username,
    kind: isTrackingOnlyAccount(row) ? "TRACKING" : "LOGIN",
    campaignId: row.campaignId,
  };
}

/** Rows already read through the community lens (every live account), minus legacy PARTNER rows. */
export function toStudentAccounts(
  rows: readonly (Omit<AccountRow, "provider"> & { provider?: string | null })[],
): StudentAccount[] {
  return rows
    .filter((r) => r.provider !== PARTNER_PROVIDER)
    .map((r) => toStudentAccount({ ...r, provider: r.provider ?? "" }));
}

function log(what: string, gate: ActorGate, creatorId: string, extra: string) {
  console.info(
    `[member-account-edit] ${what} org=${gate.orgId} actor=${gate.userId} creator=${creatorId} ${extra}`,
  );
}

/**
 * The deals a coach may link a student's account to, or move one off: every
 * ACTIVE deal of the student that is not a master. Personal deals, joined
 * replicas and brand-sponsored deals alike. NEVER a community's own program
 * row (a deal whose brand org is a COMMUNITY): that row is the community's,
 * not one of the student's UGC deals. Only a COMMUNITY gate matches anything.
 *
 * A superset of coachEditableDealWhere (lib/org/member-deal-edit.ts): linking
 * an account is not editing the deal's terms, and the brand still sets those.
 * Every bind still runs the student's own guards (moveStudentAccount).
 */
export function coachLinkableDealWhere(gate: DealGate, creatorId: string): Prisma.CampaignWhereInput {
  // Keyed on userId, never id: callers spread this and then set `id`.
  if (gate.orgKind !== "COMMUNITY") return { userId: { in: [] } };
  return {
    userId: creatorId,
    isMaster: false,
    archivedAt: null,
    NOT: [{ brand: { is: { orgType: "COMMUNITY" } } }],
  };
}

/**
 * The deals an account may be moved OFF (or removed from): the same deals in
 * any state, archived included, a brand's too. Archiving does not unbind
 * accounts, so without the archived half an account left on an archived deal
 * could never be moved again.
 *
 * Plus THIS community's own program row (brandId = the coach's community):
 * joining binds the student's accounts there, so without it a coach could
 * never put them on a deal. Owner, 2026-11-10: "for students attaching
 * accounts on their side ... i should be able to move it". Never ANOTHER
 * community's program row, and never ONTO a program row
 * ({@link coachLinkableDealWhere} still refuses it as a target).
 */
function coachMovableOffWhere(gate: DealGate, creatorId: string): Prisma.CampaignWhereInput {
  if (gate.orgKind !== "COMMUNITY") return { userId: { in: [] } };
  return {
    userId: creatorId,
    isMaster: false,
    OR: [{ NOT: [{ brand: { is: { orgType: "COMMUNITY" } } }] }, { brandId: gate.orgId }],
  };
}

/** One of the student's active UGC deals, as the coach's deal panel shows it. */
export type CoachActiveDeal = CoachDealTerms & {
  /** The coach edits its terms (coachEditableDealWhere): a personal deal or a standalone replica. */
  editable: boolean;
  /** A brand's deal: read-only terms, and no tracking-only account goes on it. */
  brandSponsored: boolean;
  /** The student's live accounts on it (of `accounts`). */
  accountCount: number;
};

/**
 * Every deal a coach may link accounts to ({@link coachLinkableDealWhere}), by
 * name, each with the number of `accounts` (the student's live accounts) on it.
 *
 * A brand's deal carries the pay THIS creator is paid on: their
 * CreatorPaymentOverride, if the brand set one, resolved per field over the
 * replica's rates (findCreatorPayOverride + resolveEffectivePayFields, the
 * pair the sync snapshot uses). Only the resolved pay values leave here, never
 * the override row.
 */
export async function coachActiveDeals(
  gate: DealGate,
  creatorId: string,
  accounts: readonly { campaignId: string | null }[],
): Promise<CoachActiveDeal[]> {
  if (gate.orgKind !== "COMMUNITY") return [];
  const rows = await prisma.campaign.findMany({
    where: coachLinkableDealWhere(gate, creatorId),
    // Named columns: the editable terms, the version, and what scopes a brand
    // override. Never `*`, never a brand-private column (notes, budget cap).
    select: { ...COACH_DEAL_SELECT, brandId: true, masterCampaignId: true },
    orderBy: { name: "asc" },
  });
  return Promise.all(
    rows.map(async ({ brandId, masterCampaignId, ...row }) => {
      // A community's row is excluded by the where, so any brandId left is a
      // brand's (refusesTrackingOnlyOnBrandDeal reads it the same way, fail closed).
      const sponsored = brandId !== null;
      const override = sponsored
        ? await findCreatorPayOverride(prisma, creatorId, { id: row.id, name: row.name, brandId, masterCampaignId })
        : null;
      const pay = override ? resolveEffectivePayFields(row, override) : null;
      return {
        ...toDealTerms(pay ? { ...row, ...pay } : row),
        editable: !sponsored,
        brandSponsored: sponsored,
        accountCount: accounts.filter((a) => a.campaignId === row.id).length,
      };
    }),
  );
}

type LinkableDeal = { id: string; brandId: string | null; masterCampaignId: string | null };

async function findCoachLinkableDeal(gate: DealGate, creatorId: string, campaignId: string): Promise<LinkableDeal | null> {
  return prisma.campaign.findFirst({
    where: { ...coachLinkableDealWhere(gate, creatorId), id: campaignId },
    select: { id: true, brandId: true, masterCampaignId: true },
  });
}

/**
 * The student's ARCHIVED brand-sponsored deals (replicas of a brand's deal)
 * that still hold one of their live accounts, by name: such an account may be
 * moved off ({@link coachMovableOffWhere}) and is on no UGC deal. Listed so
 * the coach's panel can say so, never for restore (restore is personal deals
 * only: lib/org/member-deal-edit.ts coachArchivedDeals). An archived brand
 * deal with no account of theirs is nobody's business here. Never a
 * community's program row, never a master.
 */
export async function coachArchivedBrandDeals(gate: DealGate, creatorId: string): Promise<{ id: string; name: string }[]> {
  if (gate.orgKind !== "COMMUNITY") return [];
  return prisma.campaign.findMany({
    where: {
      ...coachMovableOffWhere(gate, creatorId),
      archivedAt: { not: null },
      brandId: { not: null },
      // The program row is movable-off, but it is not an archived brand deal.
      NOT: [{ brand: { is: { orgType: "COMMUNITY" } } }],
      connectedAccounts: { some: studentAccountWhere(creatorId) },
    },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

/** The deal an account may be moved OFF (or removed from) by a coach ({@link coachMovableOffWhere}). */
async function isCoachOwnedOrigin(gate: DealGate, creatorId: string, campaignId: string): Promise<boolean> {
  const deal = await prisma.campaign.findFirst({
    where: { ...coachMovableOffWhere(gate, creatorId), id: campaignId },
    select: { id: true },
  });
  return deal !== null;
}

/** The student is still on this org's roster, read inside the write's transaction. */
async function stillOnRoster(db: Prisma.TransactionClient | typeof prisma, gate: DealGate, creatorId: string) {
  return (await db.user.findFirst({ where: { id: creatorId, ...rosterUserWhere(gate) }, select: { id: true } })) !== null;
}

/**
 * Inspiration links follow the account (the student's own attach runs the
 * same helper). Best-effort: a failure is logged, never the coach's error.
 */
async function syncInspirationAfterMove(
  creatorId: string,
  target: LinkableDeal | null,
  previousCampaignId: string | null,
): Promise<void> {
  try {
    const warnings = await syncInspirationAfterAccountMove({ creatorId, target, previousCampaignId });
    for (const w of warnings) console.warn(`[member-account-edit] creator=${creatorId} ${w}`);
  } catch (err) {
    console.error(`[member-account-edit] inspiration sync failed creator=${creatorId}:`, err);
  }
}

// ─── add by username ────────────────────────────────────────────────────────

const addSchema = z
  .object({
    platform: z.string(),
    handle: z.string(),
    campaignId: z.string().min(1).nullable().optional(),
  })
  .strict();

export type AddStudentAccountResult =
  | { kind: "ok"; account: StudentAccount; revived: boolean; warning?: string }
  | { kind: "invalid"; error: string }
  | { kind: "deal-not-found" }
  | { kind: "not-on-roster" }
  | { kind: "already-connected"; message: string }
  | { kind: "held-by-other-user"; message: string }
  | { kind: "conflict"; message: string };

/** A coach bind that lost two deadlock / serialization aborts in a row. */
export const ACCOUNT_BUSY = "Someone changed this account at the same moment. Try again.";

const isUniqueViolation = (err: unknown) =>
  typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";

/**
 * Add one tracking-only account by username. The write runs READ COMMITTED
 * under the handle's advisory lock (public-handle.ts), the lock a login
 * connect's retire takes too. Two adds of one handle at once (by any coach, for
 * any student) serialize on it: the second sees the first's committed row and
 * answers "already connected" or "held by another user". A unique-key or
 * serialization error is still replayed (at most twice). After commit, an
 * advisory public-read probe (4s cap) warns when nothing public was found; the
 * row stays either way.
 */
export async function addStudentAccountByHandle(args: {
  gate: ActorGate;
  creatorId: string;
  body: unknown;
}): Promise<AddStudentAccountResult> {
  const { gate, creatorId } = args;
  const parsed = addSchema.safeParse(args.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      kind: "invalid",
      error:
        issue?.code === "unrecognized_keys"
          ? `Unknown field: ${issue.keys.join(", ")}`
          : `${issue?.path.join(".") || "body"}: ${issue?.message ?? "Invalid body"}`,
    };
  }
  const normalized = normalizeHandle(parsed.data.platform, parsed.data.handle);
  if (!normalized.ok) return { kind: "invalid", error: normalized.error };
  const { handle } = normalized;
  const platform = parsed.data.platform as Platform;
  const campaignId = parsed.data.campaignId ?? null;

  // Any deal it may be linked to. A brand-sponsored one is then refused by
  // upsertPublicHandleAccount's own refusesTrackingOnlyOnBrandDeal, as "invalid".
  const deal = campaignId ? await findCoachLinkableDeal(gate, creatorId, campaignId) : null;
  if (campaignId && !deal) return { kind: "deal-not-found" };

  let written: UpsertPublicHandleResult | "not-on-roster" | null = null;
  for (let attempt = 0; written === null; attempt++) {
    try {
      // The roster is re-read inside the write's transaction (every attempt):
      // a student who left mid-request is not written to.
      // ponytail: a read, not a lock; the handle's advisory lock is this tx's
      // one advisory lock. Take a membership row lock if a leave racing an add
      // ever matters.
      written = await prisma.$transaction(async (tx) =>
        (await stillOnRoster(tx, gate, creatorId))
          ? upsertPublicHandleAccount(tx, { userId: creatorId, platform, handle, campaignId })
          : ("not-on-roster" as const),
      );
    } catch (err) {
      if (!isRetryableTxConflict(err) && !isUniqueViolation(err)) throw err;
      if (attempt >= 2) {
        return { kind: "conflict", message: ACCOUNT_BUSY };
      }
    }
  }

  if (written === "not-on-roster") return { kind: "not-on-roster" };
  switch (written.kind) {
    case "invalid":
      return written;
    case "already-connected":
      return { kind: "already-connected", message: accountAlreadyConnected(handle) };
    case "held-by-other-user":
      return { kind: "held-by-other-user", message: accountHeldByOtherUser(handle) };
    case "ok":
      break;
  }

  // The first scrape now, not on the next 30-minute tick (owner 2026-11-05).
  // Scheduled straight after the commit, before any other post-commit await,
  // so a throw in those can never skip it. It never throws itself.
  kickFirstSyncOnAttach(written.account.id, "coach-add");

  if (campaignId) await triggerMatchIfCampaignCrossPlatform(creatorId, campaignId);
  if (deal) await syncInspirationAfterMove(creatorId, deal, null);
  log("add", gate, creatorId, `account=${written.account.id} platform=${platform} revived=${written.revived}`);

  const probe = await probeBoostedReadability(platform, handle);
  const account: StudentAccount = { ...written.account, kind: "TRACKING" };
  return probe.status === "readable"
    ? { kind: "ok", account, revived: written.revived }
    : {
        kind: "ok",
        account,
        revived: written.revived,
        warning: accountNotFoundWarning(handle, platformLabel(platform)),
      };
}

// ─── assign / unassign ──────────────────────────────────────────────────────

const assignSchema = z.object({ campaignId: z.string().min(1).nullable() }).strict();

export type AssignStudentAccountResult =
  | { kind: "ok"; account: StudentAccount }
  | { kind: "invalid"; error: string }
  | { kind: "account-not-found" }
  | { kind: "deal-not-found" }
  | { kind: "locked"; message: string }
  | { kind: "bind-refused"; refusal: CampaignBindRefusal }
  | { kind: "conflict"; message: string };

/**
 * Put one live account of the student on any of their active deals
 * ({@link coachLinkableDealWhere}), or take it off (`campaignId: null`).
 * Rules: {@link moveStudentAccount}.
 */
export async function assignStudentAccount(args: {
  gate: ActorGate;
  creatorId: string;
  accountId: string;
  body: unknown;
}): Promise<AssignStudentAccountResult> {
  const { gate, creatorId, accountId } = args;
  const parsed = assignSchema.safeParse(args.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      kind: "invalid",
      error:
        issue?.code === "unrecognized_keys"
          ? `Unknown field: ${issue.keys.join(", ")}`
          : `campaignId: ${issue?.message ?? "Invalid body"}`,
    };
  }
  return moveStudentAccount({
    gate,
    creatorId,
    accountId,
    campaignId: parsed.data.campaignId,
    targetWhere: coachLinkableDealWhere(gate, creatorId),
  });
}

const findStudentAccount = (creatorId: string, accountId: string) =>
  prisma.connectedAccount.findFirst({
    where: { ...studentAccountWhere(creatorId), id: accountId },
    select: STUDENT_ACCOUNT_SELECT,
  });

/** The account sits on a deal a coach can't change (another community's program row, a master). */
async function onLockedDeal(gate: DealGate, creatorId: string, account: AccountRow): Promise<boolean> {
  return account.campaignId !== null && !(await isCoachOwnedOrigin(gate, creatorId, account.campaignId));
}

/**
 * Move one live account of the student onto `campaignId` (a deal matching
 * `targetWhere`), or off its deal (`null`). The account's CURRENT deal must be
 * one a coach may move it off ({@link coachMovableOffWhere}): this
 * community's own program row is, another community's never is. A tracking-only account
 * never goes on a brand-sponsored deal (refusesTrackingOnlyOnBrandDeal). Both
 * ends ask the shared bind guard. A Facebook Page keeps the one-Page-per-deal
 * rule the student's own attach has (the shared campaignPlatformHolderWhere,
 * same rail), checked under the same Facebook row locks the student's Page
 * switch takes.
 *
 * ONE transaction: the target deal row FOR SHARE and its re-read against
 * `targetWhere`, then the account row (the lock order is written out at `bind`
 * below), so an archive racing the assign either lands first (the
 * re-read refuses) or waits for the bind to commit; the account is never left
 * on a deal archived under it. A deadlock or serialization abort is replayed
 * once, then answered as a retryable 409. The write is compare-and-set on the
 * account's current deal AND the student still being on this org's roster.
 * Then the inspiration links follow the account, as on the student's attach.
 */
async function moveStudentAccount(args: {
  gate: ActorGate;
  creatorId: string;
  accountId: string;
  campaignId: string | null;
  targetWhere: Prisma.CampaignWhereInput;
}): Promise<AssignStudentAccountResult> {
  const { gate, creatorId, accountId, campaignId } = args;

  const account = await findStudentAccount(creatorId, accountId);
  if (!account) return { kind: "account-not-found" };
  if (account.campaignId === campaignId) return { kind: "ok", account: toStudentAccount(account) };

  if (await onLockedDeal(gate, creatorId, account)) return { kind: "locked", message: ACCOUNT_ON_LOCKED_DEAL };
  let target: LinkableDeal | null = null;
  if (campaignId) {
    const found = await prisma.campaign.findFirst({
      where: { ...args.targetWhere, id: campaignId },
      select: { id: true, brandId: true, masterCampaignId: true, brand: { select: { orgType: true } } },
    });
    if (!found) return { kind: "deal-not-found" };
    if (refusesTrackingOnlyOnBrandDeal(account, found)) {
      return { kind: "locked", message: TRACKING_ONLY_BRAND_DEAL_MESSAGE };
    }
    target = { id: found.id, brandId: found.brandId, masterCampaignId: found.masterCampaignId };
  }

  const refusal = await refuseAdminControlledCampaignWrite([account.campaignId, campaignId], account.id);
  if (refusal) return { kind: "bind-refused", refusal };

  const GONE = "gone" as const;
  /**
   * LOCK ORDER: the deal (Campaign) row BEFORE any account (ConnectedAccount)
   * row. The one convention of this codebase: the Drive import
   * (lib/swello/drive-settings.ts lockDriveFolderInTx + lockDriveImportSettingsInTx:
   * Campaign FOR UPDATE, then its postToAccountIds sorted), the analytics link
   * (lib/connected-account/analytics-account-link.ts), boosted-feed refresh,
   * the Swello status / remote-edit / journal / account-mapping paths, and
   * removeCreatorFromOrg (lib/remove-creator.ts locks the creator's campaigns
   * first). So a coach bind and any of them queue instead of deadlocking:
   *   1. the target deal: FOR SHARE, then the re-read against `targetWhere`;
   *   2. the account: FOR UPDATE. A Facebook Page takes every Page row the
   *      student's Page switch locks (switchAccountSlot, ORDER BY id), which
   *      includes this row;
   *   3. the compare-and-set write.
   * Taking an account OFF its deal locks only the account. An archive
   * (lib/campaign-archive.ts) locks only the deal row (then Drive folders); the
   * deal-cap advisory lock (create, restore) and the public-handle advisory
   * lock (add by username) are never taken here.
   */
  const bind = () =>
    prisma.$transaction(async (tx): Promise<typeof GONE | string | number> => {
      const facebook = campaignId !== null && account.platform === "FACEBOOK";
      if (campaignId) {
        await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR SHARE`;
        const still = await tx.campaign.findFirst({ where: { ...args.targetWhere, id: campaignId }, select: { id: true } });
        if (!still) return GONE;
      }
      if (facebook) {
        // Two Page assigns to one deal at once serialize, and the second sees
        // the first holder.
        await tx.$queryRaw`
          SELECT id FROM "ConnectedAccount"
          WHERE platform = 'FACEBOOK' AND ("userId" = ${creatorId} OR "campaignId" = ${campaignId})
          ORDER BY id
          FOR UPDATE`;
      } else {
        await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id = ${account.id} FOR UPDATE`;
      }
      if (facebook) {
        // The account's rail, read as a filter: this module never selects a token.
        const apiRail = (await tx.connectedAccount.count({ where: { id: account.id, ...sameRailWhere(true) } })) > 0;
        const holder = await tx.connectedAccount.findFirst({
          where: campaignPlatformHolderWhere({
            campaignId: campaignId!,
            platform: "FACEBOOK",
            accountId: account.id,
            rail: sameRailWhere(apiRail),
          }),
          select: { username: true },
        });
        if (holder) return campaignPlatformTakenMessage("FACEBOOK", holder.username);
      }
      return (
        await tx.connectedAccount.updateMany({
          where: {
            ...studentAccountWhere(creatorId),
            id: account.id,
            campaignId: account.campaignId,
            user: rosterUserWhere(gate),
          },
          data: { campaignId },
        })
      ).count;
    });

  // A deadlock or serialization abort is replayed once; a second one is a
  // retryable 409, never a 500. isRetryableTxConflict covers both shapes
  // Prisma gives it: P2034 when the engine sees the conflict, and P2010 with
  // meta.code "40P01" / "40001" when it lands on one of the raw locks above
  // (measured on real Postgres: integration/coach-bind-lock-order).
  let outcome: typeof GONE | string | number;
  try {
    outcome = await bind();
  } catch (err) {
    if (!isRetryableTxConflict(err)) throw err;
    try {
      outcome = await bind();
    } catch (again) {
      if (!isRetryableTxConflict(again)) throw again;
      return { kind: "conflict", message: ACCOUNT_BUSY };
    }
  }
  if (outcome === GONE) return { kind: "deal-not-found" };
  if (typeof outcome === "string") return { kind: "conflict", message: outcome };
  if (outcome === 0) {
    // Lost the compare-and-set. A student who left the roster, or an account
    // disconnected or gone meanwhile, is not there to change: 404. A
    // concurrent bind to the SAME deal (a double submit) already did what was
    // asked: say so. Any other concurrent change: 409.
    if (!(await stillOnRoster(prisma, gate, creatorId))) return { kind: "account-not-found" };
    const now = await findStudentAccount(creatorId, accountId);
    if (!now) return { kind: "account-not-found" };
    if (now.campaignId === campaignId) return { kind: "ok", account: toStudentAccount(now) };
    return { kind: "conflict", message: ACCOUNT_CHANGED };
  }

  // Put on a deal: a never-read account is read now (owner 2026-11-05).
  // Scheduled straight after the commit, before any other post-commit await.
  if (campaignId) kickFirstSyncOnAttach(account.id, "coach-assign");
  if (campaignId) await triggerMatchIfCampaignCrossPlatform(creatorId, campaignId);
  await syncInspirationAfterMove(creatorId, target, account.campaignId);
  log("assign", gate, creatorId, `account=${account.id} from=${account.campaignId ?? "none"} to=${campaignId ?? "none"}`);
  return { kind: "ok", account: toStudentAccount({ ...account, campaignId }) };
}

// ─── accounts on a new deal ─────────────────────────────────────────────────

export type AccountRefusal = Exclude<AssignStudentAccountResult, { kind: "ok" } | { kind: "invalid" } | { kind: "deal-not-found" }>;

/**
 * The refusals a coach can know BEFORE the deal exists, for accounts headed to
 * a new deal: each is a live account of the student, none sits on a deal a
 * coach can't change, its current deal lets it go, a tracking-only account is
 * not headed to a brand-sponsored deal (`target`: the deal it will copy, a
 * joined master; a new personal deal has no brand), and at most one is a
 * Facebook Page. The first refusal, or null. Nothing is written.
 */
export async function refuseStudentAccountsForNewDeal(args: {
  gate: DealGate;
  creatorId: string;
  accountIds: readonly string[];
  target?: { brandId: string | null; brand?: { orgType?: string | null } | null };
}): Promise<AccountRefusal | null> {
  const { gate, creatorId } = args;
  let facebook: AccountRow | null = null;
  for (const id of args.accountIds) {
    const account = await findStudentAccount(creatorId, id);
    if (!account) return { kind: "account-not-found" };
    if (await onLockedDeal(gate, creatorId, account)) return { kind: "locked", message: ACCOUNT_ON_LOCKED_DEAL };
    if (args.target && refusesTrackingOnlyOnBrandDeal(account, args.target)) {
      return { kind: "locked", message: TRACKING_ONLY_BRAND_DEAL_MESSAGE };
    }
    const refusal = await refuseAdminControlledCampaignWrite([account.campaignId], account.id);
    if (refusal) return { kind: "bind-refused", refusal };
    if (account.platform === "FACEBOOK") {
      if (facebook) return { kind: "conflict", message: campaignPlatformTakenMessage("FACEBOOK", facebook.username) };
      facebook = account;
    }
  }
  return null;
}

function bindErrorSentence(result: Exclude<AssignStudentAccountResult, { kind: "ok" }>): string {
  switch (result.kind) {
    case "account-not-found":
      return "Account not found.";
    case "deal-not-found":
      return "UGC deal not found.";
    case "invalid":
      return result.error;
    case "bind-refused":
      return result.refusal.message;
    case "locked":
    case "conflict":
      return result.message;
  }
}

/**
 * Put each picked account on a deal that was just made or joined for the
 * student, one at a time, through {@link moveStudentAccount}: every rule of a
 * coach's assign, both ends of the bind guard and the Facebook row locks. An
 * account on another coach-editable deal MOVES. A refusal is reported per
 * account and never undoes the committed deal.
 *
 * `targetWhere` is which deals may be the target. The default is the
 * coach-editable set; a join passes the student's own live replica, which a
 * brand deal's replica is not part of.
 */
export async function bindStudentAccountsToDeal(args: {
  gate: ActorGate;
  creatorId: string;
  campaignId: string;
  accountIds: readonly string[];
  targetWhere?: Prisma.CampaignWhereInput;
}): Promise<{ accounts: StudentAccount[]; bindErrors: AccountBindError[] }> {
  const { gate, creatorId, campaignId } = args;
  const targetWhere = args.targetWhere ?? coachEditableDealWhere(gate, creatorId);
  const accounts: StudentAccount[] = [];
  const bindErrors: AccountBindError[] = [];
  for (const accountId of new Set(args.accountIds)) {
    let result: AssignStudentAccountResult;
    try {
      result = await moveStudentAccount({ gate, creatorId, accountId, campaignId, targetWhere });
    } catch (err) {
      console.error(`[member-account-edit] bind failed account=${accountId} deal=${campaignId}:`, err);
      bindErrors.push({ accountId, error: "This account could not be added. Try again." });
      continue;
    }
    if (result.kind === "ok") accounts.push(result.account);
    else bindErrors.push({ accountId, error: bindErrorSentence(result) });
  }
  return { accounts, bindErrors };
}

// ─── remove ─────────────────────────────────────────────────────────────────

export type RemoveStudentAccountResult =
  | { kind: "ok" }
  | { kind: "account-not-found" }
  | { kind: "login-account"; message: string }
  | { kind: "locked"; message: string }
  | { kind: "refused"; message: string };

/**
 * Remove a tracking-only account: soft disconnect (`disconnectedAt = now`,
 * `campaignId = null`), its public posts and views kept. A logged-in account
 * is the student's to disconnect, never the coach's.
 */
export async function removeStudentAccount(args: {
  gate: ActorGate;
  creatorId: string;
  accountId: string;
}): Promise<RemoveStudentAccountResult> {
  const { gate, creatorId, accountId } = args;
  const account = await prisma.connectedAccount.findFirst({
    where: { ...studentAccountWhere(creatorId), id: accountId },
    select: STUDENT_ACCOUNT_SELECT,
  });
  if (!account) return { kind: "account-not-found" };
  if (!isTrackingOnlyAccount(account)) {
    return { kind: "login-account", message: LOGIN_ACCOUNT_DISCONNECT_REFUSED };
  }
  // Removing also takes it off its deal: the same rule as moving it off.
  if (account.campaignId && !(await isCoachOwnedOrigin(gate, creatorId, account.campaignId))) {
    return { kind: "locked", message: ACCOUNT_ON_LOCKED_DEAL };
  }

  // The roster is re-read inside the write's transaction: a student who left
  // mid-request is not written to (ponytail: a read, not a lock; see the add).
  const result = await prisma.$transaction(async (tx) =>
    (await stillOnRoster(tx, gate, creatorId))
      ? disconnectPublicHandleAccount(tx, { userId: creatorId, accountId })
      : ({ kind: "not-found" } as const),
  );
  if (result.kind === "not-found") return { kind: "account-not-found" };
  if (result.kind === "invalid") return { kind: "refused", message: result.error };
  // Taking it off its deal un-scopes it there, as a move off does.
  if (account.campaignId) await syncInspirationAfterMove(creatorId, null, account.campaignId);
  log("remove", gate, creatorId, `account=${accountId}`);
  return { kind: "ok" };
}
