/**
 * Tests for lib/inspiration/enrich-error-classifier.ts (codex finding #9).
 *
 * The classifier decides whether an enrichVideo throw is permanently terminal
 * (flip `unEnrichable = true`) or transient (let the next tick retry). Tests
 * pin both the terminal patterns and the conservative default.
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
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

/**
 * ROUND 2 (#66) — live-guard hardening. PR #819 shipped the typed-guard
 * SHAPE, but three real gaps kept it from ever firing against the errors the
 * worker's `persistScalars`/`persistEmbedding` prisma calls actually throw:
 * no Prisma connection-code recognition at all, a blanket `UND_ERR_` prefix
 * match that over-fires on non-transient undici codes, no HTTP 501
 * carve-out, and a `.cause` walk that could flip an already-terminal error to
 * transient. These suites pin the fixes with REALISTIC error shapes — real
 * `Prisma.PrismaClientKnownRequestError` instances (constructed the same way
 * the rest of this codebase does, e.g. lib/db/__tests__/tx-conflict.test.ts),
 * and undici error shapes verified against undici's own `lib/core/errors.js`
 * (the `undici` package itself is not a project dependency, so real
 * `undici.errors.*` instances aren't importable here — these are
 * source-verified `{ name, code }` doubles matching what undici actually
 * constructs).
 */
describe("classifyEnrichError — Prisma connection/pool codes are typed-transient (#66 round 2)", () => {
  it("P1001 (can't reach database server) → retryable despite a terminal decoy message", () => {
    const err = new Prisma.PrismaClientKnownRequestError(
      "content_policy violation while writing — can't reach database server at `db`:`5432`",
      { code: "P1001", clientVersion: "6.19.3" },
    );
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("P1002 (database server timed out) → retryable despite a terminal decoy message", () => {
    const err = new Prisma.PrismaClientKnownRequestError(
      "media unavailable: the database server was reached but timed out",
      { code: "P1002", clientVersion: "6.19.3" },
    );
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("P1008 (operations timed out) → retryable despite a terminal decoy message", () => {
    const err = new Prisma.PrismaClientKnownRequestError(
      "unsupported media format encountered — operations timed out",
      { code: "P1008", clientVersion: "6.19.3" },
    );
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("P1017 (server closed the connection) → retryable despite a terminal decoy message", () => {
    const err = new Prisma.PrismaClientKnownRequestError(
      "422 unprocessable — server has closed the connection",
      { code: "P1017", clientVersion: "6.19.3" },
    );
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("P2024 (timed out fetching a connection from the pool) → retryable despite a terminal decoy message", () => {
    const err = new Prisma.PrismaClientKnownRequestError(
      "insufficient_quota — timed out fetching a new connection from the pool",
      { code: "P2024", clientVersion: "6.19.3" },
    );
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("does NOT blanket-whitelist every Prisma code — P2003 (foreign key constraint) still message-classifies", () => {
    // P2003 is a genuine data/schema problem, not a connection blip. It is
    // deliberately NOT in the transient-code set, so its terminal-looking
    // message must still win via the ordinary pattern match — proving the
    // Prisma fix is a narrow allowlist, not "any Prisma error is transient".
    const err = new Prisma.PrismaClientKnownRequestError(
      "Foreign key constraint failed — unsupported media format for related row",
      { code: "P2003", clientVersion: "6.19.3" },
    );
    const v = classifyEnrichError(err);
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("unsupported_format");
  });

  it("a generic wrapper Error with a P1001 cause is still recognized (typed signal reachable via .cause)", () => {
    const wrapper = Object.assign(new Error("db write failed"), {
      cause: new Prisma.PrismaClientKnownRequestError(
        "Can't reach database server",
        { code: "P1001", clientVersion: "6.19.3" },
      ),
    });
    expect(classifyEnrichError(wrapper).terminal).toBe(false);
  });

  it("PrismaClientInitializationError (CONNECT-time P1001) → retryable despite a terminal decoy message — code lives on .errorCode, NOT .code", () => {
    // Distinct shape from PrismaClientKnownRequestError: thrown when the
    // FIRST query on a cold/broken connection fails. Its P-code is exposed as
    // `.errorCode`, not `.code` — a classifier that only reads `.code` misses
    // every connect-time transient failure entirely.
    const err = new Prisma.PrismaClientInitializationError(
      "content_policy violation while connecting — can't reach database server at `db`:`5432`",
      "6.19.3",
      "P1001",
    );
    expect(err.name).toBe("PrismaClientInitializationError");
    expect((err as { code?: unknown }).code).toBeUndefined();
    expect(err.errorCode).toBe("P1001");
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("PrismaClientInitializationError (CONNECT-time P1017) → retryable despite a terminal decoy message", () => {
    const err = new Prisma.PrismaClientInitializationError(
      "422 unprocessable — server has closed the connection",
      "6.19.3",
      "P1017",
    );
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("PrismaClientInitializationError with an unrecognized errorCode still message-classifies (not a blanket errorCode allowlist)", () => {
    const err = new Prisma.PrismaClientInitializationError(
      "unsupported media format — schema engine could not be started",
      "6.19.3",
      "P1010", // access denied for user — a real auth/config error, not transient
    );
    const v = classifyEnrichError(err);
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("unsupported_format");
  });
});

describe("classifyEnrichError — undici transport codes are an explicit allowlist, not a blanket prefix (#66 round 2)", () => {
  it("UND_ERR_CONNECT_TIMEOUT → retryable despite a terminal decoy message", () => {
    const err = Object.assign(new Error("content_policy: connect timeout"), {
      name: "ConnectTimeoutError",
      code: "UND_ERR_CONNECT_TIMEOUT",
    });
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("UND_ERR_SOCKET → retryable despite a terminal decoy message", () => {
    const err = Object.assign(new Error("media unavailable: socket error"), {
      name: "SocketError",
      code: "UND_ERR_SOCKET",
    });
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("UND_ERR_HEADERS_TIMEOUT → retryable despite a terminal decoy message", () => {
    const err = Object.assign(new Error("422 unprocessable: headers timeout"), {
      name: "HeadersTimeoutError",
      code: "UND_ERR_HEADERS_TIMEOUT",
    });
    expect(classifyEnrichError(err).terminal).toBe(false);
  });

  it("does NOT blanket-match the whole UND_ERR_ namespace — UND_ERR_INVALID_ARG still message-classifies", () => {
    // UND_ERR_INVALID_ARG is a programmer-error code (we called undici wrong);
    // retrying the identical call reproduces it every time. Under the OLD
    // `code.startsWith("UND_ERR_")` blanket match this would have been
    // force-classified transient regardless of message — the regression this
    // test guards against.
    const err = Object.assign(
      new Error("content_policy violation — invalid argument to request()"),
      { name: "InvalidArgumentError", code: "UND_ERR_INVALID_ARG" },
    );
    const v = classifyEnrichError(err);
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("content_policy_violation");
  });
});

describe("classifyEnrichError — HTTP 501 is explicitly TERMINAL, never transient (#66 round 2)", () => {
  it("typed status:501 → TERMINAL despite reading like a generic 5xx", () => {
    const v = classifyEnrichError(
      typedError("Provider responded 501: please retry later", { status: 501 }),
    );
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("not_implemented");
  });

  it("typed statusCode:501 (string form) → TERMINAL", () => {
    const v = classifyEnrichError(
      typedError("Not Implemented", { statusCode: "501" }),
    );
    expect(v.terminal).toBe(true);
  });

  it("message-only '501' (no typed status attached) → TERMINAL via the message-level carve-out", () => {
    const v = classifyEnrichError(new Error("Upstream returned HTTP 501 Not Implemented"));
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("not_implemented");
  });

  it("contrast: typed status:500 (one digit away from 501) stays TRANSIENT", () => {
    expect(classifyEnrichError(typedError("boom", { status: 500 })).terminal).toBe(false);
  });
});

describe("classifyEnrichError — terminal-decoy .cause never flips an authoritative outer verdict (#66 round 2, requirement 5)", () => {
  it("an error with ITS OWN terminal status (404) is never flipped transient by a 5xx-shaped .cause", () => {
    // The outer error asserts its OWN status (404) — that assertion is
    // authoritative. A naive implementation that always walks `.cause`
    // looking for a transient signal would see the wrapped 500 and
    // incorrectly return transient, silently un-stranding what should stay
    // retryable-forever... no — the opposite bug: it would silently make a
    // genuinely TERMINAL row look transient, retrying forever instead of
    // dead-lettering. Either direction is wrong; this pins TERMINAL.
    const err = Object.assign(new Error("media unavailable: post deleted"), {
      status: 404,
      cause: { status: 500 },
    });
    const v = classifyEnrichError(err);
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("media_unavailable");
  });

  it("an error with its OWN status (429, deliberately non-typed-transient) is never flipped by a 5xx-shaped .cause", () => {
    const err = Object.assign(new Error("insufficient_quota — exceeded budget"), {
      status: 429,
      cause: { status: 503 },
    });
    const v = classifyEnrichError(err);
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("quota_exhausted");
  });

  it("an error with its own non-generic .name is never flipped by a transient-shaped .cause", () => {
    const err = Object.assign(new Error("unsupported media format"), {
      name: "MediaRejectedError",
      cause: { code: "ECONNRESET" },
    });
    const v = classifyEnrichError(err);
    expect(v.terminal).toBe(true);
    if (v.terminal) expect(v.reason).toBe("unsupported_format");
  });

  it("a chain of PURE wrappers (no own signal at any intermediate level) still reaches a deeply-nested transient cause", () => {
    const innermost = { code: "ECONNRESET" };
    const middle = Object.assign(new Error("fetch failed"), { cause: innermost });
    const outer = Object.assign(new Error("request failed: content_policy decoy"), {
      cause: middle,
    });
    expect(classifyEnrichError(outer).terminal).toBe(false);
  });
});
