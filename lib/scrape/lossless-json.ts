/**
 * Lossless JSON parsing for provider payloads that carry 64-bit integer ids.
 *
 * ─── Why this exists ──────────────────────────────────────────────────────
 * Instagram media ids (`pk`) are 19-digit 64-bit integers, e.g.
 * `3912497889073777967`. `Number.MAX_SAFE_INTEGER` is 9007199254740991 (16
 * digits), so a 19-digit id does NOT fit in a float64 mantissa (53 bits vs
 * the ~62 bits the id needs).
 *
 * `JSON.parse` converts every unquoted JSON number to a float64 BEFORE any
 * application code runs. By the time a reviver — or a `String(media.pk)`
 * cast — sees the value, the low-order digits are already gone and
 * unrecoverable:
 *
 *     JSON.parse('{"pk":3912497889073777967}').pk  // → 3912497889073778000
 *     String(3912497889073778000)                  // → "3912497889073778000"
 *
 * The cast produces a perfectly well-formed STRING of the WRONG number. This
 * is why a `typeof id === "string"` assertion proves nothing here, and why
 * the fix has to happen on the raw response body, before `JSON.parse`.
 *
 * Production evidence (2026-07-24, read-only probe over `PublicCreatorVideo`):
 * 8,260 of 14,426 19-digit Instagram ids were the float64-rounded form of the
 * true id (decoded independently from the `postUrl` shortcode via BigInt).
 * 57.3% of stored ids were exactly float64-representable against a ~0.2%
 * chance baseline — TikTok, whose provider quotes its ids, sat at 0.04%.
 * Because the rounded id and the exact id are different strings, the
 * `@@unique([creatorId, platformVideoId])` key did not fire and the same post
 * was stored twice.
 *
 * ─── What this does ───────────────────────────────────────────────────────
 * Scans the RAW response text and wraps every integer literal that cannot
 * survive a float64 round-trip in quotes, then hands the result to
 * `JSON.parse`. Those fields arrive as exact decimal STRINGS; every other
 * value is untouched and keeps its original type.
 *
 * The rule is deliberately minimal — a number is quoted only when
 * `String(Number(token)) !== token`, i.e. only when parsing it as a float64
 * would actually corrupt it. Timestamps (10 digits), view counts, and every
 * other safe integer stay numbers, so no existing consumer sees a type change
 * it did not previously have to handle.
 */

/** `"` */
const QUOTE = 34;
/** `\` */
const BACKSLASH = 92;
/** `-` */
const MINUS = 45;
/** `0` */
const ZERO = 48;
/** `9` */
const NINE = 57;
/** `.` */
const DOT = 46;
/** `e` */
const LOWER_E = 101;
/** `E` */
const UPPER_E = 69;

/**
 * Shortest decimal integer that can exceed `Number.MAX_SAFE_INTEGER`
 * (9007199254740991 — 16 digits). Anything shorter is always safe, so we skip
 * the round-trip check for it.
 */
const MIN_UNSAFE_DIGITS = 16;

/**
 * True when parsing `token` as a float64 would change its value — i.e. when
 * `JSON.parse` would silently corrupt it.
 */
function isPrecisionLosingInteger(token: string): boolean {
  const digits = token.charCodeAt(0) === MINUS ? token.length - 1 : token.length;
  if (digits < MIN_UNSAFE_DIGITS) return false;
  return String(Number(token)) !== token;
}

/**
 * Return `raw` with every precision-losing integer literal wrapped in quotes.
 *
 * String-aware: literals inside JSON strings (including escaped quotes and
 * escaped backslashes) are never touched, and object KEYS are always quoted
 * in valid JSON so a bare digit outside a string can only ever begin a number
 * value. Returns the input unchanged (same reference) when nothing needs
 * quoting, which is the common case for small payloads.
 */
export function quotePrecisionLosingIntegers(raw: string): string {
  const n = raw.length;
  let chunks: string[] | null = null;
  let copiedUpTo = 0;
  let i = 0;
  let inString = false;

  while (i < n) {
    const c = raw.charCodeAt(i);

    if (inString) {
      // Skip the escaped character wholesale so a `\"` never ends the string
      // and a `\\` never swallows the following quote.
      if (c === BACKSLASH) {
        i += 2;
        continue;
      }
      if (c === QUOTE) inString = false;
      i++;
      continue;
    }

    if (c === QUOTE) {
      inString = true;
      i++;
      continue;
    }

    // Outside a string, a `-` or digit can only start a number literal.
    if (c === MINUS || (c >= ZERO && c <= NINE)) {
      const start = i;
      let j = i;
      if (raw.charCodeAt(j) === MINUS) j++;
      while (j < n) {
        const d = raw.charCodeAt(j);
        if (d < ZERO || d > NINE) break;
        j++;
      }

      // A fraction or exponent means the value was never an exact integer to
      // begin with — leave those entirely alone.
      const next = j < n ? raw.charCodeAt(j) : -1;
      const isRealLiteral =
        next === DOT || next === LOWER_E || next === UPPER_E;

      if (!isRealLiteral) {
        const token = raw.slice(start, j);
        if (isPrecisionLosingInteger(token)) {
          chunks ??= [];
          chunks.push(raw.slice(copiedUpTo, start), '"', token, '"');
          copiedUpTo = j;
        }
      }

      // Advance past the whole numeric run (including any fraction/exponent
      // tail) so its digits are never rescanned as a fresh token.
      if (isRealLiteral) {
        j++;
        while (j < n) {
          const d = raw.charCodeAt(j);
          const isTail =
            (d >= ZERO && d <= NINE) ||
            d === DOT ||
            d === LOWER_E ||
            d === UPPER_E ||
            d === MINUS ||
            d === 43; // `+`
          if (!isTail) break;
          j++;
        }
      }
      i = j;
      continue;
    }

    i++;
  }

  if (chunks === null) return raw;
  chunks.push(raw.slice(copiedUpTo));
  return chunks.join("");
}

/**
 * `JSON.parse` that preserves 64-bit integer ids as exact decimal strings.
 *
 * Use this instead of `JSON.parse` / `res.json()` for any provider payload
 * that carries platform ids.
 */
export function parseJsonPreservingBigIntegers<T = unknown>(raw: string): T {
  return JSON.parse(quotePrecisionLosingIntegers(raw)) as T;
}

/**
 * Drop-in `transformResponse` for axios that swaps the default `JSON.parse`
 * for the precision-preserving one.
 *
 * Non-JSON bodies (an HTML error page, a plain-text gateway message, an empty
 * body) are returned as the raw string rather than throwing — this mirrors
 * axios's own leniency and keeps the existing error-handling paths, which read
 * `err.response.data?.message`, working unchanged.
 */
export const LOSSLESS_JSON_TRANSFORM = [
  (data: unknown): unknown => {
    if (typeof data !== "string" || data.length === 0) return data;
    try {
      return parseJsonPreservingBigIntegers(data);
    } catch {
      return data;
    }
  },
];
