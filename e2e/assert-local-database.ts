/**
 * Refuse to run the E2E harness against anything but a LOCAL database.
 *
 * ⛔ WHY THIS EXISTS, AND WHY IT IS NOT OPTIONAL.
 *
 * `globalSetup` WRITES: `prisma.user.upsert` and `prisma.campaign.create`. That
 * was harmless while a worktree had no `.env.local` at all, because the run died
 * with "Environment variable not found: DATABASE_URL" and touched nothing.
 *
 * `envLocalPath()` then made the harness resolve `.env.local` through
 * `git rev-parse --git-common-dir`, which points at the MAIN checkout — whose
 * `DATABASE_URL` is the PRODUCTION Supabase pooler, holding real paying
 * customers. The failure mode inverted: instead of refusing to run, a stray
 * `npx playwright test` from any worktree would seed rows into the live
 * customer database.
 *
 * Finding a usable database is not the same as finding a SAFE one. This module
 * closes that gap by asserting the target is local before any write happens.
 *
 * FAILS CLOSED on purpose. An unparseable or absent URL is refused, not waved
 * through: the whole point is that "I could not tell" must never mean "proceed
 * against production".
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0", "host.docker.internal"]);

/** The host a Postgres URL points at, or null when it cannot be determined. */
export function databaseHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

export function isLocalDatabase(url: string | undefined): boolean {
  const host = databaseHost(url);
  return host !== null && LOCAL_HOSTS.has(host);
}

/**
 * Throw unless `DATABASE_URL` is local. Call BEFORE constructing a client that
 * writes.
 */
export function assertLocalDatabase(url: string | undefined = process.env.DATABASE_URL): void {
  if (isLocalDatabase(url)) return;

  const host = databaseHost(url);
  throw new Error(
    [
      "E2E refused to start: DATABASE_URL is not a local database.",
      host ? `  Resolved host: ${host}` : "  DATABASE_URL is missing or unparseable.",
      "",
      "  The E2E global setup CREATES a user and a campaign. Running it against a",
      "  remote database writes into real data. Point DATABASE_URL at a local",
      "  Postgres before running Playwright.",
      "",
      "  If this fired from inside a git worktree, it is working as intended:",
      "  a worktree has no .env.local of its own, so the harness falls back to the",
      "  main checkout's, and that one points at production.",
    ].join("\n"),
  );
}
