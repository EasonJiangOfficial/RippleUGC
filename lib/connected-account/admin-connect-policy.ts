/**
 * lib/connected-account/admin-connect-policy.ts — WHO MAY BIND AN ACCOUNT TO A
 * CAMPAIGN: the creator, or an admin on the creator's behalf.
 *
 * ═══ THE OWNER'S ASK, AND THE ONE THING THAT MATTERS ═══════════════════════
 * 2026-08: "admin-controlled account connection — it ONLY applies to boosted
 * campaigns." On a BOOSTED campaign the partner's phone farm posts by hand from
 * an account the OWNER's side sources and holds, so the ADMIN binds it. On a
 * NORMAL campaign the creator connects their own account, exactly as they
 * always have.
 *
 * ⚠️ THE SCOPE LIMIT **IS** THE FEATURE. 195 campaigns exist in production and
 * every one of them is NORMAL (`fulfilment` shipped with `@default(NORMAL)` and
 * no backfill). A predicate that is wrong in the permissive direction does not
 * "add a feature" — it silently changes how all 195 of them connect accounts,
 * and the symptom is a creator who can no longer connect their own Instagram.
 * `lib/connected-account/__tests__/admin-connect-scope.test.ts` is the guard for
 * that, and it is as much the deliverable as this module.
 *
 * ═══ FAIL-CLOSED MEANS "FALL BACK TO NORMAL", NOT "DENY EVERYTHING" ════════
 * The NEW power here is the ADMIN's. So the safe default is the OLD behaviour:
 * when this cannot establish that a campaign is boosted — no row, no campaign
 * id, an unrecognised `fulfilment`, an undeployed migration, a database that
 * threw — the answer is CREATOR_CONNECTED. That denies the new power (an admin
 * can only ever act on a campaign PROVEN boosted) while leaving the creator's
 * long-standing path untouched. The inverse default would be a total outage of
 * account connection on the first bad read.
 *
 * ═══ WHY `fulfilment` AND NOT `boostedAt` ══════════════════════════════════
 * `boostedAt` is the BILLING ORDER key (first come, first free —
 * BOOSTED_CAMPAIGN_ORDER_BY); it answers "which boosted campaign is the free
 * one", not "is this campaign boosted". A BOOSTED row with a null `boostedAt`
 * is a state the schema explicitly tolerates (it sorts last, into the PAID
 * tier). Keying connect-mode off `boostedAt` would make such a row flip back to
 * creator-connected — an admin-connected account would silently become the
 * creator's to move. `fulfilment` is the state; that is what this reads.
 *
 * ═══ "BOOSTED" HERE IS A SUPERSET OF "BOOSTED" IN THE MONEY ════════════════
 * This policy tests `fulfilment === BOOSTED` and nothing else.
 * `BOOSTED_CAMPAIGN_WHERE` (lib/plan/boosted-campaigns.ts) — what the owner is
 * BILLED $25/month over — tests that PLUS `archivedAt: null`. They were
 * identical until 2026-09-06 and `admin-connect-scope.test.ts` asserted so
 * key-for-key; boosted-rail-07 is why they no longer are. Every campaign the
 * owner PAYS for is still one the admin CONTROLS — that direction is the
 * invariant and the scope test still enforces it. The reverse is deliberately
 * loose: an ARCHIVED boosted deal is not billed and its partner handles stay
 * the admin's, so archiving cannot be used to take them. See
 * {@link campaignConnectMode}.
 *
 * PURE: no I/O, no Prisma runtime, no `next/*`. The database read lives in
 * `lib/connected-account/admin-connect.ts`.
 */
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";

/**
 * Who binds a social account to this campaign.
 *
 * A closed two-value set rather than a boolean so a call site reads as
 * `mode === ADMIN_CONTROLLED` (a claim about the campaign) instead of
 * `!isCreatorConnected` (a claim about nothing in particular), and so a third
 * mode — if the owner ever wants one — is a compile error at every branch.
 */
export const CAMPAIGN_CONNECT_MODE = {
  /** The creator connects their own account. Every NORMAL campaign. */
  CREATOR_CONNECTED: "CREATOR_CONNECTED",
  /** An admin binds the account on the creator's behalf. BOOSTED only. */
  ADMIN_CONTROLLED: "ADMIN_CONTROLLED",
} as const;

export type CampaignConnectMode =
  (typeof CAMPAIGN_CONNECT_MODE)[keyof typeof CAMPAIGN_CONNECT_MODE];

/**
 * The ONLY campaign fields this policy reads. Deliberately minimal and
 * structurally typed: the callers pass a `select`ed row, and a policy that
 * accepted a whole `Campaign` would invite a future reader to branch on
 * something else (plan, brand, owner) and quietly widen the scope.
 *
 * Every field is optional-and-nullable because the realistic failure is a row
 * read through a `select` that predates this feature, or through a client
 * generated before the `fulfilment` migration — in both cases the field is
 * `undefined`, and `undefined` must mean NORMAL, not "probably boosted".
 */
export interface ConnectModeCampaign {
  readonly fulfilment?: string | null;
  readonly archivedAt?: Date | string | null;
  readonly masterCampaignId?: string | null;
}

/** The `select` a caller must use for {@link campaignConnectMode} to be sound. */
export const CAMPAIGN_CONNECT_MODE_SELECT = Object.freeze({
  id: true,
  userId: true,
  fulfilment: true,
  archivedAt: true,
  masterCampaignId: true,
} as const);

/**
 * THE PREDICATE. `ADMIN_CONTROLLED` iff the campaign is boosted in exactly the
 * sense the recurring charge means it; `CREATOR_CONNECTED` for every other
 * input, including null, undefined and garbage.
 *
 * ⚠️ Written as an explicit allow-test (`=== BOOSTED`) rather than a deny-test
 * (`!== NORMAL`). They differ on precisely the inputs that matter: `null`,
 * `undefined`, `""`, `"boosted"` and any enum value added later all read as
 * "not NORMAL", so a deny-test would hand admin control of a campaign it could
 * not identify — the exact failure this module's docblock forbids.
 */
export function campaignConnectMode(
  campaign: ConnectModeCampaign | null | undefined,
): CampaignConnectMode {
  if (!campaign) return CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED;
  if (campaign.fulfilment !== CAMPAIGN_FULFILMENT.BOOSTED) {
    return CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED;
  }
  // ⛔ `if (campaign.archivedAt != null) return CREATOR_CONNECTED` WAS HERE AND
  // IS GONE (boosted-rail-07, 2026-09-06). The argument for it was "an
  // archived campaign publishes nothing and is assumed torn down at the
  // partner". Archiving is a CREATOR action (POST /api/campaigns/<id>/archive)
  // and it left `fulfilment` BOOSTED, so it was a one-click way to convert
  // property: a partner handle the creator was refused 403 ADMIN_CONTROLLED on
  // one second earlier became theirs to detach, re-point onto another deal, or
  // hard-disconnect the second after. The partner is never told, and restoring
  // the campaign brings it back live with the original `boostedAt`. A guess
  // about what happened at the partner's end is not a reason to hand over rows
  // the partner sources and works.
  //
  // ⚠️ SO THIS PREDICATE AND `BOOSTED_CAMPAIGN_WHERE` NOW DIFFER ON
  // `archivedAt`, DELIBERATELY, and {@link ADMIN_CONTROLLED_CONNECT_CONDITIONS}
  // says so. The invariant they used to share ("what the admin controls ==
  // what the owner pays for") is kept in the SAFE direction only: control
  // outlives billing. An archived boosted deal is NOT billed (the money
  // predicate is untouched) and IS still admin-controlled. The reverse — a
  // deal the owner pays for that the admin cannot control — is the divergence
  // the scope test still forbids.
  //
  // ⚠️ THE JOINED-REPLICA ESCAPE WAS ALSO HERE AND IS GONE (owner 2026-08-26).
  // A joined UGC Deal can be boosted now and is BILLED as a boost, so it must
  // also be admin-controlled.
  return CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED;
}

/**
 * Sugar for the two call-site questions, so no route re-derives them from the
 * enum and gets the polarity backwards.
 */
export function isAdminControlledConnect(
  campaign: ConnectModeCampaign | null | undefined,
): boolean {
  return campaignConnectMode(campaign) === CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED;
}

/**
 * The exact conditions {@link campaignConnectMode} tests, named so the scope
 * test can assert this policy against `BOOSTED_CAMPAIGN_WHERE`.
 *
 * ⚠️ IT IS NOW A SUBSET OF THE MONEY PREDICATE'S KEYS, NOT A COPY OF THEM
 * (boosted-rail-07, 2026-09-06). It was literally `Object.keys(
 * BOOSTED_CAMPAIGN_WHERE)`, which made the two identical by construction and
 * therefore proved nothing about this file — it only proved they were the same
 * object's keys. Written out here, it states what this policy actually tests,
 * and the scope test asserts the one direction that still matters: EVERY
 * condition here is also a condition of the money predicate, so a campaign the
 * owner is BILLED for is always one the admin CONTROLS. The money predicate is
 * allowed to be the STRICTER of the two (it also requires `archivedAt: null`);
 * an archived boosted deal is not billed and is still admin-controlled.
 */
export const ADMIN_CONTROLLED_CONNECT_CONDITIONS: readonly string[] =
  Object.freeze(["fulfilment"]);

/**
 * The refusal a creator surface returns when the campaign is admin-controlled.
 * A single string so the route, the client copy and the tests cannot drift, and
 * phrased as an explanation rather than a denial — the creator has not done
 * anything wrong, this campaign is simply run from the owner's side.
 */
export const ADMIN_CONTROLLED_CONNECT_MESSAGE =
  "This is a boosted campaign: its posting accounts are connected and managed " +
  "by the Ripple team, not from here. Contact support to change the account.";

/** The refusal an ADMIN surface returns when the campaign is NOT boosted. */
export const NOT_ADMIN_CONTROLLED_MESSAGE =
  "This campaign is not boosted, so its accounts are the creator's to connect. " +
  "Admin-controlled connection only applies to boosted campaigns.";
