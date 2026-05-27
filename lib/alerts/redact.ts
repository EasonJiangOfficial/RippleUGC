/**
 * Recursive redactor for SystemAlert.context payloads.
 *
 * Before any error context lands in the database it has to be cleaned of:
 *   - banned KEYS (anything that smells like a credential)
 *   - banned VALUE PATTERNS (Stripe keys, JWTs, Meta long-lived tokens, etc.)
 *   - oversized strings (truncated to 2 KB each)
 *   - oversized payloads (whole payload truncated to 16 KB once stringified)
 *
 * This is a hard requirement from the codex review — sensitive data MUST
 * NEVER land in the alert feed. Even one slip-up (an admin emails a
 * screenshot of the dashboard with a refresh_token visible) is a real
 * incident.
 *
 * The redactor:
 *   - walks objects and arrays up to MAX_DEPTH (defense against
 *     pathological circular structures and runaway recursion)
 *   - caps total keys at MAX_KEYS per object (paginates the rest as a
 *     "[N more keys redacted for size]" marker)
 *   - replaces banned-key values with "[REDACTED]" wholesale, not just the
 *     leaf string — `headers.authorization = "Bearer ..."` becomes
 *     `headers.authorization = "[REDACTED]"`
 *   - replaces strings matching banned-value patterns the same way, even
 *     when the key name is benign
 *
 * Returns: `{ value, truncated }` — `truncated` true iff anything was clipped
 * (used to set `contextTruncated` on the row).
 */

export const MAX_DEPTH = 4;
export const MAX_KEYS_PER_OBJECT = 50;
export const MAX_STRING_LEN = 2_048;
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
  // Deepgram keys (32-char hex)
  /\b[0-9a-f]{40}\b/,
  // AWS access keys (already covered by git-secrets at commit time, but
  // belt-and-braces if one slipped into a stack trace).
  /\bAKIA[0-9A-Z]{16}\b/,
];

const REDACTED = "[REDACTED]";

/**
 * Result of a redact call.
 *
 * `truncated` is true iff any of: a value was clipped by length, an object
 * was clipped by key count, the recursion bottomed out at MAX_DEPTH, or the
 * whole serialized payload was clipped to MAX_TOTAL_BYTES.
 */
export interface RedactResult {
  value: unknown;
  truncated: boolean;
}

interface RedactState {
  truncated: boolean;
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

function redactNode(node: unknown, depth: number, state: RedactState): unknown {
  if (depth > MAX_DEPTH) {
    state.truncated = true;
    return "[REDACTED: max depth exceeded]";
  }

  if (node === null || node === undefined) return node;
  if (typeof node === "boolean" || typeof node === "number") return node;
  if (typeof node === "bigint") return node.toString();

  if (typeof node === "string") {
    if (stringMatchesBannedValue(node)) return REDACTED;
    return clipString(node, state);
  }

  // Error → flatten to a JSON-serializable shape with redacted message/stack.
  if (node instanceof Error) {
    return {
      name: node.name,
      message: redactNode(node.message, depth + 1, state),
      stack: redactNode(node.stack, depth + 1, state),
    };
  }

  if (Array.isArray(node)) {
    const out: unknown[] = [];
    for (let i = 0; i < node.length; i++) {
      out.push(redactNode(node[i], depth + 1, state));
    }
    return out;
  }

  if (isPlainObject(node)) {
    const keys = Object.keys(node);
    const out: Record<string, unknown> = {};
    const cap = Math.min(keys.length, MAX_KEYS_PER_OBJECT);
    for (let i = 0; i < cap; i++) {
      const k = keys[i];
      if (keyIsBanned(k)) {
        out[k] = REDACTED;
      } else {
        out[k] = redactNode(node[k], depth + 1, state);
      }
    }
    if (keys.length > cap) {
      state.truncated = true;
      out["__truncated__"] = `[${keys.length - cap} more keys redacted for size]`;
    }
    return out;
  }

  // Anything else (Date, Symbol, function, Map, Set, custom class instance) —
  // we don't want to leak the internals, so coerce to a safe summary.
  if (node instanceof Date) return node.toISOString();
  return `[REDACTED: unsupported type ${typeof node}]`;
}

/**
 * Redact a value for safe storage on SystemAlert.context.
 *
 * Returns the cleaned value AND a `truncated` flag the caller persists on
 * `contextTruncated` so the UI can warn the user the payload was clipped.
 *
 * Pass `unknown` — the function tolerates anything (Errors, circular-safe
 * objects, primitives). Throws never; on internal failure it returns a
 * minimal `{ value: null, truncated: true }` so the caller never has to
 * try/catch around redaction.
 */
export function redactForAlert(input: unknown): RedactResult {
  try {
    const state: RedactState = { truncated: false };
    const safeNode = redactNode(input, 0, state);

    // Whole-payload byte cap. JSON-stringify and clip if oversized.
    let serialized: string;
    try {
      serialized = JSON.stringify(safeNode);
    } catch {
      // JSON.stringify can throw on circular refs even after our recursion;
      // fall back to a string summary.
      state.truncated = true;
      return { value: { __error__: "context-not-serializable" }, truncated: true };
    }

    if (serialized.length > MAX_TOTAL_BYTES) {
      state.truncated = true;
      // Parse-clip-stringify-parse round-trip: the simplest correct
      // approach is to clip the JSON string then re-parse a safe subset.
      // We choose to return the clip marker as the whole payload rather
      // than risk producing invalid JSON.
      return {
        value: {
          __clipped__: true,
          preview: serialized.slice(0, MAX_TOTAL_BYTES - 200) + "…",
          originalBytes: serialized.length,
        },
        truncated: true,
      };
    }

    return { value: safeNode, truncated: state.truncated };
  } catch (err) {
    // Outer net — redaction itself should never throw, but if it does we
    // surface a safe placeholder rather than crashing the caller.
    return {
      value: {
        __error__: "redaction-failed",
        message: err instanceof Error ? err.message : String(err),
      },
      truncated: true,
    };
  }
}
