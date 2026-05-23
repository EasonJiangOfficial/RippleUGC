/**
 * Sanitize untrusted strings (LLM-generated filenames, dir entries, build
 * stdout fragments) before they are emitted to the live log OR persisted
 * into `GenerationError.context`. Both surfaces are admin-readable and one
 * is displayed in a browser, so a hostile string containing newlines, ANSI
 * escapes, or other control characters could:
 *
 *   - Forge or mangle persisted log rows (newlines split into multi-row
 *     emissions; a CR followed by `[ERROR]` could impersonate the worker's
 *     own log prefix).
 *   - Mess with terminal output if an admin tails the worker log (ESC, BEL,
 *     CSI — both C0 \u001b and C1 \u009b drive terminal escape sequences).
 *   - Sneak through into the admin Portfolio Detail panel — which renders
 *     errorContext fields — and produce unexpected styling, line breaks,
 *     or in the worst case interact with a permissive renderer.
 *
 * `sanitizeLogEntry` is composed in two passes:
 *
 *   1. JSON.stringify + strip the outer quotes. This escapes every C0
 *      control character (\u0000-\u001f) and `"`, `\\`, into safe
 *      visible sequences.
 *   2. Explicitly escape C1 controls (\u0080-\u009f) and DEL (\u007f).
 *      JSON.stringify leaves those characters verbatim — but \u009b is the
 *      C1-form CSI (Control Sequence Introducer) that some terminals
 *      interpret identically to `\u001b[`. Without this pass, a filename
 *      containing `\u009b[31m` would still drive terminal styling.
 *
 * Pure module — no fs, no I/O, no env reads. Safe to import from tests.
 */

/**
 * JSON-encode `entry`, strip the surrounding quotes, AND explicitly escape
 * C1 control characters + DEL that JSON.stringify leaves verbatim. The
 * result is guaranteed to contain no characters in the ranges
 * [U+0000..U+001F], U+007F, or [U+0080..U+009F] — every control character
 * surfaces as a visible `\xHH` / `\uHHHH` escape.
 *
 * @example
 *   sanitizeLogEntry("normal")          // "normal"
 *   sanitizeLogEntry("a\nb")           // "a\\nb"
 *   sanitizeLogEntry("\u001b[31mred") // "\\u001b[31mred"   (C0 ESC)
 *   sanitizeLogEntry("\u009b[31mred") // "\\u009b[31mred"   (C1 CSI)
 *
 * The function is total — it accepts any string, never throws, and never
 * returns a string with raw control characters.
 */
export function sanitizeLogEntry(entry: string): string {
  // Pass 1 — JSON escape: handles C0 controls (U+0000..U+001F), `"`, `\\`.
  const jsonEscaped = JSON.stringify(entry).slice(1, -1);
  // Pass 2 — JSON.stringify does NOT escape DEL (U+007F) or C1 controls
  // (U+0080..U+009F). Replace each surviving control char with its visible
  // Unicode-escape representation.
  // eslint-disable-next-line no-control-regex
  return jsonEscaped.replace(/[\u007f-\u009f]/g, (c) => {
    const code = c.charCodeAt(0).toString(16).padStart(4, "0");
    return `\\u${code}`;
  });
}
