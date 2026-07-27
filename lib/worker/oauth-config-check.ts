/**
 * Worker boot-time OAuth credential check — "which of MY subsystems are dead
 * because this service is missing a client credential?"
 *
 * ## Why this is not just a Drive check
 *
 * The first version of this check (#1090) only knew about Drive, so its boot
 * message said the impact was "the drive-watch poll and/or the
 * drive-token-refresh cron". That was WRONG in a way that actively misleads:
 * `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` also gate every YouTube token
 * refresh in lib/token-refresh.ts — the nightly cron, the publish path's
 * expired-token retry, and payday view-refresh. An operator reading
 * "drive-watch poll and/or drive-token-refresh cron" would reasonably conclude
 * YouTube was unaffected and leave those refreshes rotting.
 *
 * So the mapping lives here, in ONE table, keyed by the role that actually
 * registers each subsystem — and it covers TikTok's credentials too, which had
 * the identical `process.env.TIKTOK_CLIENT_KEY!` pattern.
 *
 * Pure and side-effect-free (reads `process.env`, writes nothing, logs
 * nothing) so it is unit-testable — `worker/index.ts` cannot be imported in a
 * test, it has cron/BullMQ/Redis side effects at module load.
 */
import type { WorkerRole } from "@/lib/worker/roles";
import { missingOAuthEnvVars } from "@/lib/oauth/credential-guard";

/**
 * A group of credentials that live or die together, and what each active role
 * loses when they are absent.
 *
 * Keep `subsystems` honest: every entry must name a real registration in
 * `worker/index.ts` gated on that role. An over-broad list is as misleading as
 * the Drive-only one this replaces.
 */
interface CredentialGroup {
  /** Label used in the boot message. */
  readonly label: string;
  readonly vars: readonly string[];
  readonly subsystems: ReadonlyArray<{
    readonly role: WorkerRole;
    readonly description: string;
  }>;
}

const CREDENTIAL_GROUPS: readonly CredentialGroup[] = [
  {
    label: "Google",
    vars: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    subsystems: [
      {
        role: "scrape",
        description: "the Google Drive watch poll (Drive auto-import)",
      },
      {
        role: "housekeeping",
        description: "the proactive drive-token-refresh cron",
      },
      {
        role: "housekeeping",
        description:
          "the nightly 02:00 token-refresh cron's YouTube account refreshes",
      },
      {
        role: "housekeeping",
        description: "payday view-refresh's YouTube token refresh",
      },
      {
        role: "publish",
        description:
          "the publish path's expired-YouTube-token refresh (posts fail to go out)",
      },
    ],
  },
  {
    label: "TikTok",
    vars: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
    subsystems: [
      {
        role: "housekeeping",
        description:
          "the nightly 02:00 token-refresh cron's TikTok account refreshes",
      },
      {
        role: "housekeeping",
        description: "payday view-refresh's TikTok token refresh",
      },
      {
        role: "publish",
        description:
          "the publish path's expired-TikTok-token refresh (posts fail to go out)",
      },
    ],
  },
];

export interface OAuthConfigGap {
  /** Credential group label, e.g. "Google". */
  readonly label: string;
  /** Env var names that are missing/blank, in declaration order. */
  readonly missing: string[];
  /** Everything this service can no longer do, given its ACTIVE roles. */
  readonly brokenSubsystems: string[];
}

/**
 * Every credential group that is (a) missing/blank on this process AND (b)
 * actually used by at least one ACTIVE role. Empty array = nothing to warn
 * about.
 *
 * Condition (b) matters: Inspiration-Scraper runs `scrape,enrich` and has no
 * TikTok credentials — correctly, since it never refreshes a social token. A
 * check that warned anyway would train operators to ignore this message.
 */
export function oauthConfigGaps(
  roles: ReadonlySet<WorkerRole>,
): OAuthConfigGap[] {
  const gaps: OAuthConfigGap[] = [];
  for (const group of CREDENTIAL_GROUPS) {
    const missing = missingOAuthEnvVars(group.vars);
    if (missing.length === 0) continue;
    const brokenSubsystems = group.subsystems
      .filter((s) => roles.has(s.role))
      .map((s) => s.description);
    if (brokenSubsystems.length === 0) continue;
    gaps.push({ label: group.label, missing, brokenSubsystems });
  }
  return gaps;
}

/**
 * One-line-per-gap operator message. Names the vars, EVERY affected subsystem,
 * and who fixes it — never "and/or Drive".
 */
export function formatOAuthConfigGap(
  gap: OAuthConfigGap,
  roles: ReadonlySet<WorkerRole>,
): string {
  return (
    `[worker] STARTUP CONFIG WARNING: ${gap.missing.join(" and ")} ` +
    `missing/blank on this service (active roles: ${[...roles].join(",")}). ` +
    `Every ${gap.label} OAuth token refresh here fails with invalid_client ` +
    `until they are set. BROKEN on this service: ${gap.brokenSubsystems.join("; ")}. ` +
    "No user action is required and reconnecting accounts will NOT help; an " +
    "operator must set these env vars on this Railway service and redeploy."
  );
}
