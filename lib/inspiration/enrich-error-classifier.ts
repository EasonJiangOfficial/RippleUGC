/**
 * Enrich-error classifier (codex finding #9).
 *
 * The enrich worker pipeline can throw for two very different reasons:
 *
 *   - TRANSIENT: a 5xx upstream, a network timeout, a rate-limit refusal,
 *     a transient DB hiccup. Re-running the same input in 15 min is likely
 *     to succeed → leave `unEnrichable = false` so the next tick retries.
 *
 *   - TERMINAL: the input itself is broken — content-policy refusal, an
 *     unsupported media format, a permanently 4xx provider response, a
 *     deleted post that the scraper hasn't culled yet. Retrying forever
 *     burns ASR + OpenAI budget on a hopeless row → flip
 *     `unEnrichable = true` so the worker stops re-pulling it.
 *
 * Classification first consults a TYPED-error guard (#66) — abort/timeout
 * names, network errno codes, undici transport codes, Prisma connection-class
 * codes, and typed 5xx statuses are unambiguously transient and short-circuit
 * to RETRYABLE regardless of message text — then falls back to
 * pattern-matching the error message (the providers don't expose stable typed
 * codes for content failures through our wrapper). Default verdict is
 * TRANSIENT — being conservative keeps a healthy row from being permanently
 * dead-lettered on an ambiguous failure.
 *
 * HARDENING ROUND (#66, round 2 — live-guard fixes):
 *
 *  1. The typed guard only fires if the THROW SITE actually attaches a typed
 *     shape. The original provider modules (`lib/groq-transcription.ts`,
 *     `lib/inspiration/openai.ts`, `lib/scrape/looter2.ts`) baked the HTTP
 *     status into the message STRING only (`Transcription service error
 *     (500)`, `OpenAI embeddings 500: …`) and never set `.status`. Those three
 *     throw sites now attach `.status`/`.code` structurally. HONEST SCOPE
 *     NOTE: as of this writing, none of those three throws actually reaches
 *     THIS classifier in production — `recoverAwareTranscribe` (transcribe)
 *     and the inline `embedText` calls inside `lib/inspiration/enrich.ts`
 *     (persistScalars/persistEmbedding's siblings) all catch-and-warn
 *     internally rather than propagating (see `enrich.ts` lines ~212-220 and
 *     ~319-326, and `transcript-recovery.ts`'s documented "never throws"
 *     contract). The ONLY throws that currently reach this classifier's sole
 *     caller (`worker/popular-creator-enrich.ts`'s catch block) are the
 *     Prisma writes in `persistScalars`/`persistEmbedding` themselves — which
 *     is exactly why fix #2 below (Prisma codes) is the one change proven
 *     exercised by the real call graph today. The provider-typed-error work
 *     is deliberate DEFENSE IN DEPTH: it makes these throw sites ready to be
 *     classified correctly the moment any future caller lets them propagate
 *     (or a different classifier reuses this same typed-guard shape), rather
 *     than a claim that it changes today's live firing behavior.
 *  2. Prisma connection/pool/timeout codes (P1001/P1002/P1008/P1017/P2024)
 *     are now recognized — previously ANY Prisma error fell through to
 *     message-pattern matching (Prisma's messages don't contain "5xx" or
 *     "timeout" substrings the TRANSIENT_PATTERNS regexes catch).
 *  3. The undici errno check was a blanket `code.startsWith("UND_ERR_")`,
 *     which also matched programmer-error / config codes that are NOT
 *     transient (UND_ERR_INVALID_ARG, UND_ERR_NOT_SUPPORTED, …). Replaced
 *     with an explicit enumerated allowlist of the real transport/timeout
 *     codes (see {@link UNDICI_TRANSIENT_CODES}).
 *  4. HTTP 501 is explicitly carved OUT of "5xx is transient" — a 501 (Not
 *     Implemented) means the endpoint/verb will never work, no matter how
 *     many times it's retried, so it is TERMINAL.
 *  5. Terminal-decoy `.cause` fix: the guard used to recurse into `.cause`
 *     whenever the TOP-LEVEL object's OWN signal didn't resolve to
 *     "transient" — even when the top level carried its OWN authoritative,
 *     non-transient signal (e.g. a real `status: 404`). That let a terminal
 *     error whose `.cause` happened to look like a 5xx get misclassified as
 *     transient. The guard now only descends into `.cause` when the current
 *     level carries NO typed signal of its own at all (a pure "wrapper"
 *     error, e.g. undici's `TypeError: fetch failed`) — the moment a level
 *     asserts its own name/code/status, that assertion is authoritative and
 *     the walk stops there (falling through to message-pattern matching,
 *     never into `.cause`).
 */

export type EnrichErrorVerdict =
  | { terminal: true; reason: string }
  | { terminal: false };

/** Internal typed-guard verdict: a positive classification, or `null` to fall through to message-pattern matching. */
type TypedVerdict = "transient" | "terminal" | null;

/** Pattern → reason. Order matters — first hit wins. */
const TERMINAL_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  // HTTP 501 (Not Implemented) — message-level belt-and-suspenders for any
  // throw site that hasn't (yet) been updated to attach a typed `.status`
  // (see the typed-guard's dedicated 501 check for the primary path). Checked
  // BEFORE the generic 5xx TRANSIENT_PATTERNS regex below so a bare "501" in
  // the message never falls through to "any 5xx is transient".
  { re: /\b501\b/, reason: "not_implemented" },
  // OpenAI content-policy refusals.
  { re: /content[_ -]?policy/i, reason: "content_policy_violation" },
  { re: /moderation/i, reason: "moderation_refused" },
  // Provider 4xx clients — explicit "400/401/403/404/422" markers.
  // 401/403 indicate auth or permission problems for this specific media
  // (e.g. private/geo-blocked); we treat as terminal so we don't keep
  // re-asking.
  { re: /\b40[0134]\b.*(bad request|invalid|unauthorized|forbidden|not found)/i, reason: "provider_4xx" },
  { re: /\b422\b/i, reason: "unprocessable_entity" },
  // Unsupported media formats — ASR and OpenAI providers both surface these.
  { re: /unsupported (media |file )?format/i, reason: "unsupported_format" },
  { re: /(invalid|corrupt)(ed)? (media|file|video|audio)/i, reason: "corrupt_media" },
  // Deleted / private posts surfaced after a 404 on the media URL.
  { re: /(media|post|video)( not| was)? (deleted|removed|private|unavailable)/i, reason: "media_unavailable" },
  // OpenAI quota exhausted — DIFFERENT from rate-limit; it means the org
  // ran out of budget, retrying will not help today.
  { re: /quota.*(exceeded|exhausted|insufficient)/i, reason: "quota_exhausted" },
  { re: /insufficient[_ ]quota/i, reason: "quota_exhausted" },
];

const TRANSIENT_PATTERNS: RegExp[] = [
  /\b5\d{2}\b/, // any 5xx
  /(timeout|timed out)/i,
  /(rate ?limit|too many requests|429)/i,
  /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/,
  /(socket|network) (error|hang ?up)/i,
];

/**
 * Node/undici network errno codes that are ALWAYS transient — a connection was
 * reset, refused, timed out, or DNS failed. None of these is ever a genuine
 * terminal ("dead") signal, which is a content/4xx condition, not a transport
 * failure.
 */
const TRANSIENT_ERRNO = new Set<string>([
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "EPIPE",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "EPROTO",
]);

/**
 * Undici transport-layer error codes that are ALWAYS transient — verified
 * against undici's own `lib/core/errors.js` (the codes are stable public API,
 * documented at undici's Errors.md). Enumerated explicitly rather than a
 * `code.startsWith("UND_ERR_")` prefix match, because the UND_ERR_ namespace
 * also contains codes that are NOT transient and must never be retried blindly:
 *
 *   - UND_ERR_INVALID_ARG / UND_ERR_INVALID_RETURN_VALUE — programmer error
 *     in how we called undici; retrying the identical call reproduces it.
 *   - UND_ERR_NOT_SUPPORTED — a capability/config error, not a transport blip.
 *   - UND_ERR_BPL_MISSING_UPSTREAM — a BalancedPool misconfiguration.
 *   - UND_ERR_RES_EXCEEDED_MAX_SIZE — a configured size cap; the same request
 *     will exceed it again on retry.
 *   - UND_ERR_HTTP_PARSER — a malformed response; ambiguous enough that we
 *     leave it to conservative default handling rather than force-transient.
 *   - UND_ERR_RESPONSE / UND_ERR_REQ_RETRY — carry their OWN `statusCode`;
 *     deliberately excluded here so the numeric-status branch below decides
 *     (a wrapped 4xx inside one of these must NOT be blanket-transient).
 *   - UND_ERR_ABORT / UND_ERR_ABORTED — already covered by the `name` check
 *     (undici sets `name: "AbortError"` on both), so no duplicate entry here.
 *
 * Included as genuinely transport/timeout/pool-exhaustion class failures:
 */
const UNDICI_TRANSIENT_CODES = new Set<string>([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_DESTROYED",
  "UND_ERR_CLOSED",
  "UND_ERR_PRX_TLS",
  "UND_ERR_SOCKS5",
  "UND_ERR_MAX_ORIGINS_REACHED",
  "UND_ERR_REQ_CONTENT_LENGTH_MISMATCH",
  "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
]);

/**
 * Prisma error codes that mean "the DATABASE CONNECTION/POOL itself is
 * unhealthy right now" — never a content/schema problem, always worth a
 * retry once the connection recovers:
 *   - P1001 Can't reach database server
 *   - P1002 The database server was reached but timed out
 *   - P1008 Operations timed out
 *   - P1017 Server has closed the connection
 *   - P2024 Timed out fetching a new connection from the pool
 *
 * Checked against BOTH `.code` (`PrismaClientKnownRequestError`, the shape a
 * query throws after a connection already exists) and `.errorCode`
 * (`PrismaClientInitializationError`, the shape a CONNECT-time failure throws
 * — e.g. P1001/P1002/P1017 on the very first query against a cold/broken
 * connection) — see the two separate checks in {@link typedVerdict}.
 */
const PRISMA_TRANSIENT_CODES = new Set<string>([
  "P1001",
  "P1002",
  "P1008",
  "P1017",
  "P2024",
]);

/** Error `name`s that denote an aborted/timed-out request — always transient. */
const TRANSIENT_ERROR_NAMES = new Set<string>(["AbortError", "TimeoutError"]);

/**
 * Built-in JS constructor `name`s that carry NO domain-specific classification
 * signal — every `Error`/`TypeError`/etc. instance has one of these by
 * default, so treating their mere PRESENCE as an "own signal" would mean no
 * error ever qualifies as a pure wrapper and `.cause` would never be
 * consulted. Excluded from the "own signal present" check for that reason.
 */
const GENERIC_ERROR_NAMES = new Set<string>([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "EvalError",
  "ReferenceError",
  "URIError",
  "AggregateError",
]);

/** Coerce a possibly-string HTTP status field to a number, or null. */
function numericStatus(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^\d{3}$/.test(v.trim())) return Number(v.trim());
  return null;
}

/**
 * TYPED-error guard (#66). Decide whether an error is TRANSIENT, TERMINAL, or
 * gives no typed signal (`null`, fall through to message patterns) — purely
 * from its OBJECT SHAPE (name / errno code / HTTP status / wrapped cause),
 * never from its message text. This is the anti-strand safety net: the
 * message-pattern classification checks TERMINAL patterns first, so a
 * transient throw whose message happens to contain a terminal substring (a
 * 500 whose body reads "video unavailable", a fetch failure to a
 * ".../moderation" endpoint, an AbortError mentioning "content_policy") would
 * otherwise be collapsed to terminal and permanently strand a recoverable row.
 *
 * Recognized TRANSIENT types:
 *   - `name` ∈ {AbortError, TimeoutError}         (fetch abort / undici timeout)
 *   - `code` a known network errno / undici transport code / Prisma
 *     connection-pool code
 *   - a numeric `status`/`statusCode` in the 5xx server-error range, EXCLUDING
 *     501 (see below)
 *
 * Recognized TERMINAL types:
 *   - a numeric `status`/`statusCode` of exactly 501 (Not Implemented) — the
 *     endpoint/verb will never succeed no matter how many times it's retried.
 *
 * DELIBERATELY NOT typed-transient here: HTTP 429. OpenAI surfaces a genuinely
 * terminal `insufficient_quota` as HTTP 429, so 429 is left to the message
 * patterns (where a bare rate-limit is transient but "quota exhausted" is
 * terminal) rather than being force-classified transient by status alone.
 * Other 4xx statuses are likewise left to the message patterns (403/404/422 →
 * dead) — this function returns `null` for those (not "transient"), which is
 * itself an "own signal" that blocks any `.cause` descent (see below).
 *
 * `.cause` WALK — TERMINAL-DECOY SAFE: a level is only allowed to hand off
 * classification to its `.cause` when THAT LEVEL carries NO typed signal of
 * its own (no recognized name, no code, no status/statusCode field at all —
 * i.e. it is a pure wrapper like undici's `TypeError: fetch failed`, which
 * nests the real errno under `.cause`). The instant a level asserts its OWN
 * name/code/status — even one this function doesn't map to "transient" (e.g.
 * a real `status: 404`) — that assertion is authoritative and the walk stops
 * there. This is deliberate: an error that is itself terminal must never be
 * flipped to transient just because something upstream in its `.cause` chain
 * happens to look like a 5xx.
 */
function typedVerdict(err: unknown, depth = 0): TypedVerdict {
  if (depth > 5 || err === null || typeof err !== "object") return null;
  const e = err as {
    name?: unknown;
    code?: unknown;
    errorCode?: unknown;
    status?: unknown;
    statusCode?: unknown;
    cause?: unknown;
  };

  let hasOwnSignal = false;

  if (typeof e.name === "string" && e.name !== "") {
    if (TRANSIENT_ERROR_NAMES.has(e.name)) return "transient";
    if (!GENERIC_ERROR_NAMES.has(e.name)) hasOwnSignal = true;
  }

  if (typeof e.code === "string") {
    hasOwnSignal = true;
    if (
      TRANSIENT_ERRNO.has(e.code) ||
      UNDICI_TRANSIENT_CODES.has(e.code) ||
      PRISMA_TRANSIENT_CODES.has(e.code)
    ) {
      return "transient";
    }
  }

  // `PrismaClientInitializationError` (thrown when the FIRST query on a
  // cold/broken connection fails — a genuine P1001/P1002/P1017 CONNECT-time
  // failure) carries its P-code on `.errorCode`, NOT `.code`
  // (`class PrismaClientInitializationError extends Error { errorCode?:
  // string; ... }` — distinct from `PrismaClientKnownRequestError`, whose code
  // lives on `.code`). Without this, a connect-time transient error misses the
  // Prisma allowlist above entirely and falls through to message-pattern
  // matching.
  if (typeof e.errorCode === "string") {
    hasOwnSignal = true;
    if (PRISMA_TRANSIENT_CODES.has(e.errorCode)) {
      return "transient";
    }
  }

  if (e.status !== undefined || e.statusCode !== undefined) {
    hasOwnSignal = true;
    const status = numericStatus(e.status) ?? numericStatus(e.statusCode);
    if (status === 501) return "terminal";
    if (status !== null && status >= 500 && status <= 599) return "transient";
  }

  // Only a PURE wrapper (no own signal whatsoever) hands off to `.cause`.
  // Bounded (depth) and self-reference-safe (`e.cause !== err`).
  if (!hasOwnSignal && e.cause !== undefined && e.cause !== err) {
    return typedVerdict(e.cause, depth + 1);
  }
  return null;
}

/**
 * Inspect an error and decide whether to mark the source row as terminal
 * (`unEnrichable = true`) or leave it for the next retry tick.
 */
export function classifyEnrichError(err: unknown): EnrichErrorVerdict {
  // TYPED-error guard first (#66): a recognized transient error TYPE — abort /
  // timeout / network errno / undici transport code / Prisma connection code /
  // typed 5xx / wrapped-cause — is RETRYABLE no matter what its message says.
  // A recognized TERMINAL type (currently: typed HTTP 501) is likewise decided
  // here, before the message patterns get a chance to see a misleading "5xx"
  // substring and call it transient. Runs BEFORE the message patterns so a
  // positive typed signal always wins over an incidental message substring and
  // can never strand a row (nor retry-loop a hopeless one). Genuine terminals
  // that carry no typed marker (content-policy, quota, ordinary 4xx,
  // unsupported media) fall through to message-pattern matching unchanged.
  const typed = typedVerdict(err);
  if (typed === "transient") return { terminal: false };
  if (typed === "terminal") return { terminal: true, reason: "not_implemented" };

  const msg = err instanceof Error ? err.message : String(err);

  // Check terminal patterns first — these are the more specific signals.
  for (const { re, reason } of TERMINAL_PATTERNS) {
    if (re.test(msg)) return { terminal: true, reason };
  }

  // Explicit transient pattern → not terminal.
  for (const re of TRANSIENT_PATTERNS) {
    if (re.test(msg)) return { terminal: false };
  }

  // Default: TRANSIENT. Better to retry a healthy row than to
  // permanently dead-letter on an ambiguous error.
  return { terminal: false };
}
