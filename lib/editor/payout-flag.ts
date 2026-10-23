/**
 * lib/editor/payout-flag.ts — THE EDITOR-PAYOUT MASTER SWITCH. FAILS CLOSED.
 *
 * Owner spec Q13, verbatim on build order: "ship the job/claim/delivery flow
 * FIRST with earnings merely RECORDED, and put the actual money movement behind
 * a flag that is OFF until the owner turns it on. Do not couple the two."
 *
 * This is that flag. It is a single environment variable, `EDITOR_PAYOUT_ENABLED`,
 * and it is DISABLED unless the variable is present and explicitly affirmative.
 * Absent ⇒ disabled. Blank ⇒ disabled. Whitespace ⇒ disabled. Anything not in
 * the small affirmative set ⇒ disabled. There is no default-on path and no
 * "unset means inherit".
 *
 * ═══ ⚠️ THIS FAILS CLOSED. THE ESCROW SWITCH FAILS OPEN. DO NOT "HARMONISE". ══
 * A future reader WILL find `lib/escrow/kill-switch.ts` failing OPEN (keep
 * paying, alert CRITICAL) and be tempted to make this consistent with it. That
 * would be a serious mistake, and the asymmetry is the same one
 * `lib/credits/kill-switch.ts` already documents from the other side:
 *
 *   • The escrow brake guards an ESTABLISHED, RUNNING payout flow. Its failure
 *     mode — freezing every creator payout platform-wide because Postgres
 *     blinked — is worse than letting a send through, and every actual
 *     correctness gate in that path (duplicate-ledger refusal, atomic claim,
 *     reservation headroom, destination digest) already fails closed on its own.
 *     So it fails open on purpose.
 *
 *   • This flag guards a payout rail that HAS NEVER PAID ANYONE and that the
 *     owner has not authorised to run. The failure modes are not symmetric:
 *       - refuse when we should not have  → an editor is paid late. Visible,
 *         logged, fully recoverable by running the payout again.
 *       - allow when we should not have   → Ripple's own money leaves the
 *         building to a contractor, at a rate the owner has not confirmed
 *         (spec Q16: "the actual rate is still underdetermined"), with no 1099
 *         handling decided. Irreversible; a Wise transfer cannot be un-sent.
 *     Uncertainty must therefore resolve to REFUSE.
 *
 * Concretely: an unset variable in a brand-new environment, a typo, a
 * half-migrated config, or a process that cannot read its own environment all
 * mean "do not pay". None of them mean "pay".
 *
 * ═══ WHY AN ENV VAR AND NOT A CODE CONSTANT ════════════════════════════════
 * `EDITOR_PAYOUTS_ENABLED` in `lib/editor/earnings.ts` is a hard-coded `false`
 * so the ACCRUAL module provably has no money capability. This flag is a
 * different job: it is the owner's own on-switch, and requiring a deploy to
 * turn payouts on (or, far more importantly, OFF) would make the emergency stop
 * slower than the incident. Both gates exist; neither replaces the other.
 *
 * Pure and env-only — no Prisma, no network, no imports. Safe for the Railway
 * worker and trivially testable by mutating a plain object.
 */

/** The one variable. Named in every error the payout path emits. */
export const EDITOR_PAYOUT_FLAG_ENV_VAR = "EDITOR_PAYOUT_ENABLED";

/**
 * The ONLY accepted affirmative values, compared case-insensitively after
 * trimming. Deliberately a short allow-list rather than "anything truthy":
 * under a truthy test the string "false" — which is exactly what a
 * misconfigured deployment sets when someone means to turn payouts OFF — would
 * ENABLE payouts. That specific inversion is the reason this is a set.
 */
const AFFIRMATIVE = new Set(["1", "true", "yes", "on", "enabled"]);

export type PayoutEnv = Record<string, string | undefined>;

/**
 * Is editor payout money movement authorised RIGHT NOW?
 *
 * Read fresh at every call — never cached in a module-scope boolean. Caching
 * would mean turning the switch OFF during an incident requires a restart of
 * every process, which is precisely when a restart is hardest.
 *
 * @param env injected only so tests can drive it; production reads `process.env`.
 */
export function isEditorPayoutEnabled(env: PayoutEnv = process.env): boolean {
  const raw = env[EDITOR_PAYOUT_FLAG_ENV_VAR];
  // Absent, or not even a string (a polluted env object) ⇒ disabled.
  if (typeof raw !== "string") return false;
  const normalised = raw.trim().toLowerCase();
  // Blank / whitespace-only ⇒ disabled. This is the shape a half-finished
  // deployment actually produces (`EDITOR_PAYOUT_ENABLED=`), and treating an
  // empty string as "set, therefore on" is the classic version of this bug.
  if (normalised.length === 0) return false;
  return AFFIRMATIVE.has(normalised);
}

/**
 * Human-readable reason a send was refused, for logs and admin surfaces.
 * Returns `null` when payouts ARE enabled.
 */
export function editorPayoutDisabledReason(
  env: PayoutEnv = process.env,
): string | null {
  if (isEditorPayoutEnabled(env)) return null;
  const raw = env[EDITOR_PAYOUT_FLAG_ENV_VAR];
  const state =
    typeof raw !== "string"
      ? "is not set"
      : raw.trim().length === 0
        ? "is set but blank"
        : `is set to "${raw}", which is not an affirmative value`;
  return (
    `Editor payouts are DISABLED: ${EDITOR_PAYOUT_FLAG_ENV_VAR} ${state}. ` +
    `This flag fails CLOSED by design (owner spec Q13 — money movement stays ` +
    `off until the owner turns it on), so no money has moved and the earning ` +
    `remains RECORDED. Set ${EDITOR_PAYOUT_FLAG_ENV_VAR} to one of ` +
    `${[...AFFIRMATIVE].join(", ")} to enable.`
  );
}
