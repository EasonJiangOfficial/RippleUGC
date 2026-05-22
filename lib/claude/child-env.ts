/**
 * Build the env object passed to a spawned `claude` CLI process.
 *
 * The Claude Code SDK's auth resolver inspects `ANTHROPIC_API_KEY` first. To
 * force OAuth/subscription auth we DELETE the key from the child env (so the
 * variable is absent, not empty) — that way the SDK falls through to
 * `CLAUDE_CODE_OAUTH_TOKEN`. To use the metered API, we keep the inherited
 * value — but ONLY if it's a non-empty, non-whitespace string, since an
 * empty/whitespace value can confuse downstream auth resolution.
 *
 * NOTE: An earlier version of this docstring (and the worker comments)
 * attributed the error `"Resolved credential object is not valid"` to the
 * Claude Code SDK. That was incorrect — that exact string is thrown by the
 * AWS SDK (`@smithy/signature-v4`'s `validateResolvedCredentials`) when the
 * AWS_* env vars are missing, and it surfaces from `lib/storage.ts` during
 * S3 presigning in `buildBrief()` long before any Claude CLI is spawned.
 *
 * @param sourceEnv  Base env to inherit from (typically `process.env`).
 * @param apiFallbackOn  When true, allow a non-empty inherited
 *                       `ANTHROPIC_API_KEY` to pass through. When false (or
 *                       when the inherited value is empty/whitespace), strip
 *                       it entirely so the SDK falls through to
 *                       `CLAUDE_CODE_OAUTH_TOKEN`.
 * @returns A new env object — never mutates `sourceEnv`.
 */
export function buildClaudeChildEnv(
  sourceEnv: NodeJS.ProcessEnv,
  apiFallbackOn: boolean,
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { ...sourceEnv };
  const inherited = childEnv.ANTHROPIC_API_KEY;
  const hasUsableKey =
    typeof inherited === "string" && inherited.trim().length > 0;
  if (!apiFallbackOn || !hasUsableKey) {
    delete childEnv.ANTHROPIC_API_KEY;
  }
  return childEnv;
}
