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
 *   - Mess with terminal output if an admin tails the worker log.
 *   - Sneak through into the admin Portfolio Detail panel — which renders
 *     errorContext fields — and produce unexpected styling, line breaks,
 *     or in the worst case interact with a permissive renderer.
 *
 * `sanitizeLogEntry` is intentionally trivial: it JSON-encodes the input
 * and strips the surrounding double-quotes. JSON.stringify already escapes
 * every control character (`\n`, `\r`, `\u001b`, etc.) and the leading
 * `\u` prefix is visible in the output. The original characters never
 * survive into the log surface.
 *
 * Pure module — no fs, no I/O, no env reads. Safe to import from tests.
 */

/**
 * JSON-encode `entry` and strip the surrounding quotes so control
 * characters surface as visible escape sequences (`\n`, `\r`, `\u001b`,
 * etc.) rather than acting on the terminal / log row / browser cell.
 *
 * @example
 *   sanitizeLogEntry("normal")          // "normal"
 *   sanitizeLogEntry("a\nb")           // "a\\nb"
 *   sanitizeLogEntry("\u001b[31mred") // "\\u001b[31mred"
 *
 * The function is total — it accepts any string, never throws, and never
 * returns a string with raw control characters. Empty input yields the
 * empty string (`""` → `""` after slicing the surrounding quotes).
 */
export function sanitizeLogEntry(entry: string): string {
  return JSON.stringify(entry).slice(1, -1);
}
