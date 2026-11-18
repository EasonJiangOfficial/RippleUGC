/**
 * The `prisma.platformPost.groupBy` answer for `countSyncedPosts`
 * (lib/connected-account/synced-post-counts.ts), built from the account
 * fixtures a route test already feeds `connectedAccount.findMany`.
 *
 * A fixture says how many synced posts an account has with
 * `_count: { platformPosts: n }`. The routes used to read exactly that relation
 * count; they now count through a separate, bounded `groupBy` (2026-11-16
 * audit, finding R1). This answers that `groupBy` from the same fixture, so a
 * test keeps stating the number in one place. Like Postgres, it returns no row
 * for an account with no posts, and only the accounts the call asked for.
 *
 *   platformPost: { groupBy: syncedPostGroupBy(mockFindMany) }
 *
 * It answers from the MOST RECENT `connectedAccount.findMany` result that holds
 * an asked id, not blindly from the last call, so a route that later adds a
 * second account read (a different id set) cannot make it count the wrong
 * fixtures.
 */
type FindManyMock = { mock: { results: Array<{ value: unknown }> } };
type AccountFixture = { id: string; _count?: { platformPosts?: number } };

export function syncedPostGroupBy(accountFindMany: FindManyMock) {
  return async (args: { where: { connectedAccountId: { in: string[] } } }) => {
    const asked = new Set(args.where.connectedAccountId.in);
    let fixtures: AccountFixture[] = [];
    for (const result of [...accountFindMany.mock.results].reverse()) {
      const rows = ((await Promise.resolve(result.value).catch(() => [])) ?? []) as AccountFixture[];
      if (Array.isArray(rows) && rows.some((a) => asked.has(a.id))) {
        fixtures = rows;
        break;
      }
    }
    return fixtures
      .filter((a) => asked.has(a.id) && (a._count?.platformPosts ?? 0) > 0)
      .map((a) => ({ connectedAccountId: a.id, _count: { _all: a._count!.platformPosts! } }));
  };
}
