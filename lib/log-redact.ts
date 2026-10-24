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
 *     Signature, Expires, GoogleAccessId, sig, Key-Pair-Id, Policy) keeps
 *     scheme://host/path and loses its query: `...mp4?[redacted]`;
 *   - inline basic-auth (`http://user:pass@host`) loses its userinfo;
 *   - AWS access key ids (AKIA / ASIA + 16) are masked anywhere in the text;
 *   - a stray `X-Amz-Signature=` / `X-Amz-Credential=` / `X-Amz-Security-Token=`
 *     outside a recognisable URL (an S3 error body, a split line) loses its value.
 *
 * Pure, no dependencies, safe in the browser (lib/error-log.ts uses it).
 */

const URL_RE = /\bhttps?:\/\/[^\s"'<>`]+/gi;
const TRAILING_PUNCT_RE = /[),.;:\]}]+$/;
const SIGNING_PARAM_RE =
  /(?:^|[?&])(?:x-amz-[a-z-]+|x-goog-[a-z-]+|signature|expires|googleaccessid|sig|key-pair-id|policy)=/i;
const USERINFO_RE = /^(https?:\/\/)[^\s/?#@]+@/i;
const AWS_KEY_ID_RE = /(AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/g;
const STRAY_AMZ_PARAM_RE =
  /(X-Amz-(?:Signature|Credential|Security-Token)(?:=|%3D))[^&\s"'<>]+/gi;

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function redactUrl(raw: string): string {
  const trailing = raw.match(TRAILING_PUNCT_RE)?.[0] ?? "";
  let url = trailing ? raw.slice(0, -trailing.length) : raw;
  url = url.replace(USERINFO_RE, "$1[redacted]@");
  const q = url.indexOf("?");
  if (q >= 0) {
    const hash = url.indexOf("#", q);
    const query = url.slice(q, hash >= 0 ? hash : undefined);
    if (SIGNING_PARAM_RE.test(query) || SIGNING_PARAM_RE.test(safeDecode(query))) {
      url = `${url.slice(0, q)}?[redacted]`;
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
    .replace(AWS_KEY_ID_RE, "$1[redacted]");
}

const ERROR_STRING_FIELDS = ["message", "stack", "cmd", "stderr", "stdout", "path"] as const;

/**
 * Redact an error IN PLACE (keeps its class, `code`, `killed`, `signal`) and
 * return it. Covers what a child-process failure carries: `message`, `stack`,
 * `cmd`, `stderr`, `stdout` (ffprobe's JSON echoes the input URL as
 * `format.filename`), `path`, and `spawnargs` on a spawn ENOENT.
 */
export function redactError<T>(err: T): T {
  if (!err || typeof err !== "object") return err;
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
  return err;
}
