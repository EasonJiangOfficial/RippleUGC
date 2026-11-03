/**
 * Which rail an account can post on — the predicate that keeps a token-less row
 * away from a live social platform.
 *
 * WHY THIS EXISTS: boosted campaigns are delivered by a partner who posts by
 * hand, so a boosted account is a `ConnectedAccount` row with NO OAuth token
 * (`accessToken: ""`) — the handle is all Ripple stores. Most readers of
 * `accessToken` are already safe by accident: the three direct providers call
 * `decrypt()` on the account's `accessToken` immediately, and `decrypt("")`
 * throws. (Spelled that way round on purpose: this file never decrypts
 * anything, and a literal call shape here reads as an unguarded decrypt site
 * to __tests__/placeholder-token-providers.test.ts.)
 *
 * `lib/providers/post-for-me.ts` is the exception, and it is the reason this
 * file exists: it never reads `accessToken` at all. It publishes off
 * `providerAccountId` plus the PFM API key, so a row with an empty token, a
 * `POST_FOR_ME` provider and a non-null `providerAccountId` would publish FOR
 * REAL, successfully, to somebody's live account. Nothing about that row is
 * malformed enough for any current check to notice.
 *
 * So the rail is a predicate, asserted at the publish edges, rather than a
 * property anyone infers from a provider name:
 *   - HAS a token  → the API rail. Ripple publishes it.
 *   - has NO token → no API rail. Ripple must never contact a platform for it;
 *     it is delivered off-platform (the partner) or it is a broken row (an
 *     Instagram deauthorisation blanks the token — see
 *     `app/api/auth/instagram-deauth/route.ts`).
 *
 * The predicate is deliberately the token and not the provider marker.
 * `provider: "PARTNER"` is the CREATOR-FACING display marker (§6 of
 * docs/design/boosted-account-linking-plan.md) and `accessToken` is in
 * `CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS`, so display cannot use it — but
 * safety must not depend on a display field that a future response shape may
 * rename. The token is the thing that actually makes an API call possible.
 */

/**
 * The minimum an account must carry to be rail-checked.
 *
 * `accessToken` is required-but-nullable ON PURPOSE. A Prisma `select` that
 * forgets it then fails to compile at the call site instead of silently reading
 * `undefined` and being treated as "no rail" — a shape mistake becomes a type
 * error rather than a mystery refusal at publish time.
 */
export interface ApiRailAccount {
  id?: string;
  platform?: string | null;
  provider?: string | null;
  accessToken: string | null;
}

/** An account plus the id the PFM batch edge identifies it by. */
export interface RailEvidenceAccount extends ApiRailAccount {
  providerAccountId: string | null;
}

/**
 * True when this account can be published through a platform API.
 *
 * Whitespace-only counts as NO rail. A token is ciphertext produced by
 * `lib/encrypt.ts`; it can never be spaces, so trimming costs nothing and
 * closes the one input that would pass `!!accessToken` and then die inside
 * `decrypt`.
 */
export function hasApiRail(account: ApiRailAccount): boolean {
  return (
    typeof account.accessToken === "string" &&
    account.accessToken.trim().length > 0
  );
}

/**
 * Thrown instead of contacting a platform for an account that has no API rail.
 *
 * Named and coded like `RealPublishDisabledError` so the two guards read the
 * same way in a log: both mean "nothing was sent", which must never be
 * mistaken for a platform-side failure that a retry could fix.
 */
export class NoApiRailError extends Error {
  readonly code = "NO_API_RAIL";

  constructor(
    context: string,
    account?: {
      id?: string;
      platform?: string | null;
      providerAccountId?: string | null;
    },
  ) {
    const who = [
      account?.id ? `account ${account.id}` : null,
      account?.platform ? `platform ${account.platform}` : null,
      account?.providerAccountId
        ? `providerAccountId ${account.providerAccountId}`
        : null,
    ]
      .filter(Boolean)
      .join(", ");
    super(
      `This account has no API rail (${context}${who ? `; ${who}` : ""}). ` +
        `No post was sent to the platform. Accounts without an access token are ` +
        `delivered off-platform by the Ripple team, or need reconnecting.`,
    );
    this.name = "NoApiRailError";
  }
}

/** Fail-closed gate: refuse to touch a platform for a token-less account. */
export function assertApiRail(account: ApiRailAccount, context: string): void {
  if (!hasApiRail(account)) {
    throw new NoApiRailError(context, account);
  }
}

/**
 * The batch-edge form. `publishBatchPostForMe` receives PFM social-account ids,
 * not `ConnectedAccount` rows, so the rail evidence has to travel with the
 * call — and MISSING evidence refuses, rather than being read as "fine".
 * Otherwise the guard would be satisfied by forgetting to pass anything.
 */
export function assertApiRailForProviderAccountIds(
  providerAccountIds: readonly string[],
  accounts: readonly RailEvidenceAccount[],
  context: string,
): void {
  for (const providerAccountId of providerAccountIds) {
    const matches = accounts.filter(
      (a) => a.providerAccountId === providerAccountId,
    );
    if (matches.length === 0) {
      throw new NoApiRailError(
        `${context} (no connected account was supplied to prove the rail)`,
        { providerAccountId },
      );
    }
    for (const account of matches) assertApiRail(account, context);
  }
}

/**
 * The Prisma `where` fragment that narrows a campaign's platform slot to ONE
 * RAIL — the change that lets a boosted UGC deal hold TWO sets of accounts.
 *
 * ═══ WHY THE SLOT HAD TO BE SPLIT (owner, 2026-08-25 / 2026-08-29) ═════════
 * Every "one account per platform per campaign" query in the codebase was
 * literally `{ campaignId, platform, disconnectedAt: null }`. On a boosted deal
 * the PARTNER's token-less handle already occupies that slot, so a creator
 * connecting their OWN Instagram for the normal-posting rail was either refused
 * or — worse — evicted the partner. The owner asked for both at once: *"there
 * would be 2 sets of accounts for a ugc deal"*.
 *
 * So the slot identity gained a third component. It is now one account per
 * platform per campaign PER RAIL:
 *
 *   API rail     `accessToken` non-empty — the creator's own OAuth accounts.
 *   partner rail `accessToken: ""`       — the admin-set partner handles.
 *
 * A NORMAL deal is unaffected: it has no partner handles, so its API-rail slot
 * is the only slot and the rule reads exactly as it always did.
 *
 * ═══ WHY A RAW COLUMN COMPARISON AND NOT `hasApiRail` ══════════════════════
 * {@link hasApiRail} is the predicate for a row you already hold; this is the
 * same question asked of rows you have NOT fetched, so it has to be expressible
 * to Postgres. The two must stay in step, and they do for every value that can
 * actually exist: `accessToken` is `String @db.Text` (never null), and it is
 * either `""` (minted by `upsertPartnerHandleAccount`) or AES-256-GCM
 * ciphertext from `lib/encrypt.ts`. `hasApiRail` additionally trims, which SQL
 * cannot cheaply mirror — that only matters for a whitespace-only token, which
 * no writer can produce.
 *
 * ⚠️ THIS IS A `where`, NEVER A `select`. `accessToken` is in
 * `CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS`, so it may be FILTERED on but
 * must never be projected into a response — the response sentinels enforce that
 * and this fragment does not weaken them.
 */
export function sameRailWhere(apiRail: boolean): { accessToken: "" | { not: "" } } {
  return apiRail ? { accessToken: { not: "" } } : { accessToken: "" };
}

/** {@link sameRailWhere} for a row you already hold. */
export function sameRailAsWhere(account: ApiRailAccount): {
  accessToken: "" | { not: "" };
} {
  return sameRailWhere(hasApiRail(account));
}

/**
 * ⛳ THE CREATOR-FACING HALF OF THE SAME QUESTION — WHICH RAIL DOES THIS ROW
 * BELONG TO, ASKED BY A BROWSER THAT CANNOT SEE `accessToken`.
 *
 * {@link hasApiRail} is the safety predicate and {@link sameRailWhere} is its
 * SQL twin. Neither can run in a compose surface: `accessToken` is in
 * `CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS`, so it is never projected into a
 * response and the client genuinely does not hold it. This is the DISPLAY
 * predicate, and it reads the display marker the module header already names:
 * `provider: "PARTNER"`, which only `upsertPartnerHandleAccount` ever writes
 * and only ever together with `accessToken: ""`.
 *
 * ⚠️ THIS IS NOT A THIRD SAFETY PREDICATE AND MUST NEVER BE USED AS ONE. It
 * decides what a creator SEES in a list. Nothing may reach a platform because
 * this returned true — that stays `assertApiRail`, on the token, at the publish
 * edge. It lives here rather than in a components/ file so the display marker
 * and the safety predicate are read side by side and cannot drift apart.
 *
 * The two rails are DISJOINT: a row is a partner handle or it is not. So
 * "carry the selection over" is never possible on a rail flip, and both compose
 * surfaces clear instead of intersecting.
 */
export const PARTNER_PROVIDER = "PARTNER";

/** The rail a creator picks per post. Mirrors `PostRail` in lib/credits. */
export type DisplayRail = "NORMAL" | "BOOSTED";

/** Display only — see {@link PARTNER_PROVIDER}. */
export function isPartnerRailAccount(account: {
  provider?: string | null;
}): boolean {
  return account.provider === PARTNER_PROVIDER;
}

/**
 * ⛳ A TRACKING-ONLY ACCOUNT, ADDED BY USERNAME (owner, 2026-11-03: a coach
 * connects a student's account "via username instead of connecting via oauth").
 *
 * Same storage shape as a partner handle — `accessToken: ""`, no refresh token,
 * no expiry, no `providerAccountId`, `platformUserId: "handle:<lowercased>"` —
 * so `hasApiRail` is false and every publish edge already refuses it. Ripple
 * reads its public posts and views; it can never post to it. Posting needs the
 * account owner's own login (OAuth). Written only by
 * `lib/connected-account/public-handle.ts`.
 *
 * A separate marker from `PARTNER_PROVIDER` on purpose: legacy partner rows are
 * hidden from the deal page and stats, while these show there, labelled
 * "Tracking only". Do NOT add it to `ProviderName`.
 */
export const PUBLIC_HANDLE_PROVIDER = "PUBLIC_HANDLE";

/** Display only — see {@link PUBLIC_HANDLE_PROVIDER}. */
export function isPublicHandleAccount(account: {
  provider?: string | null;
}): boolean {
  return account.provider === PUBLIC_HANDLE_PROVIDER;
}

/**
 * Display only: the rows the UI labels "Tracking only" — Ripple reads them,
 * nobody posts from them through Ripple. Today that is exactly the
 * {@link PUBLIC_HANDLE_PROVIDER} rows; legacy PARTNER rows keep their own
 * (hidden) treatment. The safety answer stays `hasApiRail` on the token.
 */
export function isTrackingOnlyAccount(account: {
  provider?: string | null;
}): boolean {
  return isPublicHandleAccount(account);
}

export const TRACKING_ONLY_CODE = "TRACKING_ONLY_ACCOUNT";

/** The one sentence every posting door shows for a tracking-only target. */
export function trackingOnlyPostingMessage(
  usernames: readonly (string | null | undefined)[],
): string {
  const handles = usernames.map((u) => `@${(u ?? "").replace(/^@+/, "")}`);
  const one = handles.length === 1;
  return (
    `${handles.join(", ")} ${one ? "is" : "are"} tracking only. ` +
    `Log in to ${one ? "this account" : "these accounts"} on the Accounts page to post from Ripple.`
  );
}

/**
 * The refusal body when any of `accounts` is tracking-only, else null. A
 * posting door calls it on the targets its rail check refused, BEFORE the
 * generic rail-mismatch copy (which talks about partner handles).
 */
export function trackingOnlyRefusal(
  accounts: readonly { provider?: string | null; username?: string | null }[],
): { error: string; code: typeof TRACKING_ONLY_CODE } | null {
  const tracking = accounts.filter(isTrackingOnlyAccount);
  if (tracking.length === 0) return null;
  return {
    error: trackingOnlyPostingMessage(tracking.map((a) => a.username)),
    code: TRACKING_ONLY_CODE,
  };
}

/**
 * Display only. True when this account belongs to the rail being shown.
 *
 * A tracking-only row ({@link PUBLIC_HANDLE_PROVIDER}) matches NEITHER rail, so
 * every posting picker (composer, planner, batch, Drive auto-post) hides it.
 * This is the picker filter, not the guard: what stops a publish is still
 * `assertApiRail` / `hasApiRail` on the token, and `sameRailWhere` in SQL.
 */
export function accountMatchesRail(
  account: { provider?: string | null },
  rail: DisplayRail,
): boolean {
  if (isPublicHandleAccount(account)) return false;
  return isPartnerRailAccount(account) === (rail === "BOOSTED");
}
