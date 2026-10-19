import { facebookResourceKind, facebookResourceSelection, type FacebookResourceKind } from "@/lib/partner-analytics/facebook-resource-kind";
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
 * ═══ 2026-08-14 — STALENESS: EVERY CHECK IS ATOMIC WITH THE WRITE ══════════
 * An independent review (Finding 2) caught that the checks above were real
 * but not ATOMIC with the write they gated: `adminConnectAccountToCampaign`
 * read the campaign's boosted status, the account's ownership/live state, and
 * the platform-slot occupancy, ALL before ever opening a transaction — then
 * wrote inside one. Between the reads and the write, another admin action (or
 * the creator un-boosting the campaign) could land, and the write would still
 * go through on now-stale evidence: two admins racing the same platform slot
 * could BOTH pass the "is it free" check and both write, leaving two live
 * accounts on one slot; a campaign un-boosted mid-request could still receive
 * a new admin-bound account.
 *
 * FIXED by moving every re-validation INSIDE a single `Prisma.
 * TransactionIsolationLevel.Serializable` transaction, re-reading the
 * campaign, the account and the platform-slot occupancy from the
 * transaction's own snapshot immediately before the write. Postgres's
 * serializable snapshot isolation aborts (P2034, "could not serialize
 * access") whichever of two racing transactions would otherwise produce an
 * anomaly — that abort is caught and reported as `reason: "CONFLICT"`, a
 * refusal that NAMES what may have changed and tells the caller to reload,
 * rather than silently retrying (see `adminConnectAccountToCampaign`'s own
 * docblock). No `prisma/schema.prisma` change was needed or made: Serializable
 * isolation is an existing, already-used pattern in this codebase (see
 * `lib/db/tx-conflict.ts`, and the deleted admin ultra staff route for the same
 * "Serializable tx + catch P2034 + 409" shape).
 *
 * `adminDetachAccountFromCampaign` had the SAME shape of bug (a stale read
 * outside the transaction, then an unconditional write inside it — able to
 * mis-attribute an ALREADY-detached row to a second admin). Fixed differently
 * and more simply: the detach's invariant ("this row is still live") is a
 * SINGLE row's state, so a single conditional `updateMany` — WHERE
 * `detachedAt: null` — is atomic with the write at ANY isolation level; a
 * concurrent second detach attempt matches zero rows instead of silently
 * overwriting the first. No Serializable isolation needed there.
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
import { Prisma, type Platform } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { canRebindSwelloAccount } from "@/lib/swello/account-bind-guard";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";
import {
  CAMPAIGN_CONNECT_MODE,
  CAMPAIGN_CONNECT_MODE_SELECT,
  NOT_ADMIN_CONTROLLED_MESSAGE,
  campaignConnectMode,
  type CampaignConnectMode,
} from "@/lib/connected-account/admin-connect-policy";
import {
  PARTNER_PROVIDER,
  sameRailWhere,
} from "@/lib/connected-account/rails";

/**
 * Display marker on a handle-only row. A plain String column — not an enum,
 * not a User role. `castProviderName` already throws on it, which is the
 * second publish-edge guard. Do NOT add this to `ProviderName`.
 *
 * ⛳ DECLARED IN `rails.ts` AND RE-EXPORTED HERE. This module imports `prisma`,
 * so a `"use client"` compose surface cannot import from it — and the compose
 * surfaces need this marker to show one rail's accounts at a time
 * (`accountMatchesRail`). Two literals in one directory is exactly the drift
 * `rails.ts` warns about, so the string lives once, in the pure module, and
 * every existing importer of this name keeps working unchanged.
 */
export { PARTNER_PROVIDER };

/** The only token a partner-managed row may ever hold. Never a real credential. */
export const PARTNER_ACCESS_TOKEN = "";

export const PARTNER_PLATFORM_USER_ID_PREFIX = "partner:";

export const PARTNER_HANDLE_PLATFORMS = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
  // Boosted-only (Swello Spotlight). No views scraper or analytics identity yet.
  "SNAPCHAT",
] as const;

export type PartnerHandlePlatform = (typeof PARTNER_HANDLE_PLATFORMS)[number];

const PARTNER_HANDLE_MAX = 64;
const PARTNER_HANDLE_RE = /^[A-Za-z0-9._-]+$/;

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
    // ⛳ A BOOSTED CAMPAIGN NO LONGER REFUSES HERE (owner 2026-08-29).
    //
    // This function serves the three direct OAuth callbacks (Instagram, TikTok,
    // YouTube) and NOTHING else. The account being bound is therefore always a
    // freshly-authorised account carrying a real token — API-rail by
    // construction, i.e. exactly the creator's OWN "normal posting" set that a
    // boosted deal is now meant to carry alongside the partner's handles. The
    // owner asked for precisely this: *"for normal api posting they have to
    // connect their accounts again through api, there would be 2 sets of
    // accounts for a ugc deal"*.
    //
    // ⚠️ NO PARTNER HANDLE CAN REACH THIS CODE. Token-less `provider:
    // "PARTNER"` rows are minted only by `upsertPartnerHandleAccount` below —
    // the admin path — never by an OAuth callback. So the narrowing that
    // `refuseAdminControlledCampaignWrite` performs with a rail READ is
    // achieved here structurally, with no read at all.
    //
    // `ADMIN_CONTROLLED` is kept in `CreatorBindOutcome` deliberately: the
    // callbacks still branch on it, and `refuseAdminControlledCampaignWrite` —
    // which CAN see a partner handle — is the path that still produces it.
    return { bind: campaignId, reason: "OK" };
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
  | "FACEBOOK_CROSSPOST_ONLY"
  /** The campaign is not boosted, or could not be PROVEN boosted. */
  | "NOT_BOOSTED"
  /** No such campaign. */
  | "CAMPAIGN_NOT_FOUND"
  /** No such account, or it does not belong to this campaign's owner. */
  | "ACCOUNT_NOT_FOUND"
  /** The account is soft-disconnected — reconnect it before binding it. */
  | "ACCOUNT_DISCONNECTED"
  /** This campaign already has a live account on that platform. */
  | "PLATFORM_SLOT_TAKEN"
  /**
   * The campaign, the account, or the platform slot changed underneath this
   * request — a concurrent write raced it (another admin's attach/detach, or
   * the creator un-boosting/re-boosting) and Postgres's Serializable
   * isolation caught and aborted the conflict rather than let it land on
   * stale evidence. NOT a bug and not the caller's fault — reload and retry.
   */
  | "CONFLICT";

export type AdminAttachPartnerRefusal =
  | "FACEBOOK_CROSSPOST_ONLY"
  | "NOT_BOOSTED"
  | "CAMPAIGN_NOT_FOUND"
  | "PLATFORM_SLOT_TAKEN"
  | "CONFLICT"
  | "INVALID_HANDLE"
  | "INVALID_PLATFORM"
  /** This handle is already bound to a different campaign. Never silently re-point. */
  | "HANDLE_ON_ANOTHER_CAMPAIGN";

/**
 * ⛳⛳ ONE ACCOUNT PER PLATFORM, **PER RAIL** — THE REFUSAL COPY, WRITTEN ONCE.
 *
 * Owner, 2026-08-31, in two statements that were briefly collapsed into one and
 * must not be again:
 *   · *"for normal posting and boosted posting the accounts connected can have
 *     the same usernames"* — the SAME handle on BOTH rails of one deal is fine.
 *     That is what `sameRailWhere` partitions, and it is why the probe is
 *     rail-scoped rather than deleted.
 *   · *"why are there 2 instagram accounts on one ugc deal thats a bug"* — two
 *     DIFFERENT handles on ONE rail is not fine, on either rail.
 *
 * ⛔ 2026-08-31 (earlier the same day) over-applied the first statement and
 * dropped `adminAttachPartnerHandle`'s probe entirely, on the reading that the
 * partner rail is "a set, not a slot". That shipped a deal holding
 * `@ripple_trial_instagram` AND `@ripple_trial_instagram2`. The rule is per
 * RAIL, never per DEAL — restoring the probe with `sameRailWhere(false)` gives
 * the owner what they asked for in both statements at once.
 *
 * The copy NAMES THE OCCUPANT, because "detach it first" is unactionable
 * otherwise, and says **UGC Deal** rather than "campaign"
 * (__tests__/no-user-facing-campaign-copy.guard.test.ts). It avoids "a/an" so
 * one string serves every platform without an article-agreement bug.
 */
function platformSlotTakenMessage(
  platform: string,
  username: string | null | undefined,
  apiRail: boolean,
): string {
  return (
    `@${username ?? "another account"} already holds the ` +
    `${String(platform).toLowerCase()} ${apiRail ? "posting" : "partner"} slot ` +
    `on this UGC Deal. Detach it first.`
  );
}

/**
 * Thrown INSIDE the atomic transaction in {@link adminConnectAccountToCampaign}
 * to abort it and report a REFUSAL. An interactive `$transaction` rolls back
 * automatically on ANY throw from its callback — this is how a refusal
 * discovered mid-transaction (state re-read fresh, found stale) stops the
 * write before it happens, the same mechanism Postgres itself uses to abort a
 * losing transaction on a write conflict.
 */
class AdminConnectRefusalError extends Error {
  constructor(
    readonly reason: AdminConnectRefusal | AdminAttachPartnerRefusal,
    message: string,
  ) {
    super(message);
  }
}

export interface AdminConnectResult {
  ok: boolean;
  reason?: AdminConnectRefusal | AdminAttachPartnerRefusal;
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
 * ⚠️⚠️ 2026-08-14 — EVERY CHECK BELOW RE-READS INSIDE ONE SERIALIZABLE
 * TRANSACTION, IMMEDIATELY BEFORE THE WRITE. See the module docblock's
 * "STALENESS" section for the finding this fixes: the campaign's boosted
 * status, the account's ownership/live state and the platform-slot occupancy
 * are ALL re-verified against the transaction's own snapshot, not against a
 * value read before the transaction opened. A refusal discovered mid-way
 * throws {@link AdminConnectRefusalError} to abort and roll back — nothing
 * this function writes can ever be based on stale evidence. Two admins racing
 * the SAME platform slot: Postgres's serializable snapshot isolation aborts
 * the LOSING transaction with a write-conflict (P2034), caught below and
 * reported as `reason: "CONFLICT"` — never two accounts on one slot.
 *
 * The attach and the attribution are ONE transaction. An attached account with
 * no audit row is precisely the state this feature exists to make impossible.
 */
export async function adminConnectAccountToCampaign(
  input: AdminConnectInput,
): Promise<AdminConnectResult> {
  const now = input.now ?? new Date();

  try {
    const written = await prisma.$transaction(
      async (tx) => {
        // ── Campaign: re-read FRESH, inside the transaction ────────────────
        let campaign: {
          id: string;
          userId: string;
          fulfilment: string | null;
          archivedAt: Date | null;
          masterCampaignId: string | null;
        } | null;
        try {
          campaign = await tx.campaign.findUnique({
            where: { id: input.campaignId },
            select: CAMPAIGN_CONNECT_MODE_SELECT,
          });
        } catch (err) {
          // Total fail-closed, same as `resolveCampaignConnectMode` — an
          // arbitrary error here must read as NOT_BOOSTED, never propagate
          // as an unrelated 500 (see that function's own docblock for why
          // the catch is unconditional, not narrowed to the migration case).
          throw new AdminConnectRefusalError(
            "NOT_BOOSTED",
            isBoostedColumnMissing(err)
              ? "Boosted campaigns are not switched on for this environment yet."
              : NOT_ADMIN_CONTROLLED_MESSAGE,
          );
        }
        if (!campaign) {
          throw new AdminConnectRefusalError("CAMPAIGN_NOT_FOUND", "Campaign not found");
        }
        if (campaignConnectMode(campaign) !== CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED) {
          throw new AdminConnectRefusalError("NOT_BOOSTED", NOT_ADMIN_CONTROLLED_MESSAGE);
        }
        const creatorUserId = campaign.userId;

        // ── Account: re-read FRESH, cross-tenant fence IN the query ────────
        const account = await tx.connectedAccount.findFirst({
          where: { id: input.connectedAccountId, userId: creatorUserId },
          select: {
            id: true,
            userId: true,
            platform: true,
            platformUserId: true,
            username: true,
            campaignId: true,
            disconnectedAt: true,
          },
        });
        if (!account) {
          throw new AdminConnectRefusalError(
            "ACCOUNT_NOT_FOUND",
            "That account does not belong to this campaign's creator.",
          );
        }
        if (account.disconnectedAt != null) {
          throw new AdminConnectRefusalError(
            "ACCOUNT_DISCONNECTED",
            "That account is disconnected. Reconnect it before binding it to a boosted campaign.",
          );
        }
        if (account.platform === "FACEBOOK") throw new AdminConnectRefusalError("FACEBOOK_CROSSPOST_ONLY", "For Boosted posting, use the Instagram account's Facebook cross-post setting instead of attaching a separate Facebook handle.");

        if (account.platformUserId?.startsWith("partner:swello:") && !(await canRebindSwelloAccount(tx, {
          accountId: account.id, platformUserId: account.platformUserId, creatorUserId,
          campaignId: input.campaignId, platform: String(account.platform),
        }))) {
          throw new AdminConnectRefusalError("CONFLICT", "This Swello account is linked to another deal or is no longer verified.");
        }

        // ── Platform slot: re-checked FRESH, ON THE ACCOUNT'S OWN RAIL ─────
        // One live account per platform per campaign PER RAIL — the same rule
        // the creator's attach route enforces, asked with the same predicate.
        // Re-binding the SAME account is idempotent and must not trip on itself.
        //
        // ⚠️ THE PROBE IS RAIL-SCOPED, NOT RAIL-GATED. It runs on BOTH rails and
        // compares only against the account's OWN rail, so the owner's
        // *"the accounts connected can have the same usernames"* (one handle,
        // both rails, one deal) stays legal while two DIFFERENT handles on one
        // rail is refused on either rail. See {@link platformSlotTakenMessage}
        // for the ruling this restores and the over-application it undoes.
        //
        // ⚠️ THE RAIL IS RESOLVED WITH A `count`, NOT BY SELECTING THE TOKEN.
        // `accessToken` is in CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS and
        // this driver's return value is serialised into an admin response, so
        // the sentinel (admin-connect-credentials.test.ts) forbids the column
        // appearing in any `select` here. A count asks the same question,
        // inside the same transaction, and can never carry a secret out.
        if (account.campaignId !== input.campaignId) {
          const accountIsApiRail =
            (await tx.connectedAccount.count({
              where: { id: account.id, ...sameRailWhere(true) },
            })) === 1;
          const occupied = await tx.connectedAccount.findFirst({
            where: {
              campaignId: input.campaignId,
              platform: account.platform,
              disconnectedAt: null,
              id: { not: account.id },
              ...sameRailWhere(accountIsApiRail),
            },
            select: { username: true },
          });
          if (occupied) {
            throw new AdminConnectRefusalError(
              "PLATFORM_SLOT_TAKEN",
              platformSlotTakenMessage(
                String(account.platform),
                occupied.username,
                accountIsApiRail,
              ),
            );
          }
        }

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
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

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
  } catch (err) {
    if (err instanceof AdminConnectRefusalError) {
      return { ok: false, reason: err.reason, message: err.message };
    }
    if (isRetryableTxConflict(err)) {
      return {
        ok: false,
        reason: "CONFLICT",
        message:
          "This campaign or account changed at the same moment (another admin action, or the " +
          "campaign's boosted status changed). Reload this campaign and try again.",
      };
    }
    throw err;
  }
}

// ─── Partner handle (out-of-band create) ─────────────────────────────────────

export interface AdminAttachPartnerInput {
  /** ⚠️ THE REAL ADMIN — same rule as {@link AdminConnectInput.adminUserId}. */
  readonly adminUserId: string;
  readonly campaignId: string;
  readonly platform: string;
  /**
   * The partner's public handle. ⚠️ 2026-08-29, owner ruling (*"I shouldnt
   * have to enter the handle 2x"*): there is NO `handleConfirm` any more.
   * The double-entry check that used to guard against binding the wrong
   * handle to the wrong creator was removed on request. What replaces it is
   * an ECHO, not a second field — the panel renders `normalizePartnerHandle`
   * of what was typed so the admin sees exactly the string that will be
   * saved. Do not re-add a confirm field or a confirmation modal.
   */
  readonly handle: string;
  readonly facebookResourceKind?: FacebookResourceKind;
  /** Free-form operator note about the call — never a credential. */
  readonly note?: string | null;
  readonly now?: Date;
}

/**
 * Strip surrounding space and a leading `@`. Returns null when the result
 * is empty, too long, has spaces, or uses characters no public handle uses.
 * This is a HANDLE, not a login — a password would fail this on purpose.
 */
export function normalizePartnerHandle(raw: string): string | null {
  const trimmed = raw.trim().replace(/^@+/, "").trim();
  if (!trimmed) return null;
  if (trimmed.length > PARTNER_HANDLE_MAX) return null;
  if (/\s/.test(trimmed)) return null;
  if (!PARTNER_HANDLE_RE.test(trimmed)) return null;
  return trimmed;
}

export function partnerPlatformUserId(handle: string): string {
  return `${PARTNER_PLATFORM_USER_ID_PREFIX}${handle.toLowerCase()}`;
}

function isPartnerHandlePlatform(value: string): value is PartnerHandlePlatform {
  return (PARTNER_HANDLE_PLATFORMS as readonly string[]).includes(value);
}

/**
 * ⛳ CREATE (OR REBIND) A HANDLE-ONLY ACCOUNT THE PARTNER MANAGES.
 *
 * The existing attach can only bind a row that already exists. This is the
 * out-of-band path that mints one: `accessToken: ""`, `provider: "PARTNER"`,
 * `platformUserId: "partner:" + handle`. Ripple stores the handle and
 * nothing else — the login handover happens on the partner call.
 *
 * Same Serializable transaction shape and the same refusal enum family as
 * {@link adminConnectAccountToCampaign}:
 *   1. re-read the campaign; refuse unless ADMIN_CONTROLLED
 *   2. upsert on `userId_platform_platformUserId`
 *   3. (no platform-slot check — the partner rail is a SET, not a slot;
 *      see the comment at the write site for the 2026-08-31 ruling)
 *   4. write the `AdminAccountConnection` row in the same tx
 *
 * ⛔ Does NOT call any fingerprint / anti-trial-recycle writer — a synthetic
 * id would pollute that table. ⛔ Does not write a password, cookie, or
 * token. ⛔ Does not create a PARTNER user role.
 */
export async function adminAttachPartnerHandle(
  input: AdminAttachPartnerInput,
): Promise<AdminConnectResult> {
  const now = input.now ?? new Date();

  if (input.platform === "FACEBOOK") return { ok: false, reason: "FACEBOOK_CROSSPOST_ONLY", message: "For Boosted posting, use the Instagram account's Facebook cross-post setting instead of adding a separate Facebook handle." };
  if (!isPartnerHandlePlatform(input.platform)) {
    return {
      ok: false,
      reason: "INVALID_PLATFORM",
      message: "Choose Instagram, TikTok, YouTube, or Snapchat.",
    };
  }

  if (input.facebookResourceKind !== undefined && (input.platform !== "FACEBOOK" || !["PAGE", "PROFILE"].includes(input.facebookResourceKind))) return { ok: false, reason: "INVALID_HANDLE", message: "Choose Page or public profile for Facebook only." };
  const handle = normalizePartnerHandle(input.handle);
  if (!handle) {
    return {
      ok: false,
      reason: "INVALID_HANDLE",
      message:
        "That is not a usable handle. Use the public username only — no @ required, no spaces, no login details.",
    };
  }

  const platform = input.platform as Platform;
  const platformUserId = partnerPlatformUserId(handle);

  try {
    const written = await prisma.$transaction(
      async (tx) => {
        let campaign: {
          id: string;
          userId: string;
          fulfilment: string | null;
          archivedAt: Date | null;
          masterCampaignId: string | null;
        } | null;
        try {
          campaign = await tx.campaign.findUnique({
            where: { id: input.campaignId },
            select: CAMPAIGN_CONNECT_MODE_SELECT,
          });
        } catch (err) {
          throw new AdminConnectRefusalError(
            "NOT_BOOSTED",
            isBoostedColumnMissing(err)
              ? "Boosted campaigns are not switched on for this environment yet."
              : NOT_ADMIN_CONTROLLED_MESSAGE,
          );
        }
        if (!campaign) {
          throw new AdminConnectRefusalError("CAMPAIGN_NOT_FOUND", "Campaign not found");
        }
        if (campaignConnectMode(campaign) !== CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED) {
          throw new AdminConnectRefusalError("NOT_BOOSTED", NOT_ADMIN_CONTROLLED_MESSAGE);
        }
        const creatorUserId = campaign.userId;

        // Read FIRST. Upserting would silently re-point campaignId and steal
        // the handle from the other campaign. Never auto-detach.
        const existing = await tx.connectedAccount.findUnique({
          where: {
            userId_platform_platformUserId: {
              userId: creatorUserId,
              platform,
              platformUserId,
            },
          },
          select: { id: true, campaignId: true, username: true, boostedFacebookSyncState: true },
        });
        if (existing?.campaignId && existing.campaignId !== input.campaignId) {
          throw new AdminConnectRefusalError(
            "HANDLE_ON_ANOTHER_CAMPAIGN",
            `That handle (@${existing.username}) is already bound to another campaign. Detach it there first.`,
          );
        }

        // ⛳ THE PARTNER RAIL'S OWN SLOT — one partner handle per platform per
        // deal, asked with `sameRailWhere(false)`, the SAME predicate the API
        // rail's probe above uses with `true`. Read
        // {@link platformSlotTakenMessage} for the owner's two rulings and the
        // one this restores: a deal that held BOTH `@ripple_trial_instagram`
        // and `@ripple_trial_instagram2` was the bug this closes.
        //
        // ⚠️ IT CANNOT SEE THE API RAIL, BY CONSTRUCTION. `sameRailWhere(false)`
        // is `{ accessToken: "" }`, so the creator's own OAuth Instagram — same
        // username or not — never occupies this slot. That is the other half of
        // the owner's ruling and the reason this is a rail-scoped probe rather
        // than a per-deal one.
        //
        // Re-adding the SAME handle is idempotent, not a refusal: `existing` is
        // excluded by id below, and the (userId, platform, platformUserId)
        // unique key makes the upsert a no-op update. HANDLE_ON_ANOTHER_CAMPAIGN
        // above is the separate guard that never steals from another deal.
        const partnerOccupied = await tx.connectedAccount.findFirst({
          where: {
            campaignId: input.campaignId,
            platform,
            disconnectedAt: null,
            ...(existing ? { id: { not: existing.id } } : {}),
            ...sameRailWhere(false),
          },
          select: { username: true },
        });
        if (partnerOccupied) {
          throw new AdminConnectRefusalError(
            "PLATFORM_SLOT_TAKEN",
            platformSlotTakenMessage(platform, partnerOccupied.username, false),
          );
        }

        const previousKind = platform === "FACEBOOK" ? facebookResourceKind(existing?.boostedFacebookSyncState) : "PAGE";
        const resourceKind = input.facebookResourceKind ?? previousKind;
        if (platform === "FACEBOOK" && resourceKind !== previousKind && existing?.boostedFacebookSyncState && (existing.boostedFacebookSyncState as { v?: number }).v === 1) {
          throw new AdminConnectRefusalError("CONFLICT", "This Facebook account already has tracked history. Its Page/profile type cannot be changed here.");
        }
        const resourceSelection = platform === "FACEBOOK" && (!existing || resourceKind !== previousKind)
          ? { boostedFacebookSyncState: facebookResourceSelection(resourceKind) } : {};
        const upserted = await tx.connectedAccount.upsert({
          where: {
            userId_platform_platformUserId: {
              userId: creatorUserId,
              platform,
              platformUserId,
            },
          },
          create: {
            ...resourceSelection,
            userId: creatorUserId,
            platform,
            platformUserId,
            username: handle,
            accessToken: PARTNER_ACCESS_TOKEN,
            provider: PARTNER_PROVIDER,
            providerAccountId: null,
            campaignId: input.campaignId,
          },
          update: {
            ...resourceSelection,
            username: handle,
            accessToken: PARTNER_ACCESS_TOKEN,
            provider: PARTNER_PROVIDER,
            providerAccountId: null,
            campaignId: input.campaignId,
            disconnectedAt: null,
          },
          select: { id: true, platform: true, username: true, campaignId: true },
        });

        const attribution = await tx.adminAccountConnection.upsert({
          where: {
            connectedAccountId_campaignId: {
              connectedAccountId: upserted.id,
              campaignId: input.campaignId,
            },
          },
          create: {
            connectedAccountId: upserted.id,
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
        return { upserted, attribution };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    return {
      ok: true,
      account: {
        id: written.upserted.id,
        platform: String(written.upserted.platform),
        username: written.upserted.username,
        campaignId: written.upserted.campaignId,
      },
      attributionId: written.attribution.id,
    };
  } catch (err) {
    if (err instanceof AdminConnectRefusalError) {
      return { ok: false, reason: err.reason, message: err.message };
    }
    if (isRetryableTxConflict(err)) {
      return {
        ok: false,
        reason: "CONFLICT",
        message:
          "This campaign or account changed at the same moment (another admin action, or the " +
          "campaign's boosted status changed). Reload this campaign and try again.",
      };
    }
    throw err;
  }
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
 * ⚠️⚠️ 2026-08-14 — NO STALE READ: THE "IS IT STILL LIVE" CHECK IS THE WRITE
 * ITSELF. The original version read the `AdminAccountConnection` row FIRST
 * (`findUnique`, outside any transaction), decided "it's live" from that
 * READ, and only THEN wrote an unconditional `update` keyed by the row's id.
 * Between the read and the write, a second detach on the SAME pair (a
 * double-click, two admin tabs, another admin) could land first — and this
 * request's unconditional `update` would still fire, silently RE-detaching an
 * already-detached row and OVERWRITING `detachedByAdminId` with the SECOND
 * admin's id, corrupting the audit trail's attribution.
 *
 * FIXED by making the liveness check and the write ONE atomic statement: the
 * `adminAccountConnection.updateMany` below has `detachedAt: null` IN ITS
 * WHERE, so it only affects a row that is STILL live at the exact instant
 * Postgres executes the UPDATE — not a value read and trusted earlier. A
 * concurrent second detach attempt matches zero rows (`count === 0`) and
 * reports `NOT_FOUND` honestly, rather than silently "succeeding" over
 * someone else's detach. This is atomic at ANY isolation level (a single SQL
 * UPDATE's WHERE is evaluated under Postgres's own row lock), so — unlike
 * {@link adminConnectAccountToCampaign} — no Serializable transaction is
 * needed here; the invariant is single-row, not cross-row.
 *
 * ⚠️ THE `ConnectedAccount.campaignId` CLEAR IS ALSO AN `updateMany` KEYED ON
 * THE CURRENT `campaignId`, NOT A BARE `update` BY ACCOUNT ID. If the account
 * has since been re-pointed elsewhere (by a later admin attach, or — on a
 * now-normal campaign — by the creator themselves), this detach must not
 * reach across and null out a DIFFERENT binding it has no evidence is still
 * this one's.
 *
 * FAILS CLOSED to `UNAVAILABLE` on ANY database error, matching
 * {@link listAdminConnections}: the `AdminAccountConnection` table is a
 * written-but-unapplied migration in every environment today, so the very
 * first `updateMany` against it throws before this function can do anything
 * else. That must render as "not available yet" on the admin screen, never as
 * a 500.
 */
export async function adminDetachAccountFromCampaign(
  input: AdminDetachInput,
): Promise<AdminDetachResult> {
  const now = input.now ?? new Date();
  try {
    const detached = await prisma.$transaction(async (tx) => {
      // ⛳ THE ATOMIC CONDITIONAL WRITE. `detachedAt: null` in the WHERE is
      // what makes this safe against a race — see the docblock above.
      const attribution = await tx.adminAccountConnection.updateMany({
        where: {
          connectedAccountId: input.connectedAccountId,
          campaignId: input.campaignId,
          detachedAt: null,
        },
        data: { detachedAt: now, detachedByAdminId: input.adminUserId },
      });
      if (attribution.count === 0) return false;

      await tx.connectedAccount.updateMany({
        where: { id: input.connectedAccountId, campaignId: input.campaignId },
        data: { campaignId: null },
      });
      return true;
    });

    if (!detached) {
      return {
        ok: false,
        reason: "NOT_FOUND",
        message:
          "No live admin connection exists for that account and campaign. It may already have been detached.",
      };
    }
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
 * An unreadable table returns `unavailable: true`; an empty `rows` array alone
 * must never be presented as proof that no admin connection exists.
 */
export async function listAdminConnections(campaignId: string): Promise<
  { rows: Array<{
    id: string;
    connectedAccountId: string;
    creatorUserId: string;
    connectedByAdminId: string;
    connectedAt: Date;
    detachedAt: Date | null;
    note: string | null;
  }>; unavailable: boolean }
> {
  try {
    const rows = await prisma.adminAccountConnection.findMany({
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
    return { rows, unavailable: false };
  } catch {
    return { rows: [], unavailable: true };
  }
}
