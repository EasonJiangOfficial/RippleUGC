/**
 * LOOPBACK-ONLY DATABASE RAIL for developer seed scripts.
 *
 * Sibling of `integration/db.ts`'s `assertSafeTestDatabaseUrl`, and it exists
 * because that one cannot be reused here: it ALSO demands the database name
 * contain "test", which the developer's local database (`ripplev2`) does not.
 * Relaxing that guard would weaken the integration suite's tripwire, so the
 * seed rail is its own function with its own, narrower contract:
 *
 *   the host must be loopback — `localhost`, `127.0.0.1`, `::1`, `0.0.0.0`.
 *
 * That is the ONLY gate, and it is deliberately stricter than the integration
 * one in the dimension that matters: no docker service names (`postgres`,
 * `db`), because a seed script runs on a developer's machine where those could
 * resolve anywhere. `.env.local` in the repo root holds a REAL production
 * DATABASE_URL, so a seed run that picked up the ambient value must die before
 * it writes a single row. Fail-closed is the only safe default.
 *
 * The returned host is safe to print (it is loopback by construction); the URL
 * itself never is — it carries credentials.
 */

/** Hosts that are unmistakably this machine. Nothing else is accepted. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

/**
 * Throw unless `url` is a valid database URL pointing at loopback.
 * Returns the safe-to-print `host:port/dbname` on success.
 */
export function assertLoopbackDatabaseUrl(url: string | undefined): string {
  const raw = (url ?? "").trim();
  if (raw === "") {
    throw new Error("REFUSING: DATABASE_URL is empty — refusing to seed.");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("REFUSING: DATABASE_URL is not a valid URL — refusing to seed.");
  }
  // `new URL` wraps an IPv6 literal in brackets; compare the bare address.
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `REFUSING: DATABASE_URL host "${host}" is not loopback. ` +
        "Seed scripts only ever run against the local development database.",
    );
  }
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  return `${host}${parsed.port ? `:${parsed.port}` : ""}/${dbName}`;
}
