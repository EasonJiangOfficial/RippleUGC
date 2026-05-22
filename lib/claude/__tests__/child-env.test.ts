/**
 * Regression tests for the Claude CLI child-env builder.
 *
 * Background — the bug this guards against:
 *   Both `worker/portfolio.ts` and `worker/inspiration-ask.ts` previously
 *   spawned the `claude` CLI with `ANTHROPIC_API_KEY: ""` in its env when
 *   subscription auth was wanted. Claude Code's SDK auth resolver inspects
 *   `ANTHROPIC_API_KEY` first and treats it as "set" even when the value is
 *   an empty string, "resolves" the empty string as the credential, then
 *   fails fast with `"Resolved credential object is not valid"`. The OAuth
 *   subscription token (`CLAUDE_CODE_OAUTH_TOKEN`) was never reached.
 *
 *   Fix: delete the key from the spawned env (so the variable is absent, not
 *   empty) when fallback is off. Tests below pin the exact contract:
 *     apiFallbackOn === false  →  childEnv has NO ANTHROPIC_API_KEY property.
 *     apiFallbackOn === true   →  childEnv preserves it from the source env.
 */
import { describe, it, expect } from "vitest";
import { buildClaudeChildEnv } from "../child-env";

// Helper: construct a `NodeJS.ProcessEnv`-shaped value from a plain record
// without tripping the `NODE_ENV` required-property augmentation. Tests only
// care about a few specific keys, so a cast is the right tool here.
const env = (
  o: Record<string, string | undefined>,
): NodeJS.ProcessEnv => o as NodeJS.ProcessEnv;

describe("buildClaudeChildEnv", () => {
  it("STRIPS ANTHROPIC_API_KEY entirely when apiFallbackOn is false", () => {
    const source = env({
      ANTHROPIC_API_KEY: "sk-ant-real-key",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
      PATH: "/usr/bin",
    });

    const childEnv = buildClaudeChildEnv(source, false);

    // The key must be ABSENT, not present-with-empty-string. The Claude SDK
    // treats `""` as "set" and resolves the empty string as a credential.
    expect("ANTHROPIC_API_KEY" in childEnv).toBe(false);
    expect(Object.keys(childEnv)).not.toContain("ANTHROPIC_API_KEY");
    expect(childEnv.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("preserves ANTHROPIC_API_KEY pass-through when apiFallbackOn is true", () => {
    const source = env({
      ANTHROPIC_API_KEY: "sk-ant-real-key",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
      PATH: "/usr/bin",
    });

    const childEnv = buildClaudeChildEnv(source, true);

    expect("ANTHROPIC_API_KEY" in childEnv).toBe(true);
    expect(childEnv.ANTHROPIC_API_KEY).toBe("sk-ant-real-key");
  });

  it("keeps the OAuth token and other env vars regardless of apiFallbackOn", () => {
    const source = env({
      ANTHROPIC_API_KEY: "sk-ant-real-key",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
      PATH: "/usr/bin",
      DATABASE_URL: "postgres://example",
    });

    for (const apiFallbackOn of [false, true] as const) {
      const childEnv = buildClaudeChildEnv(source, apiFallbackOn);
      expect(childEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-token");
      expect(childEnv.PATH).toBe("/usr/bin");
      expect(childEnv.DATABASE_URL).toBe("postgres://example");
    }
  });

  it("does NOT mutate the source env object (immutability contract)", () => {
    const source = env({
      ANTHROPIC_API_KEY: "sk-ant-real-key",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
    });
    const snapshot = { ...source };

    buildClaudeChildEnv(source, false);
    buildClaudeChildEnv(source, true);

    expect(source).toEqual(snapshot);
    expect(source.ANTHROPIC_API_KEY).toBe("sk-ant-real-key");
  });

  it("returns a child env with no ANTHROPIC_API_KEY when source has none either", () => {
    // Mirrors the Railway production env: only CLAUDE_CODE_OAUTH_TOKEN set.
    const source = env({
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
      PATH: "/usr/bin",
    });

    const childEnv = buildClaudeChildEnv(source, false);

    expect("ANTHROPIC_API_KEY" in childEnv).toBe(false);
    expect(childEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-token");
  });

  it("STRIPS an empty-string ANTHROPIC_API_KEY even when apiFallbackOn is true", () => {
    // Defensive: if fallback is enabled but the inherited key is `""` we'd
    // hit the exact same SDK failure (`"Resolved credential object is not
    // valid"`) — strip it so the SDK falls through to the OAuth token.
    const source = env({
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
    });

    const childEnv = buildClaudeChildEnv(source, true);

    expect("ANTHROPIC_API_KEY" in childEnv).toBe(false);
    expect(childEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-token");
  });

  it("STRIPS a whitespace-only ANTHROPIC_API_KEY when apiFallbackOn is true", () => {
    const source = env({
      ANTHROPIC_API_KEY: "   \t\n",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
    });

    const childEnv = buildClaudeChildEnv(source, true);

    expect("ANTHROPIC_API_KEY" in childEnv).toBe(false);
  });

  it("never emits an empty-string ANTHROPIC_API_KEY (regression: the bug itself)", () => {
    // The original bug: env had `ANTHROPIC_API_KEY: ""` — present but empty.
    // The SDK resolved that empty string as a credential and rejected it.
    const source = env({
      ANTHROPIC_API_KEY: "sk-leaked",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
    });

    const childEnv = buildClaudeChildEnv(source, false);

    // Critical: not just `=== ""`, the key must not exist at all.
    expect(childEnv.ANTHROPIC_API_KEY).not.toBe("");
    expect(childEnv.ANTHROPIC_API_KEY).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(childEnv, "ANTHROPIC_API_KEY"))
      .toBe(false);
  });
});
