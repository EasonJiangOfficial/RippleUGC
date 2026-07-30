/**
 * A REAL evaluator for the `ConnectedAccount` where-inputs the visibility
 * lenses build (lib/brand/member-visibility.ts) — NOT a mock.
 *
 * Why this exists: every previous test of these lenses asserted on a mock's
 * canned `mockResolvedValue`, so a route could ignore its own `where` entirely
 * and the suite stayed green. #1155 shipped exactly that way — the assertions
 * matched the (wrong) literal predicate the route built, and no test ever asked
 * "which accounts does this predicate actually select?". Tests that use this
 * evaluator seed a fixture universe of accounts + posts and let the ROUTE's own
 * `where` decide what comes back, so the selection itself is under test.
 *
 * It is deliberately STRICT: an unmodelled predicate key throws rather than
 * being skipped. A silently-ignored clause is the failure mode this file
 * exists to prevent, so teaching the evaluator is part of adding a clause.
 *
 * NOT collected by vitest: the config's include globs end in `*.test.ts`, so a
 * plain `.ts` helper inside `__tests__/` is a module, not a suite (same
 * convention as lib/escrow/__tests__/fake-prisma.ts).
 */

/** One fixture ConnectedAccount row, with its Campaign already resolved. */
export interface LensAccount {
  id: string;
  userId: string;
  platform: string;
  username: string | null;
  platformUserId?: string | null;
  disconnectedAt: Date | null;
  campaignId: string | null;
  /**
   * The joined Campaign row, or null when `campaignId` is null. Keeping both
   * columns is the point: Prisma cannot traverse a NULL to-one relation, so a
   * `{ campaign: {...} }` filter NEVER matches a row whose FK is null — the
   * exact semantics that made #1155's `{ campaign: { brandId: null } }` clause
   * silently drop every unattached account.
   */
  campaign: { id?: string; name?: string; brandId: string | null } | null;
}

/** One fixture PlatformPost row, keyed to a {@link LensAccount} by id. */
export interface LensPost {
  id: string;
  platformPostId: string;
  connectedAccountId: string;
  platform: string;
  viewCount: number;
  likeCount?: number;
  commentCount?: number;
  mediaUrl: string | null;
  permalinkUrl?: string | null;
  caption?: string | null;
  postedAt: Date;
  markedIrrelevantAt: Date | null;
  excludeFromEarnings?: boolean;
  unifiedVideoId: string | null;
}

/** True when `value` satisfies the Prisma scalar filter `filter`. */
function matchScalar(value: unknown, filter: unknown): boolean {
  if (filter === null) return value === null;
  if (
    typeof filter === "string" ||
    typeof filter === "number" ||
    typeof filter === "boolean"
  ) {
    return value === filter;
  }
  if (filter instanceof Date) {
    return value instanceof Date && value.getTime() === filter.getTime();
  }
  if (filter && typeof filter === "object") {
    for (const [op, operand] of Object.entries(
      filter as Record<string, unknown>,
    )) {
      switch (op) {
        case "in":
          if (!(operand as unknown[]).includes(value)) return false;
          break;
        case "notIn":
          if ((operand as unknown[]).includes(value)) return false;
          break;
        case "not":
          if (matchScalar(value, operand)) return false;
          break;
        case "equals":
          if (!matchScalar(value, operand)) return false;
          break;
        case "gte":
          if (!(value instanceof Date) || value < (operand as Date)) return false;
          break;
        case "lt":
          if (!(value instanceof Date) || value >= (operand as Date)) return false;
          break;
        case "lte":
          if (!(value instanceof Date) || value > (operand as Date)) return false;
          break;
        default:
          throw new Error(
            `account-where-eval: scalar operator "${op}" is not modelled — teach the evaluator instead of ignoring it.`,
          );
      }
    }
    return true;
  }
  if (filter === undefined) return true;
  throw new Error(
    `account-where-eval: unsupported scalar filter ${JSON.stringify(filter)}`,
  );
}

/**
 * Evaluate a `Prisma.ConnectedAccountWhereInput` against one fixture account.
 * Throws on any predicate key the evaluator does not model.
 */
export function accountMatches(acc: LensAccount, where: unknown): boolean {
  if (where == null) return true;
  for (const [key, filter] of Object.entries(where as Record<string, unknown>)) {
    if (filter === undefined) continue;
    switch (key) {
      case "OR":
        if (!(filter as unknown[]).some((c) => accountMatches(acc, c))) {
          return false;
        }
        break;
      case "AND":
        if (!(filter as unknown[]).every((c) => accountMatches(acc, c))) {
          return false;
        }
        break;
      case "NOT":
        if (accountMatches(acc, filter)) return false;
        break;
      case "id":
        if (!matchScalar(acc.id, filter)) return false;
        break;
      case "userId":
        if (!matchScalar(acc.userId, filter)) return false;
        break;
      case "platform":
        if (!matchScalar(acc.platform, filter)) return false;
        break;
      case "disconnectedAt":
        if (!matchScalar(acc.disconnectedAt, filter)) return false;
        break;
      case "campaignId":
        if (!matchScalar(acc.campaignId, filter)) return false;
        break;
      case "campaign": {
        // A relation filter can never match a NULL FK (see LensAccount.campaign).
        if (acc.campaign == null) return false;
        for (const [col, colFilter] of Object.entries(
          filter as Record<string, unknown>,
        )) {
          if (col !== "brandId" && col !== "id" && col !== "archivedAt") {
            throw new Error(
              `account-where-eval: campaign column "${col}" is not modelled.`,
            );
          }
          const value = (acc.campaign as Record<string, unknown>)[col] ?? null;
          if (!matchScalar(value, colFilter)) return false;
        }
        break;
      }
      default:
        throw new Error(
          `account-where-eval: ConnectedAccount predicate "${key}" is not modelled — ` +
            `a silently-ignored clause is precisely the bug this evaluator guards against.`,
        );
    }
  }
  return true;
}

/** The accounts a lens `where` actually selects, in fixture order. */
export function selectAccounts(
  universe: readonly LensAccount[],
  where: unknown,
): LensAccount[] {
  return universe.filter((a) => accountMatches(a, where));
}

/**
 * Evaluate a `PlatformPostWhereInput` (the subset these routes build) against
 * the fixture post + account universe, and return the matching post ids sorted
 * so two lenses can be compared as sets.
 */
export function selectPostIds(
  accounts: readonly LensAccount[],
  posts: readonly LensPost[],
  where: unknown,
): string[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out: string[] = [];
  for (const p of posts) {
    const acc = byId.get(p.connectedAccountId);
    if (!acc) continue;
    if (postMatches(acc, p, where)) out.push(p.id);
  }
  return out.sort();
}

function postMatches(
  acc: LensAccount,
  post: LensPost,
  where: unknown,
): boolean {
  if (where == null) return true;
  for (const [key, filter] of Object.entries(where as Record<string, unknown>)) {
    if (filter === undefined) continue;
    switch (key) {
      case "connectedAccount":
        if (!accountMatches(acc, filter)) return false;
        break;
      case "OR":
        if (!(filter as unknown[]).some((c) => postMatches(acc, post, c))) {
          return false;
        }
        break;
      case "AND":
        if (!(filter as unknown[]).every((c) => postMatches(acc, post, c))) {
          return false;
        }
        break;
      case "connectedAccountId":
        if (!matchScalar(post.connectedAccountId, filter)) return false;
        break;
      case "permalinkUrl":
        if (!matchScalar(post.permalinkUrl ?? null, filter)) return false;
        break;
      case "markedIrrelevantAt":
        if (!matchScalar(post.markedIrrelevantAt, filter)) return false;
        break;
      case "postedAt":
        if (!matchScalar(post.postedAt, filter)) return false;
        break;
      case "platform":
        if (!matchScalar(post.platform, filter)) return false;
        break;
      case "excludeFromEarnings":
        if (!matchScalar(post.excludeFromEarnings ?? false, filter)) return false;
        break;
      case "unifiedVideoLink": {
        const f = filter as Record<string, unknown>;
        if ("isNot" in f && f.isNot === null) {
          if (post.unifiedVideoId == null) return false;
          break;
        }
        if ("is" in f && f.is === null) {
          if (post.unifiedVideoId != null) return false;
          break;
        }
        if ("unifiedVideoId" in f) {
          if (!matchScalar(post.unifiedVideoId, f.unifiedVideoId)) return false;
          break;
        }
        throw new Error(
          `account-where-eval: unifiedVideoLink filter ${JSON.stringify(filter)} is not modelled.`,
        );
      }
      default:
        throw new Error(
          `account-where-eval: PlatformPost predicate "${key}" is not modelled.`,
        );
    }
  }
  return true;
}
