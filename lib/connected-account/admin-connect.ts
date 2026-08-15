/**
 * lib/connected-account/admin-connect.ts — THE DATABASE SIDE OF ADMIN-CONTROLLED
 * ACCOUNT CONNECTION.
 *
 * `admin-connect-policy.ts` owns the POLICY (which campaigns are
 * admin-controlled, and why the answer defaults to the creator). This module
 * owns the I/O: resolving a campaign's connect mode, the admin's attach, and
 * the shared ownership fence the creator's OAuth callbacks bind through.
 *
 * ═══ THREE PROPERTIES, IN THE ORDER THEY MATTER ════════════════════════════
 *
 * 1. FAILS CLOSED **TO NORMAL**. Every read here can fail in a way that has
 *    nothing to do with boosting — most obviously because the `fulfilment` /
 *    `boostedAt` migrations are written and DELIBERATELY UNAPPLIED, so on
 *    today's production database selecting `Campaign."fulfilment"` throws
 *    P2022. When the mode cannot be established, the answer is
 *    CREATOR_CONNECTED: the admin's NEW power is denied, and the creator's
 *    long-standing path is untouched. There is no branch anywhere in this file
 *    that reaches ADMIN_CONTROLLED without a row that positively says BOOSTED.
 *
 * 2. THE ADMIN IS ATTRIBUTED, AND THE ADMIN IS REAL. Every admin attach writes
 *    an `AdminAccountConnection` row naming the admin, the creator, the
 *    campaign and the account. `adminUserId` must be the REAL admin from
 *    `requireAdmin()` — never `requireSession()`, which resolves the EFFECTIVE
 *    user and would record the impersonated CREATOR as the actor while an admin
 *    is acting as them. `lib/admin/effective-user.ts` states the same rule for
 *    the admin guard; this is that rule applied to the audit trail.
 *
 * 3. AN ADMIN NEVER REACHES ACROSS USERS. The account being attached must
 *    belong to the campaign's OWNER. An admin choosing which of the creator's
 *    accounts runs a boosted campaign is the feature; an admin stapling user
 *    A's Instagram token onto user B's campaign is a cross-tenant data leak
 *    that the publish path (which fences on `ConnectedAccount.userId`) would
 *    then quietly disagree with. Enforced in the WHERE, not after the fetch.
 *
 * ═══ WHY THE ATTRIBUTION IS ITS OWN TABLE ══════════════════════════════════
 * `AdminAccountConnection` is a NEW table with NO relation fields on
 * `ConnectedAccount`, `Campaign` or `User`. That is a containment decision, not
 * a modelling preference. Migrations in this repo are written and applied by
 * the owner later, so there is always a window in which the code is deployed
 * and the column is not. Two columns on `ConnectedAccount` would put that
 * window inside EVERY existing connected-account query — Prisma's default
 * select enumerates all scalar columns, so `connectedAccount.findMany()` would
 * throw P2022 across the whole product the moment this merged. A separate table
 * confines the failure to the new code path, which fails closed by design.
 * (Bare ids rather than foreign keys for the same reason
 * `SocialAccountFingerprint.firstUserId` is one: an audit record must survive
 * the deletion of the thing it audits.)
 */
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  CAMPAIGN_CONNECT_MODE,
  CAMPAIGN_CONNECT_MODE_SELECT,
  NOT_ADMIN_CONTROLLED_MESSAGE,
  campaignConnectMode,
  type CampaignConnectMode,
} from "@/lib/connected-account/admin-connect-policy";

/**
 * Is this failure "the boosted migrations are not deployed" rather than a real
 * error?
 *
 * A LOCAL COPY of the narrow detector in `lib/plan/boosted-campaign-billing.ts`
 * — deliberately not an import. That module is the money path: it pulls the
 * credit ledger, the notification service and the email stack into its import
 * closure, and this one is reached from three OAuth callbacks and an account
 * attach. Importing it to reuse eight lines of error matching would drag the
 * whole billing graph into the connect path. The predicate is duplicated;
 * `admin-connect.test.ts` asserts the two agree on the same inputs.
 */
function isBoostedColumnMissing(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2022" || err.code === "P2021") return true;
  }
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "P2022" || code === "P2021") return true;
  const message = err instanceof Error ? err.message : String(err ?? "");
  return (
    /column .*(fulfilment|boostedAt)/i.test(message) ||
    /type "CampaignFulfilment" does not exist/i.test(message)
  );
}

/** What {@link resolveCampaignConnectMode} establishes about one campaign. */
export interface CampaignConnectModeResult {
  readonly mode: CampaignConnectMode;
  /**
   * TRUE only when a real campaign row was read and its `fulfilment` was
   * understood. `false` means the mode is a FALLBACK, and the fallback is
   * always CREATOR_CONNECTED — so `determined === false` is exactly the
   * condition on which an admin surface must refuse.
   */
  readonly determined: boolean;
  /** The undeployed-migration case specifically, so a route can say so. */
  readonly unavailable: boolean;
  /** The campaign row, when one was read. Null on every fallback branch. */
  readonly campaign: {
    readonly id: string;
    readonly userId: string;
    readonly fulfilment: string | null;
    readonly archivedAt: Date | null;
    readonly masterCampaignId: string | null;
  } | null;
}

const CREATOR_FALLBACK = (unavailable: boolean): CampaignConnectModeResult => ({
  mode: CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED,
  determined: false,
  unavailable,
  campaign: null,
});

/**
 * Resolve who connects accounts for `campaignId`.
 *
 * ⚠️ TOTAL FAIL-CLOSED. No campaign id, no row, an unreadable column, a
 * database that threw — every one of them returns CREATOR_CONNECTED with
 * `determined: false`. The `catch` is intentionally UNCONDITIONAL, unlike the
 * narrow one in the billing driver: there, swallowing an unexpected error would
 * hide an unbilled month; here, the worst case of swallowing is that an admin
 * is told to try again, while re-throwing would turn any transient database
 * blip into a failed creator connect on a NORMAL campaign. `unavailable`
 * distinguishes the two so an operator can still tell them apart in a response.
 *
 * Reads only. Never writes, on any branch.
 */
export async function resolveCampaignConnectMode(
  campaignId: string | null | undefined,
): Promise<CampaignConnectModeResult> {
  if (!campaignId) return CREATOR_FALLBACK(false);
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: CAMPAIGN_CONNECT_MODE_SELECT,
    });
    if (!campaign) return CREATOR_FALLBACK(false);
    return {
      mode: campaignConnectMode(campaign),
      determined: true,
      unavailable: false,
      campaign: campaign as CampaignConnectModeResult["campaign"],
    };
  } catch (err) {
    return CREATOR_FALLBACK(isBoostedColumnMissing(err));
  }
}

/**
 * THE SHARED OWNERSHIP FENCE the creator's OAuth callbacks bind through.
 *
 * It replaces this exact inline query, which appeared once per callback:
 *
 *   const ownedCampaignId =
 *     campaignId &&
 *     (await prisma.campaign.findFirst({ where: { id: campaignId, userId },
 *                                        select: { id: true } }))
 *       ? campaignId : null;
 *
 * and it returns the SAME value in every case except one: a campaign that is
 * BOOSTED is not the creator's to bind, so it returns null and the account
 * connects account-level instead of campaign-scoped. On a NORMAL campaign the
 * behaviour is indistinguishable from what it replaced — one query, the same
 * `userId` fence, the same answer. That is what the scope test pins.
 *
 * ⚠️ THE P2022 RETRY IS NOT DEFENSIVE PADDING, IT IS THE MIGRATION WINDOW.
 * This widened the callbacks' `select` from `{ id: true }` to include
 * `fulfilment`. On production TODAY that column does not exist, so without the
 * retry this function would throw on EVERY campaign-scoped connect the moment
 * it deployed — a total outage of the thing it is supposed to leave alone. The
 * retry re-issues the ORIGINAL narrow query and returns the ORIGINAL answer.
 *
 * Any OTHER error is re-thrown, exactly as the inline query would have: a
 * connect that silently drops the campaign binding on a transient failure is
 * an account the creator has to notice is missing and re-attach by hand.
 */
export type CreatorBindOutcome =
  /** Bind the account to this campaign — the ordinary NORMAL-campaign path. */
  | { readonly bind: string; readonly reason: "OK" }
  /** No campaign was requested. */
  | { readonly bind: null; readonly reason: "NO_CAMPAIGN" }
  /** The campaign is not this user's. The pre-existing IDOR refusal. */
  | { readonly bind: null; readonly reason: "NOT_OWNED" }
  /** Theirs, but BOOSTED — an admin binds its accounts, not the creator. */
  | { readonly bind: null; readonly reason: "ADMIN_CONTROLLED" };

/**
 * The full outcome, for the one callback (YouTube) that distinguishes "not your
 * campaign" (hard-fails the connect with `invalid_campaign`) from "no campaign"
 * (connects account-level). ADMIN_CONTROLLED must take the SECOND path there,
 * not the first: the campaign IS the creator's, they simply do not choose its
 * posting account, and `invalid_campaign` would be a lie that sends them to
 * support with the wrong question.
 */
export async function resolveCreatorCampaignBinding(
  campaignId: string | null | undefined,
  userId: string,
): Promise<CreatorBindOutcome> {
  if (!campaignId) return { bind: null, reason: "NO_CAMPAIGN" };
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId },
      select: CAMPAIGN_CONNECT_MODE_SELECT,
    });
    if (!campaign) return { bind: null, reason: "NOT_OWNED" };
    return campaignConnectMode(campaign) === CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED
      ? { bind: null, reason: "ADMIN_CONTROLLED" }
      : { bind: campaignId, reason: "OK" };
  } catch (err) {
    if (!isBoostedColumnMissing(err)) throw err;
    // Pre-migration database: fall back to the pre-feature query verbatim.
    const legacy = await prisma.campaign.findFirst({
      where: { id: campaignId, userId },
      select: { id: true },
    });
    return legacy
      ? { bind: campaignId, reason: "OK" }
      : { bind: null, reason: "NOT_OWNED" };
  }
}

export async function creatorBindableCampaignId(
  campaignId: string | null | undefined,
  userId: string,
): Promise<string | null> {
  return (await resolveCreatorCampaignBinding(campaignId, userId)).bind;
}

// ─── The admin attach ────────────────────────────────────────────────────────

export type AdminConnectRefusal =
  /** The campaign is not boosted, or could not be PROVEN boosted. */
  | "NOT_BOOSTED"
  /** No such campaign. */
  | "CAMPAIGN_NOT_FOUND"
  /** No such account, or it does not belong to this campaign's owner. */
  | "ACCOUNT_NOT_FOUND"
  /** The account is soft-disconnected — reconnect it before binding it. */
  | "ACCOUNT_DISCONNECTED"
  /** This campaign already has a live account on that platform. */
  | "PLATFORM_SLOT_TAKEN";

export interface AdminConnectResult {
  ok: boolean;
  reason?: AdminConnectRefusal;
  message?: string;
  account?: {
    id: string;
    platform: string;
    username: string;
    campaignId: string | null;
  };
  /** The attribution row's id, present only on success. */
  attributionId?: string;
}

export interface AdminConnectInput {
  /**
   * ⚠️ THE **REAL** ADMIN — `requireAdmin().userId`. Never a value that has
   * been through `requireSession()` / `resolveEffectiveSession`: while an admin
   * is acting-as a creator those return the CREATOR, and the audit row would
   * then name the creator as the person who granted the creator's own campaign
   * an account. That is not an attribution, it is a laundering step.
   */
  readonly adminUserId: string;
  readonly campaignId: string;
  readonly connectedAccountId: string;
  /** Free-form operator note, e.g. which partner device holds the session. */
  readonly note?: string | null;
  readonly now?: Date;
}

/**
 * ⛳ BIND AN ACCOUNT TO A BOOSTED CAMPAIGN, ON THE CREATOR'S BEHALF, ATTRIBUTED.
 *
 * Refuses — and writes NOTHING — unless the campaign is PROVEN boosted. That is
 * the whole scope limit, and `admin-connect-scope.test.ts` §3 asserts it on the
 * absence of write calls rather than on the returned flag, because a driver
 * that attached the account and then reported a refusal would satisfy the flag.
 *
 * Calls no OAuth provider and no metered API: the account already exists (the
 * creator connected it, or an operator did out of band). What is
 * admin-controlled is WHICH account runs the boosted campaign, and the fact
 * that the creator can no longer change it — not the token exchange.
 *
 * The attach and the attribution are ONE transaction. An attached account with
 * no audit row is precisely the state this feature exists to make impossible.
 */
export async function adminConnectAccountToCampaign(
  input: AdminConnectInput,
): Promise<AdminConnectResult> {
  const now = input.now ?? new Date();

  const resolved = await resolveCampaignConnectMode(input.campaignId);
  if (resolved.mode !== CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED) {
    return {
      ok: false,
      reason: "NOT_BOOSTED",
      message: resolved.unavailable
        ? "Boosted campaigns are not switched on for this environment yet."
        : NOT_ADMIN_CONTROLLED_MESSAGE,
    };
  }
  // Unreachable unless the resolver is changed to return ADMIN_CONTROLLED
  // without a row — kept so `campaign!` below is a fact rather than a hope.
  if (!resolved.campaign) {
    return { ok: false, reason: "CAMPAIGN_NOT_FOUND", message: "Campaign not found" };
  }
  const creatorUserId = resolved.campaign.userId;

  // Cross-tenant fence, IN the query: the account must be the campaign
  // OWNER's. Fetching by id and comparing afterwards would leak the row's
  // existence (and its username) to a mistyped id.
  const account = await prisma.connectedAccount.findFirst({
    where: { id: input.connectedAccountId, userId: creatorUserId },
    select: {
      id: true,
      userId: true,
      platform: true,
      username: true,
      campaignId: true,
      disconnectedAt: true,
    },
  });
  if (!account) {
    return {
      ok: false,
      reason: "ACCOUNT_NOT_FOUND",
      message: "That account does not belong to this campaign's creator.",
    };
  }
  if (account.disconnectedAt != null) {
    return {
      ok: false,
      reason: "ACCOUNT_DISCONNECTED",
      message:
        "That account is disconnected. Reconnect it before binding it to a boosted campaign.",
    };
  }

  // One live account per platform per campaign — the same rule the creator's
  // attach route enforces. Re-binding the SAME account is idempotent and must
  // not trip on itself.
  if (account.campaignId !== input.campaignId) {
    const occupied = await prisma.connectedAccount.findFirst({
      where: {
        campaignId: input.campaignId,
        platform: account.platform,
        disconnectedAt: null,
        id: { not: account.id },
      },
      select: { username: true },
    });
    if (occupied) {
      return {
        ok: false,
        reason: "PLATFORM_SLOT_TAKEN",
        message:
          `This campaign already has a ${String(account.platform).toLowerCase()} ` +
          `account (@${occupied.username}). Detach it first.`,
      };
    }
  }

  const written = await prisma.$transaction(async (tx) => {
    const updated = await tx.connectedAccount.update({
      where: { id: account.id },
      data: { campaignId: input.campaignId },
      select: { id: true, platform: true, username: true, campaignId: true },
    });
    // Upsert on (account, campaign): re-running the same bind is idempotent and
    // re-stamps WHO did it last, while a move to a DIFFERENT boosted campaign
    // keeps the previous campaign's row — the history is per pair, never
    // overwritten across campaigns.
    const attribution = await tx.adminAccountConnection.upsert({
      where: {
        connectedAccountId_campaignId: {
          connectedAccountId: account.id,
          campaignId: input.campaignId,
        },
      },
      create: {
        connectedAccountId: account.id,
        campaignId: input.campaignId,
        creatorUserId,
        connectedByAdminId: input.adminUserId,
        connectedAt: now,
        note: input.note ?? null,
      },
      update: {
        connectedByAdminId: input.adminUserId,
        connectedAt: now,
        detachedAt: null,
        detachedByAdminId: null,
        ...(input.note === undefined ? {} : { note: input.note ?? null }),
      },
      select: { id: true },
    });
    return { updated, attribution };
  });

  return {
    ok: true,
    account: {
      id: written.updated.id,
      platform: String(written.updated.platform),
      username: written.updated.username,
      campaignId: written.updated.campaignId,
    },
    attributionId: written.attribution.id,
  };
}

// ─── The admin detach ────────────────────────────────────────────────────────

export type AdminDetachRefusal =
  /** No LIVE admin connection exists for this (account, campaign) pair. */
  | "NOT_FOUND"
  /** The `AdminAccountConnection` table is not deployed in this environment. */
  | "UNAVAILABLE";

export interface AdminDetachResult {
  ok: boolean;
  reason?: AdminDetachRefusal;
  message?: string;
}

export interface AdminDetachInput {
  /** ⚠️ THE REAL ADMIN — same rule as {@link AdminConnectInput.adminUserId}. */
  readonly adminUserId: string;
  readonly campaignId: string;
  readonly connectedAccountId: string;
  readonly now?: Date;
}

/**
 * ⛳ UNBIND AN ADMIN-CONNECTED ACCOUNT FROM A CAMPAIGN.
 *
 * The mirror of {@link adminConnectAccountToCampaign}: clears
 * `ConnectedAccount.campaignId` and stamps `AdminAccountConnection.detachedAt`
 * / `detachedByAdminId` on the matching row, in one transaction.
 *
 * ⚠️ DELIBERATELY DOES **NOT** REQUIRE THE CAMPAIGN TO STILL BE BOOSTED. The
 * GET route already reports `hasStaleAdminConnections` for exactly this case:
 * a campaign that was boosted, got an admin-attached account, and has since
 * gone back to NORMAL keeps posting on that account rather than being
 * silently cut off (see that route's docblock). An operator who decides to
 * detach it anyway must be able to — refusing the detach because the campaign
 * is no longer boosted would make a stale row permanently un-fixable from
 * this screen.
 *
 * ⚠️ THE `ConnectedAccount.campaignId` CLEAR IS AN `updateMany` KEYED ON THE
 * CURRENT `campaignId`, NOT A BARE `update` BY ACCOUNT ID. If the account has
 * since been re-pointed elsewhere (by a later admin attach, or — on a
 * now-normal campaign — by the creator themselves), this detach must not
 * reach across and null out a DIFFERENT binding it has no evidence is still
 * this one's.
 *
 * FAILS CLOSED to `UNAVAILABLE` on ANY database error, matching
 * {@link listAdminConnections}: the `AdminAccountConnection` table is a
 * written-but-unapplied migration in every environment today, so a bare
 * `findUnique` against it throws before this function can do anything else.
 * That must render as "not available yet" on the admin screen, never as a 500.
 */
export async function adminDetachAccountFromCampaign(
  input: AdminDetachInput,
): Promise<AdminDetachResult> {
  const now = input.now ?? new Date();
  try {
    const existing = await prisma.adminAccountConnection.findUnique({
      where: {
        connectedAccountId_campaignId: {
          connectedAccountId: input.connectedAccountId,
          campaignId: input.campaignId,
        },
      },
      select: { id: true, detachedAt: true },
    });
    if (!existing || existing.detachedAt != null) {
      return {
        ok: false,
        reason: "NOT_FOUND",
        message: "No live admin connection exists for that account and campaign.",
      };
    }

    await prisma.$transaction(async (tx) => {
      await tx.connectedAccount.updateMany({
        where: { id: input.connectedAccountId, campaignId: input.campaignId },
        data: { campaignId: null },
      });
      await tx.adminAccountConnection.update({
        where: { id: existing.id },
        data: { detachedAt: now, detachedByAdminId: input.adminUserId },
      });
    });

    return { ok: true };
  } catch {
    return {
      ok: false,
      reason: "UNAVAILABLE",
      message: "Admin-controlled connections are not available in this environment yet.",
    };
  }
}

/**
 * The attribution rows for a campaign, newest first — what the admin surface
 * renders as "connected by X on Y".
 *
 * Returns `[]` rather than throwing when the table does not exist yet (the
 * migration is written and unapplied like every other one here), so an admin
 * page reads as "nothing admin-connected" instead of 500ing.
 */
export async function listAdminConnections(campaignId: string): Promise<
  Array<{
    id: string;
    connectedAccountId: string;
    creatorUserId: string;
    connectedByAdminId: string;
    connectedAt: Date;
    detachedAt: Date | null;
    note: string | null;
  }>
> {
  try {
    return await prisma.adminAccountConnection.findMany({
      where: { campaignId },
      orderBy: { connectedAt: "desc" },
      select: {
        id: true,
        connectedAccountId: true,
        creatorUserId: true,
        connectedByAdminId: true,
        connectedAt: true,
        detachedAt: true,
        note: true,
      },
    });
  } catch {
    return [];
  }
}
