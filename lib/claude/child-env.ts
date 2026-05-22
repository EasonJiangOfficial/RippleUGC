/**
 * Build the env object passed to a spawned `claude` CLI process.
 *
 * The Claude Code SDK's auth resolver inspects `ANTHROPIC_API_KEY` first and
 * treats the variable as "set" even when its value is an empty string —
 * resolving the empty string as a credential and then rejecting it with
 * `"Resolved credential object is not valid"`. The OAuth subscription token
 * (`CLAUDE_CODE_OAUTH_TOKEN`) is never reached in that case.
 *
 * To force OAuth/subscription auth we must DELETE the key from the child env
 * (so the variable is absent, not empty). To use the metered API, we keep the
 * inherited value — but ONLY if it's a non-empty, non-whitespace string,
 * since an empty/whitespace value would trigger the exact same SDK failure.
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
