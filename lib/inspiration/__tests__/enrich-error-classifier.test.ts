/**
 * Tests for lib/inspiration/enrich-error-classifier.ts (codex finding #9).
 *
 * The classifier decides whether an enrichVideo throw is permanently terminal
 * (flip `unEnrichable = true`) or transient (let the next tick retry). Tests
 * pin both the terminal patterns and the conservative default.
 */
import { describe, it, expect } from "vitest";
import { classifyEnrichError } from "../enrich-error-classifier";

describe("classifyEnrichError — terminal verdicts", () => {
  it("flags content-policy refusals as terminal", () => {
    const v = classifyEnrichError(new Error("OpenAI content_policy violation"));
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("content_policy_violation");
  });

  it("flags moderation refusals as terminal", () => {
    const v = classifyEnrichError(new Error("flagged by moderation pipeline"));
    expect(v.terminal).toBe(true);
  });

  it("flags 422 unprocessable entities as terminal", () => {
    const v = classifyEnrichError(new Error("Groq returned 422 unprocessable"));
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("unprocessable_entity");
  });

  it("flags 'unsupported media format' as terminal", () => {
    const v = classifyEnrichError(new Error("unsupported media format: webm-vp9"));
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("unsupported_format");
  });

  it("flags deleted/private media as terminal", () => {
    const v = classifyEnrichError(new Error("media unavailable: post deleted"));
    expect(v.terminal).toBe(true);
  });

  it("flags OpenAI quota exhaustion as terminal", () => {
    const v = classifyEnrichError(new Error("insufficient_quota — exceeded budget"));
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("quota_exhausted");
  });

  it("flags a 403 forbidden from a provider as terminal", () => {
    const v = classifyEnrichError(new Error("Provider returned 403 forbidden"));
    expect(v.terminal).toBe(true);
  });
});

describe("classifyEnrichError — transient verdicts", () => {
  it("does NOT mark 5xx transient errors terminal", () => {
    expect(classifyEnrichError(new Error("OpenAI 502 bad gateway")).terminal).toBe(false);
    expect(classifyEnrichError(new Error("503 service unavailable")).terminal).toBe(false);
  });

  it("does NOT mark timeouts terminal", () => {
    expect(classifyEnrichError(new Error("Request timeout after 60s")).terminal).toBe(false);
    expect(classifyEnrichError(new Error("operation timed out")).terminal).toBe(false);
  });

  it("does NOT mark rate-limit errors terminal", () => {
    expect(classifyEnrichError(new Error("rate limit exceeded (429)")).terminal).toBe(false);
    expect(classifyEnrichError(new Error("Too Many Requests")).terminal).toBe(false);
  });

  it("does NOT mark socket errors terminal", () => {
    expect(classifyEnrichError(new Error("ECONNRESET on upstream")).terminal).toBe(false);
    expect(classifyEnrichError(new Error("ETIMEDOUT")).terminal).toBe(false);
  });
});

describe("classifyEnrichError — conservative default", () => {
  it("ambiguous error stays transient (do not poison healthy rows)", () => {
    expect(classifyEnrichError(new Error("something broke")).terminal).toBe(false);
    expect(classifyEnrichError(new Error("")).terminal).toBe(false);
  });

  it("handles non-Error throws via String coercion", () => {
    expect(classifyEnrichError("plain string").terminal).toBe(false);
    expect(classifyEnrichError({ msg: "object" }).terminal).toBe(false);
  });
});

/**
 * TYPED-error guard (#66) — anti-strand hardening.
 *
 * A `dead` classification in the recovery core (#816) returns transcript:null and
 * lets enrichVideo proceed to the throwable persistScalars/persistEmbedding. A
 * TRANSIENT throw there reaches the worker catch → classifyEnrichError. If that
 * transient error's MESSAGE happens to contain a terminal substring (a 500 body
 * that says "video unavailable", a fetch failure to a ".../moderation" endpoint,
 * an AbortError mentioning "content_policy"), the message patterns — which check
 * TERMINAL first — would collapse it to `terminal:true` and permanently strand a
 * fully-recoverable row. The typed guard classifies by the error OBJECT SHAPE
 * (name / code / status / cause) FIRST, so a recognized transient TYPE is
 * retryable no matter what its message says.
 *
 * Helper: build an Error whose message is a terminal DECOY, then attach a typed
 * transient marker. If the guard is reverted, the decoy message wins and the
 * verdict flips to terminal — that is the mutation-smoke discriminator.
 */
function typedError(
  message: string,
  props: Record<string, unknown>,
): Error {
  return Object.assign(new Error(message), props);
}

describe("classifyEnrichError — typed transient guard wins over terminal message decoys (#66)", () => {
  it("typed 5xx status → retryable EVEN WHEN the message reads like a terminal 'dead' signal", () => {
    // A flaky upstream returns HTTP 500 with a body that mentions the post is
    // unavailable. Message-only, "video unavailable" matches the media_unavailable
    // (dead) terminal pattern. The typed 5xx status must override it.
    const v = classifyEnrichError(
      typedError("video unavailable: upstream said so", { status: 500 }),
    );
    expect(v.terminal).toBe(false);
  });

  it("typed 503 with a 'content_policy' decoy message → retryable", () => {
    const v = classifyEnrichError(
      typedError("content_policy moderation service is down", {
        statusCode: 503,
      }),
    );
    expect(v.terminal).toBe(false);
  });

  it("string-typed 5xx status ('502') → retryable despite a terminal decoy", () => {
    const v = classifyEnrichError(
      typedError("insufficient_quota mentioned in gateway body", {
        status: "502",
      }),
    );
    expect(v.terminal).toBe(false);
  });

  it("AbortError → retryable even when the message mentions a terminal reason", () => {
    const v = classifyEnrichError(
      typedError("aborted while calling the moderation endpoint", {
        name: "AbortError",
      }),
    );
    expect(v.terminal).toBe(false);
  });

  it("TimeoutError → retryable despite an 'unsupported media format' decoy", () => {
    const v = classifyEnrichError(
      typedError("timed out on unsupported media format check", {
        name: "TimeoutError",
      }),
    );
    expect(v.terminal).toBe(false);
  });

  it("network errno code (ECONNRESET) → retryable despite a 'content_policy' decoy", () => {
    const v = classifyEnrichError(
      typedError("content_policy fetch reset by peer", { code: "ECONNRESET" }),
    );
    expect(v.terminal).toBe(false);
  });

  it("network errno code (ENOTFOUND) → retryable despite a '422' decoy", () => {
    const v = classifyEnrichError(
      typedError("422 in the URL path but DNS actually failed", {
        code: "ENOTFOUND",
      }),
    );
    expect(v.terminal).toBe(false);
  });

  it("undici 'fetch failed' TypeError with a wrapped transient cause → retryable", () => {
    // Real undici shape: `TypeError: fetch failed` with the errno nested on
    // `.cause`. The message contains no transient substring, and a decoy terminal
    // substring on the outer message must not win.
    const outer = typedError("fetch failed: media unavailable", {});
    (outer as { cause?: unknown }).cause = { code: "ECONNREFUSED" };
    const v = classifyEnrichError(outer);
    expect(v.terminal).toBe(false);
  });

  it("undici cause carrying a 5xx status → retryable", () => {
    const outer = typedError("fetch failed", {});
    (outer as { cause?: unknown }).cause = { status: 504 };
    const v = classifyEnrichError(outer);
    expect(v.terminal).toBe(false);
  });

  it("does not infinite-loop on a self-referential cause chain", () => {
    const e = typedError("boom", {}) as Error & { cause?: unknown };
    e.cause = e;
    // Neither transient-typed nor a terminal message → conservative default.
    expect(classifyEnrichError(e).terminal).toBe(false);
  });
});

describe("classifyEnrichError — typed guard does NOT over-fire on genuine terminals (#66)", () => {
  it("typed 429 with 'insufficient_quota' stays TERMINAL (quota is a real dead-letter, not a rate-limit retry)", () => {
    // OpenAI surfaces genuine quota exhaustion as HTTP 429. 429 is deliberately
    // EXCLUDED from the typed guard so the message classification (quota → dead)
    // still wins. Reverting that exclusion would silently un-dead-letter a row
    // that will fail every retry today.
    const v = classifyEnrichError(
      typedError("insufficient_quota — exceeded budget", { status: 429 }),
    );
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("quota_exhausted");
  });

  it("typed 400 content_policy stays TERMINAL (4xx is not caught by the guard)", () => {
    const v = classifyEnrichError(
      typedError("OpenAI content_policy violation", { status: 400 }),
    );
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("content_policy_violation");
  });

  it("typed 403 forbidden stays TERMINAL (private/geo media — the '#816 dead' signal)", () => {
    const v = classifyEnrichError(
      typedError("Provider returned 403 forbidden", { status: 403 }),
    );
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("provider_4xx");
  });

  it("typed 404 media-deleted stays TERMINAL (the positively-permanent 'dead' condition)", () => {
    const v = classifyEnrichError(
      typedError("media unavailable: post deleted", { status: 404 }),
    );
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("media_unavailable");
  });

  it("typed 422 unprocessable stays TERMINAL", () => {
    const v = classifyEnrichError(
      typedError("Groq returned 422 unprocessable", { status: 422 }),
    );
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("unprocessable_entity");
  });
});
