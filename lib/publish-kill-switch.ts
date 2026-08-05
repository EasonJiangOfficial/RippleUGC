/**
 * Real-publish kill switch — the stop button between this process and the
 * creators' actual social accounts.
 *
 * WHY THIS EXISTS: a developer machine can now hold a full clone of the
 * production database, including 447 ConnectedAccount rows whose OAuth tokens
 * decrypt with the real ENCRYPTION_KEY. Without a switch, any publish action
 * clicked on localhost posts to the real Instagram / TikTok / YouTube /
 * Facebook accounts — indistinguishably from production, because as far as the
 * platform APIs are concerned it IS production. Scheduled posting is safe by
 * accident (the worker only runs on Railway), but "safe by accident" is not a
 * guardrail; anything reachable from the UI publishes for real.
 *
 * SEMANTICS (`ALLOW_REAL_PUBLISH`):
 *   - "true"   → allowed everywhere. The explicit opt-in for deliberately
 *                exercising a real post from a dev box.
 *   - "false"  → blocked everywhere, INCLUDING production. This is the
 *                production stop button: set it and redeploy to halt all
 *                outbound publishing without reverting code.
 *   - unset    → allowed in production, blocked everywhere else. The default
 *                is what makes a fresh dev environment safe with no setup.
 *
 * Read at CALL TIME, never captured at module load: a module-load constant
 * cannot be flipped by a test, and worse, it silently freezes whatever the env
 * happened to be when the first import ran.
 *
 * ⚠️ Preview deployments run with NODE_ENV=production, so they are "allowed" by
 * default here. That matches the behaviour that existed before this switch —
 * it is not a regression — but if previews should ever be muted, set
 * ALLOW_REAL_PUBLISH=false on that environment specifically.
 */

/** Thrown instead of contacting a platform when publishing is switched off. */
export class RealPublishDisabledError extends Error {
  readonly code = "REAL_PUBLISH_DISABLED";

  constructor(context: string) {
    super(
      `Real publishing is disabled in this environment (${context}). ` +
        `No post was sent to the platform. Set ALLOW_REAL_PUBLISH=true to ` +
        `permit real posts from here.`,
    );
    this.name = "RealPublishDisabledError";
  }
}

/** Whether outbound posts to real social platforms are permitted right now. */
export function realPublishAllowed(): boolean {
  const flag = process.env.ALLOW_REAL_PUBLISH;
  if (flag === "true") return true;
  if (flag === "false") return false;
  return process.env.NODE_ENV === "production";
}

/**
 * Fail-closed gate called at every edge that creates a post on a real
 * platform. `context` names the edge so a blocked attempt is traceable to the
 * code path that tried it.
 */
export function assertRealPublishAllowed(context: string): void {
  if (!realPublishAllowed()) {
    throw new RealPublishDisabledError(context);
  }
}
