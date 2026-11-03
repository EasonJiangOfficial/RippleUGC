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
 *  - assign or unassign ANY live account of the student to and from the
 *    student's coach-editable deals (lib/org/member-deal-edit.ts);
 *  - remove a tracking-only account (soft disconnect, history kept).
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
  upsertPublicHandleAccount,
  type UpsertPublicHandleResult,
} from "@/lib/connected-account/public-handle";
import { isTrackingOnlyAccount, PARTNER_PROVIDER } from "@/lib/connected-account/rails";
import {
  refuseAdminControlledCampaignWrite,
  type CampaignBindRefusal,
} from "@/lib/connected-account/campaign-bind-guard";
import { probeBoostedReadability } from "@/lib/connected-account/boosted-readability";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";
import { platformLabel } from "@/lib/community/platform-labels";
import { campaignPlatformTakenMessage } from "@/lib/accounts/campaign-slot-conflict";
import { triggerMatchIfCampaignCrossPlatform } from "@/lib/matching/trigger";
import { coachEditableDealWhere, type DealGate } from "@/lib/org/member-deal-edit";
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

async function isCoachEditableDeal(gate: DealGate, creatorId: string, campaignId: string): Promise<boolean> {
  const deal = await prisma.campaign.findFirst({
    where: { ...coachEditableDealWhere(gate, creatorId), id: campaignId },
    select: { id: true },
  });
  return deal !== null;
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
  | { kind: "already-connected"; message: string }
  | { kind: "held-by-other-user"; message: string }
  | { kind: "conflict"; message: string };

const isUniqueViolation = (err: unknown) =>
  typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";

/**
 * Add one tracking-only account by username. The write runs SERIALIZABLE under
 * the handle's advisory lock (public-handle.ts). Two adds of one handle at once:
 * the loser's snapshot predates the winner's commit, so its insert conflicts;
 * it is replayed (at most twice) with a fresh snapshot, sees the winner's row
 * and answers "already connected". After commit, an advisory public-read probe (4s cap)
 * warns when nothing public was found; the row stays either way.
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

  if (campaignId && !(await isCoachEditableDeal(gate, creatorId, campaignId))) {
    return { kind: "deal-not-found" };
  }

  let written: UpsertPublicHandleResult | null = null;
  for (let attempt = 0; written === null; attempt++) {
    try {
      written = await prisma.$transaction(
        (tx) => upsertPublicHandleAccount(tx, { userId: creatorId, platform, handle, campaignId }),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (err) {
      if (!isRetryableTxConflict(err) && !isUniqueViolation(err)) throw err;
      if (attempt >= 2) {
        return { kind: "conflict", message: "Someone changed this account at the same moment. Try again." };
      }
    }
  }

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

  if (campaignId) await triggerMatchIfCampaignCrossPlatform(creatorId, campaignId);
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
 * Put one live account of the student on one of their coach-editable deals,
 * or take it off (`campaignId: null`). The account's CURRENT deal must be
 * coach-editable too: a coach never moves an account off a brand deal. A
 * Facebook Page keeps the one-Page-per-deal rule the student's own attach has.
 * The write is compare-and-set on the account's current deal.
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
  const { campaignId } = parsed.data;

  const account = await prisma.connectedAccount.findFirst({
    where: { ...studentAccountWhere(creatorId), id: accountId },
    select: STUDENT_ACCOUNT_SELECT,
  });
  if (!account) return { kind: "account-not-found" };
  if (account.campaignId === campaignId) return { kind: "ok", account: toStudentAccount(account) };

  if (account.campaignId && !(await isCoachEditableDeal(gate, creatorId, account.campaignId))) {
    return { kind: "locked", message: ACCOUNT_ON_LOCKED_DEAL };
  }
  if (campaignId && !(await isCoachEditableDeal(gate, creatorId, campaignId))) {
    return { kind: "deal-not-found" };
  }

  const refusal = await refuseAdminControlledCampaignWrite([account.campaignId, campaignId], account.id);
  if (refusal) return { kind: "bind-refused", refusal };

  if (campaignId && account.platform === "FACEBOOK") {
    const holder = await prisma.connectedAccount.findFirst({
      where: { campaignId, platform: "FACEBOOK", disconnectedAt: null, id: { not: account.id } },
      select: { username: true },
    });
    if (holder) return { kind: "conflict", message: campaignPlatformTakenMessage("FACEBOOK", holder.username) };
  }

  const { count } = await prisma.connectedAccount.updateMany({
    where: { ...studentAccountWhere(creatorId), id: account.id, campaignId: account.campaignId },
    data: { campaignId },
  });
  if (count === 0) return { kind: "conflict", message: ACCOUNT_CHANGED };

  if (campaignId) await triggerMatchIfCampaignCrossPlatform(creatorId, campaignId);
  log("assign", gate, creatorId, `account=${account.id} from=${account.campaignId ?? "none"} to=${campaignId ?? "none"}`);
  return { kind: "ok", account: toStudentAccount({ ...account, campaignId }) };
}

// ─── remove ─────────────────────────────────────────────────────────────────

export type RemoveStudentAccountResult =
  | { kind: "ok" }
  | { kind: "account-not-found" }
  | { kind: "login-account"; message: string }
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

  const result = await prisma.$transaction((tx) =>
    disconnectPublicHandleAccount(tx, { userId: creatorId, accountId }),
  );
  if (result.kind === "not-found") return { kind: "account-not-found" };
  if (result.kind === "invalid") return { kind: "refused", message: result.error };
  log("remove", gate, creatorId, `account=${accountId}`);
  return { kind: "ok" };
}
