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

/** The database NAME a Postgres URL points at, or null. */
export function databaseName(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null;
  } catch {
    return null;
  }
}

/**
 * True inside the sealed V2 QA environment. Keyed off the TREE (a `.env.qa` at
 * the repo root), not only off QA_GUARD/QA_LANE: the hazard this rule exists
 * for is a hunter who exported a lane DATABASE_URL and FORGOT
 * `. scripts/qa/infra/env.sh`, and in that shell QA_GUARD is unset. Keying the
 * rail off the variable whose absence is the hazard left it switched off in
 * the only case that mattered — measured, `isLocalDatabase(".../ripplev2")`
 * came back `true` there. Still inert on v2/catchup and for the owner's own
 * runs, because neither has a `.env.qa`. See scripts/qa/guard/qa-worktree.ts.
 */
import { qaSealed } from "../scripts/qa/guard/qa-worktree";

export function isLocalDatabase(
  url: string | undefined,
  env: Record<string, string | undefined> = process.env,
  /** The checkout to judge. Only tests pass it: they need to assert the rule is
   *  INERT in a non-QA checkout, and since the rule is now keyed off the tree
   *  rather than off an env var, the tree is an input. */
  cwd: string = process.cwd(),
): boolean {
  const host = databaseHost(url);
  if (host === null || !LOCAL_HOSTS.has(host)) return false;
  // ⛔ Loopback is NOT enough in QA. The owner's `ripplev2` sits on the same
  // loopback host and port as every QA database, so the host check alone said
  // yes to it — and `e2e/global-setup.ts` then runs `user.upsert({plan:"PRO"})`
  // and `campaign.create`. A hunter who exported ANY loopback DATABASE_URL and
  // forgot the lane one would have seeded the owner's recording database.
  if (!qaSealed(env, cwd)) return true;
  return (databaseName(url) ?? "").includes("_qa");
}

/**
 * Throw unless `DATABASE_URL` is local. Call BEFORE constructing a client that
 * writes.
 */
export function assertLocalDatabase(
  url: string | undefined = process.env.DATABASE_URL,
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): void {
  if (isLocalDatabase(url, env, cwd)) return;

  const host = databaseHost(url);
  const name = databaseName(url);
  if (qaSealed(env, cwd) && host !== null && LOCAL_HOSTS.has(host)) {
    throw new Error(
      [
        `E2E refused to start: database "${name}" is loopback but is not a QA database.`,
        "",
        "  The sealed QA environment is loaded (QA_GUARD / QA_LANE is set), and in it a",
        "  QA database name must contain _qa. The owner's `ripplev2` is on the same",
        "  loopback host and port as every QA database, and this harness WRITES:",
        "  e2e/global-setup.ts upserts a PRO user and creates a campaign.",
        "",
        "  Point DATABASE_URL at your lane database:",
        "    . scripts/qa/infra/env.sh && scripts/qa/infra/createdb-lane.sh <lane>",
      ].join("\n"),
    );
  }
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
