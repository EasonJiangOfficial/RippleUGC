/**
 * Recursive redactor for SystemAlert.context payloads.
 *
 * Before any error context lands in the database it has to be cleaned of:
 *   - banned KEYS (anything that smells like a credential)
 *   - banned VALUE PATTERNS (Stripe keys, JWTs, Meta long-lived tokens, GitHub
 *     PATs, MongoDB connection strings, generic OAuth-shaped tokens, etc.)
 *   - oversized strings (truncated to 2 KB each)
 *   - oversized arrays (truncated to MAX_ARRAY_LEN elements)
 *   - oversized payloads (whole payload truncated to MAX_TOTAL_BYTES once
 *     stringified, measured in BYTES not chars — codex HIGH #3)
 *
 * Sensitive data MUST NEVER land in the alert feed. Even one slip-up (an
 * admin emails a screenshot of the dashboard with a refresh_token visible)
 * is a real incident.
 *
 * The redactor:
 *   - walks objects and arrays up to MAX_DEPTH
 *   - caps keys per object at MAX_KEYS_PER_OBJECT
 *   - caps array length at MAX_ARRAY_LEN (codex HIGH #3)
 *   - replaces banned-key values with "[REDACTED]" wholesale
 *   - replaces strings matching banned-value patterns the same way, even
 *     when the key name is benign
 *   - aborts traversal early when bytesSoFar > MAX_TOTAL_BYTES so a
 *     crafted huge tree can't burn CPU
 *
 * Returns: `{ value, truncated }`. When the entire serialized payload
 * exceeds the byte cap, `value` is a wrapper `{ __clipped__, preview,
 * originalBytes }`. The per-object key-cap path NO LONGER mutates the
 * user-shaped object with a magic `__truncated__` key (codex NIT #15) —
 * the `truncated` flag is the only signal; downstream UI shows the
 * `contextTruncated` badge.
 */

import { redactLogText } from "@/lib/log-redact";

export const MAX_DEPTH = 4;
export const MAX_KEYS_PER_OBJECT = 50;
export const MAX_STRING_LEN = 2_048;
export const MAX_ARRAY_LEN = 100;
export const MAX_TOTAL_BYTES = 16_384;

/** Keys whose value is always redacted regardless of content. Case-insensitive. */
const BANNED_KEYS: ReadonlyArray<RegExp> = [
  /password/i,
  /^pass$/i,
  /access[-_]?token/i,
  /refresh[-_]?token/i,
  /id[-_]?token/i,
  /cookie/i,
  /^authorization$/i,
  /stripe[-_]?signature/i,
  /client[-_]?secret/i,
  /api[-_]?key/i,
  /webhook[-_]?secret/i,
  /^secret$/i,
  /private[-_]?key/i,
  /bearer/i,
  /x[-_]?rapid[-_]?api[-_]?key/i,
  /x[-_]?api[-_]?key/i,
  /encryption[-_]?key/i,
  /nextauth[-_]?secret/i,
];

/**
 * String values matching any of these patterns are replaced with [REDACTED]
 * even when the key looks benign. These are the patterns that show up in
 * stack traces / log lines verbatim and are individually identifiable.
 *
 * NOTE on the 40-char hex pattern: we intentionally redact 40-char hex
 * strings. This will incidentally match git commit hashes that appear in
 * stack traces — that's an acceptable false positive because several vendors
 * issue API keys as 40 chars of hex, indistinguishable from a commit hash
 * without context.
 */
const BANNED_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
  // Stripe keys / webhook secrets
  /\bsk_(live|test)_[A-Za-z0-9]{16,}\b/,
  /\brk_(live|test)_[A-Za-z0-9]{16,}\b/,
  /\bwhsec_[A-Za-z0-9]{20,}\b/,
  // JWTs (three base64url segments separated by dots)
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  // Instagram / Facebook long-lived tokens
  /\bEAA[A-Za-z0-9]{50,}\b/,
  // "Bearer <token>" inline
  /Bearer\s+[A-Za-z0-9._-]{20,}/,
  // OpenAI keys
  /\bsk-[A-Za-z0-9]{20,}\b/,
  // Anthropic keys
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  // Groq keys
  /\bgsk_[A-Za-z0-9]{20,}\b/,
  // 40-char hex API keys. See note above re: SHA-1 false positive.
  /\b[0-9a-f]{40}\b/,
  // AWS access keys
  /\bAKIA[0-9A-Z]{16}\b/,
  // GitHub Personal Access Tokens — classic (ghp_), OAuth (gho_),
  // user-to-server (ghu_), server-to-server (ghs_), refresh (ghr_), and
  // fine-grained (github_pat_).
  /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{50,}\b/,
  // MongoDB connection strings — username + password embedded in the URL.
  /\bmongodb(\+srv)?:\/\/[^\s"']+/i,
  // Postgres connection strings (rare in logs but contain passwords).
  /\bpostgres(ql)?:\/\/[^\s"']+/i,
  // ANY http(s) URL carrying inline basic-auth credentials (`user:pass@host`).
  // The mongodb/postgres patterns above only covered those two schemes, so a
  // live rotating-proxy credential reached the production alert table in the
  // clear via a yt-dlp command line echoed into an alert context:
  //   `--proxy http://<user>:<password>_country-us@geo.iproyal.com:12321`
  // Alert contexts are rendered into admin digest EMAILS, so this leaked out of
  // the database too. Matching redacts the whole string, which is what we want
  // for a command line that embeds a secret.
  /\bhttps?:\/\/[^\s:/?#@]+:[^\s/?#@]+@/i,
  // Slack tokens (xoxb-, xoxa-, xoxp-, xoxc-, xoxr-, xoxs-, xoxe-).
  /\bxox[abcprse]-[A-Za-z0-9-]{10,}\b/,
  // Google OAuth refresh tokens.
  /\b1\/\/[A-Za-z0-9_-]{40,}\b/,
];

const REDACTED = "[REDACTED]";

/**
 * Result of a redact call. Consumers must check `truncated` rather than
 * inspect the value shape — when oversized, `value` may be either the
 * partially-redacted shape OR a wrapper `{ __clipped__: true, ... }`.
 */
export interface RedactResult {
  value: unknown;
  truncated: boolean;
}

interface RedactState {
  truncated: boolean;
  /** Running byte count. Used so traversal aborts early when crossing the
   * byte ceiling instead of walking a giant tree to the end (codex HIGH #3). */
  bytesSoFar: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype
  );
}

function keyIsBanned(key: string): boolean {
  for (const re of BANNED_KEYS) {
    if (re.test(key)) return true;
  }
  return false;
}

function stringMatchesBannedValue(s: string): boolean {
  for (const re of BANNED_VALUE_PATTERNS) {
    if (re.test(s)) return true;
  }
  return false;
}

/** Clip a string at MAX_STRING_LEN with an ellipsis marker. */
function clipString(s: string, state: RedactState): string {
  if (s.length <= MAX_STRING_LEN) return s;
  state.truncated = true;
  return s.slice(0, MAX_STRING_LEN) + `…[${s.length - MAX_STRING_LEN} chars clipped]`;
}

/** UTF-8 byte length — true bytes, not JS chars. */
function utf8Bytes(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

function redactNode(node: unknown, depth: number, state: RedactState): unknown {
  if (depth > MAX_DEPTH) {
    state.truncated = true;
    return "[REDACTED: max depth exceeded]";
  }
  if (state.bytesSoFar > MAX_TOTAL_BYTES) {
    state.truncated = true;
    return "[REDACTED: total bytes exceeded]";
  }

  if (node === null || node === undefined) return node;
  if (typeof node === "boolean" || typeof node === "number") {
    state.bytesSoFar += 8;
    return node;
  }
  if (typeof node === "bigint") {
    const s = node.toString();
    state.bytesSoFar += utf8Bytes(s);
    return s;
  }

  if (typeof node === "string") {
    if (stringMatchesBannedValue(node)) {
      state.bytesSoFar += REDACTED.length;
      return REDACTED;
    }
    // Signed-URL queries (X-Amz-*, ...), session key ids, URL userinfo are
    // redacted IN PLACE by the shared log redactor, so the rest of the
    // diagnostic text (an ffprobe error line) survives.
    const clipped = clipString(redactLogText(node), state);
    state.bytesSoFar += utf8Bytes(clipped);
    return clipped;
  }

  // Error → flatten to a JSON-serializable shape with redacted message/stack.
  if (node instanceof Error) {
    return {
      name: redactNode(node.name, depth + 1, state),
      message: redactNode(node.message, depth + 1, state),
      stack: redactNode(node.stack, depth + 1, state),
    };
  }

  if (Array.isArray(node)) {
    const cap = Math.min(node.length, MAX_ARRAY_LEN);
    const out: unknown[] = [];
    for (let i = 0; i < cap; i++) {
      if (state.bytesSoFar > MAX_TOTAL_BYTES) {
        state.truncated = true;
        break;
      }
      out.push(redactNode(node[i], depth + 1, state));
    }
    if (node.length > cap) {
      state.truncated = true;
      out.push(`[+${node.length - cap} more elements clipped]`);
    }
    return out;
  }

  if (isPlainObject(node)) {
    const keys = Object.keys(node);
    const out: Record<string, unknown> = {};
    const cap = Math.min(keys.length, MAX_KEYS_PER_OBJECT);
    for (let i = 0; i < cap; i++) {
      if (state.bytesSoFar > MAX_TOTAL_BYTES) {
        state.truncated = true;
        break;
      }
      const k = keys[i];
      if (keyIsBanned(k)) {
        out[k] = REDACTED;
        state.bytesSoFar += k.length + REDACTED.length;
      } else {
        out[k] = redactNode(node[k], depth + 1, state);
      }
    }
    if (keys.length > cap) {
      // Mark truncation in `state` only — don't clobber a real user key.
      // The downstream `contextTruncated` flag conveys the loss in the UI
      // (codex NIT #15: no more `__truncated__` magic key collision).
      state.truncated = true;
    }
    return out;
  }

  // Anything else (Date, Symbol, function, Map, Set, custom class instance) —
  // coerce to a safe summary; never leak internals.
  if (node instanceof Date) {
    const iso = node.toISOString();
    state.bytesSoFar += utf8Bytes(iso);
    return iso;
  }
  return `[REDACTED: unsupported type ${typeof node}]`;
}

/**
 * Redact a value for safe storage on SystemAlert.context. See module-level
 * doc for the full contract. Never throws; on internal failure returns a
 * minimal safe placeholder.
 */
export function redactForAlert(input: unknown): RedactResult {
  try {
    // Short-circuit undefined — `JSON.stringify(undefined) === undefined`
    // (the literal undefined, not the string "undefined"), so the
    // serialized.length check below would crash. Return a safe null payload.
    if (input === undefined) {
      return { value: null, truncated: false };
    }

    const state: RedactState = { truncated: false, bytesSoFar: 0 };
    const safeNode = redactNode(input, 0, state);

    let serialized: string;
    try {
      serialized = JSON.stringify(safeNode);
    } catch {
      // JSON.stringify can throw on circular refs even after our recursion.
      return { value: { __error__: "context-not-serializable" }, truncated: true };
    }
    if (serialized === undefined) {
      // Top-level value serialized to `undefined` (e.g. function, symbol).
      return { value: null, truncated: true };
    }

    const bytes = utf8Bytes(serialized);
    if (bytes > MAX_TOTAL_BYTES) {
      return {
        value: {
          __clipped__: true,
          preview: serialized.slice(0, Math.max(0, MAX_TOTAL_BYTES - 200)) + "…",
          originalBytes: bytes,
        },
        truncated: true,
      };
    }

    return { value: safeNode, truncated: state.truncated };
  } catch (err) {
    // Outer net — redaction itself should never throw.
    return {
      value: {
        __error__: "redaction-failed",
        message: err instanceof Error ? err.message : String(err),
      },
      truncated: true,
    };
  }
}
