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
