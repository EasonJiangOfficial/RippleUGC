/**
 * Regression tests for the Claude CLI child-env builder.
 *
 * Background:
 *   `worker/portfolio.ts` and `worker/inspiration-ask.ts` spawn the `claude`
 *   CLI for headless skill execution. They want subscription auth via
 *   `CLAUDE_CODE_OAUTH_TOKEN`, so `ANTHROPIC_API_KEY` must be ABSENT from
 *   the child env — not present-but-empty — to make the SDK fall through.
 *
 *   Tests pin the exact contract:
 *     apiFallbackOn === false  →  childEnv has NO ANTHROPIC_API_KEY property.
 *     apiFallbackOn === true   →  childEnv preserves it from the source env
 *                                  (only if non-empty / non-whitespace).
 *
 *   Historical note: the `"Resolved credential object is not valid"` error
 *   string was once attributed to this code path. It actually originates
 *   from the AWS SDK (`@smithy/signature-v4`) in `lib/storage.ts` when AWS
 *   credentials are missing — covered by
 *   `lib/__tests__/storage-aws-credentials.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { buildClaudeChildEnv, buildInspirationAskChildEnv } from "../child-env";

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
    // Defensive: an empty/whitespace inherited key would confuse downstream
    // auth resolution — strip it so the SDK falls through to the OAuth token.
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

describe("buildInspirationAskChildEnv (2026-07-23 — Research Agent metered billing isolation)", () => {
  it("configured: sets ANTHROPIC_API_KEY to the research-agent key and UNSETS CLAUDE_CODE_OAUTH_TOKEN", () => {
    const source = env({
      RESEARCH_AGENT_ANTHROPIC_API_KEY: "sk-ant-research-agent",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
      ANTHROPIC_API_KEY: undefined,
      PATH: "/usr/bin",
    });

    const childEnv = buildInspirationAskChildEnv(source);

    expect(childEnv.ANTHROPIC_API_KEY).toBe("sk-ant-research-agent");
    expect("CLAUDE_CODE_OAUTH_TOKEN" in childEnv).toBe(false);
    // Unrelated vars still pass through.
    expect(childEnv.PATH).toBe("/usr/bin");
  });

  it("configured: strips a pre-existing ANTHROPIC_API_KEY in favor of the research-agent key", () => {
    const source = env({
      RESEARCH_AGENT_ANTHROPIC_API_KEY: "sk-ant-research-agent",
      ANTHROPIC_API_KEY: "sk-ant-some-other-key",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
    });

    const childEnv = buildInspirationAskChildEnv(source);

    expect(childEnv.ANTHROPIC_API_KEY).toBe("sk-ant-research-agent");
  });

  it("configured: does NOT mutate the source env object (immutability contract)", () => {
    const source = env({
      RESEARCH_AGENT_ANTHROPIC_API_KEY: "sk-ant-research-agent",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
    });
    const snapshot = { ...source };

    buildInspirationAskChildEnv(source);

    expect(source).toEqual(snapshot);
    expect(source.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-token");
  });

  it("fallback: unset RESEARCH_AGENT_ANTHROPIC_API_KEY keeps the unchanged subscription-auth behavior", () => {
    const source = env({
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
      ANTHROPIC_API_KEY: "sk-ant-leftover",
      PATH: "/usr/bin",
    });

    const childEnv = buildInspirationAskChildEnv(source);

    // Identical contract to buildClaudeChildEnv(source, false): API key
    // stripped, OAuth token (subscription auth) preserved.
    expect("ANTHROPIC_API_KEY" in childEnv).toBe(false);
    expect(childEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-token");
    expect(childEnv.PATH).toBe("/usr/bin");
  });

  it("fallback: an empty/whitespace-only RESEARCH_AGENT_ANTHROPIC_API_KEY is treated as unset", () => {
    for (const value of ["", "   \t\n"]) {
      const source = env({
        RESEARCH_AGENT_ANTHROPIC_API_KEY: value,
        CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
      });
      const childEnv = buildInspirationAskChildEnv(source);
      expect("ANTHROPIC_API_KEY" in childEnv).toBe(false);
      expect(childEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-token");
    }
  });

  it("does not affect buildClaudeChildEnv's own behavior (portfolio generation stays on subscription auth)", () => {
    const source = env({
      RESEARCH_AGENT_ANTHROPIC_API_KEY: "sk-ant-research-agent",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
      ANTHROPIC_API_KEY: "sk-ant-portfolio-key",
    });

    // Simulates worker/portfolio.ts's own call — must be completely
    // unaffected by RESEARCH_AGENT_ANTHROPIC_API_KEY being set.
    const portfolioChildEnv = buildClaudeChildEnv(source, false);
    expect("ANTHROPIC_API_KEY" in portfolioChildEnv).toBe(false);
    expect(portfolioChildEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-token");
  });
});
