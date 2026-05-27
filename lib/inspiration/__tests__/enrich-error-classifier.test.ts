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
    const v = classifyEnrichError(new Error("Deepgram returned 422 unprocessable"));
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
