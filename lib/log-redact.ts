/**
 * Strip live credentials out of text before it leaves the process — a log
 * line, a thrown message that becomes a BullMQ `failedReason`, a DB error
 * column, an alert row.
 *
 * Why it exists (2026-10-23, Railway Scheduler-Poster logs): a failed ffprobe
 * was logged whole — `Command failed: .../ffprobe ... https://<bucket>.s3...
 * /<key>.mp4?X-Amz-Algorithm=...&X-Amz-Credential=AKIA...&X-Amz-Signature=...`
 * — which printed the AWS access key id and a signature that stays valid
 * until the URL expires.
 *
 * What it does:
 *   - any http(s) URL whose query carries a signing param (X-Amz-*, X-Goog-*,
 *     [x-]Signature, [x-]Expires, GoogleAccessId, sig, Key-Pair-Id, and
 *     Instagram's `oh`) keeps scheme://host/path and loses its query:
 *     `...mp4?[redacted]` — text glued on after the query (`)and`, `|label`)
 *     is kept;
 *   - inline basic-auth (`http://user:pass@host`) loses its userinfo;
 *   - AWS access key ids (AKIA / ASIA + 16) are masked anywhere in the text;
 *   - a stray `X-Amz-Signature=` / `X-Amz-Credential=` / `X-Amz-Security-Token=`
 *     (also `%3D` / `%253D` / `: ` forms) outside a recognisable URL (an S3
 *     error body, a header dump) loses its value, as does a SigV4
 *     `Authorization` header's `Signature=<hex>`.
 *
 * Pure, no dependencies, safe in the browser (lib/error-log.ts uses it).
 */

// A URL token runs to whitespace, a quote, `<>`, a backtick or `|` (Slack's
// `<url|label>`), and stops before `,https://` so two comma-joined URLs stay
// two tokens. The per-char lookahead is fixed-length, so this stays linear.
const URL_RE = /\bhttps?:\/\/(?:(?!,https?:\/\/)[^\s"'<>`|])+/gi;
const TRAILING_PUNCT = "),.;:]}";
// Chars that can belong to a query string. A signed query is dropped only up
// to the first char outside this set, so `see(<url>)and` keeps its `)and`.
const QUERY_CHARS_RE = /[A-Za-z0-9\-._~%!$&*+,;=:@/?]*/y;
const SIGNING_PARAM_RE =
  /(?:^|[?&])(?:x-amz-[a-z-]+|x-goog-[a-z-]+|(?:x-)?signature|(?:x-)?expires|googleaccessid|sig|key-pair-id|oh)=/i;
const USERINFO_RE = /^(https?:\/\/)[^\s/?#@]+@/i;
const AWS_KEY_ID_RE = /(AKIA|ASIA)[A-Z0-9]{16}/g;
const STRAY_AMZ_PARAM_RE =
  /(X-Amz-(?:Signature|Credential|Security-Token)(?:=|%3D|%253D|:[ \t]*))[^&\s"'<>]+/gi;
// SigV4 `Authorization: AWS4-HMAC-SHA256 Credential=..., Signature=<hex>`.
const SIGV4_HEADER_SIG_RE = /(\bSignature=)[0-9a-f]{16,}/gi;

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function hasSigningParam(text: string): boolean {
  if (SIGNING_PARAM_RE.test(text)) return true;
  const once = safeDecode(text);
  return SIGNING_PARAM_RE.test(once) || SIGNING_PARAM_RE.test(safeDecode(once));
}

function redactUrl(raw: string): string {
  // Strip trailing punctuation with a loop, not a `[...]+$` regex: that one
  // backtracks quadratically on a long run of `)` that isn't at the end.
  let end = raw.length;
  while (end > 0 && TRAILING_PUNCT.includes(raw[end - 1])) end--;
  const trailing = raw.slice(end);
  let url = raw.slice(0, end).replace(USERINFO_RE, "$1[redacted]@");
  const q = url.indexOf("?");
  if (q >= 0) {
    QUERY_CHARS_RE.lastIndex = q;
    QUERY_CHARS_RE.exec(url);
    const queryEnd = QUERY_CHARS_RE.lastIndex;
    const rest = url.slice(queryEnd);
    if (hasSigningParam(url.slice(q, queryEnd))) {
      // Keep text after the query only when it carries no signing param itself.
      url = `${url.slice(0, q)}?[redacted]${hasSigningParam(rest) ? "" : rest}`;
    }
  }
  return url + trailing;
}

/** Redact signed-URL queries, URL credentials and AWS key ids from `text`. */
export function redactLogText(text: string): string {
  if (!text) return text;
  return text
    .replace(URL_RE, redactUrl)
    .replace(STRAY_AMZ_PARAM_RE, "$1[redacted]")
    .replace(SIGV4_HEADER_SIG_RE, "$1[redacted]")
    .replace(AWS_KEY_ID_RE, "$1[redacted]");
}

const ERROR_STRING_FIELDS = ["message", "stack", "cmd", "stderr", "stdout", "path", "input"] as const;

/**
 * Redact an error IN PLACE (keeps its class, `code`, `killed`, `signal`) and
 * return it. Covers what a child-process failure carries: `message`, `stack`,
 * `cmd`, `stderr`, `stdout` (ffprobe's JSON echoes the input URL as
 * `format.filename`), `path`, `spawnargs` on a spawn ENOENT, a URL TypeError's
 * `input` — and follows `cause` and AggregateError `errors`.
 */
export function redactError<T>(err: T): T {
  redactErrorNode(err, new Set());
  return err;
}

function redactErrorNode(err: unknown, seen: Set<object>): void {
  if (!err || typeof err !== "object" || seen.has(err) || seen.size > 20) return;
  seen.add(err);
  const e = err as Record<string, unknown>;
  for (const key of ERROR_STRING_FIELDS) {
    const v = e[key];
    if (typeof v !== "string") continue;
    try {
      e[key] = redactLogText(v);
    } catch {
      // a frozen / accessor-only field: leave it rather than lose the error
    }
  }
  if (Array.isArray(e.spawnargs)) {
    try {
      e.spawnargs = e.spawnargs.map((a) => (typeof a === "string" ? redactLogText(a) : a));
    } catch {
      // same as above
    }
  }
  redactErrorNode(e.cause, seen);
  if (Array.isArray(e.errors)) for (const inner of e.errors) redactErrorNode(inner, seen);
}
