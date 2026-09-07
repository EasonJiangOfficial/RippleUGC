/**
 * lib/discord/trending/chunk.ts — the Discord transcript chunker (U2 of
 * tmp/PLAN-discord-trending-drops.md).
 *
 * Discord caps a single message at 2,000 characters (`MAX_DISCORD_MESSAGE_LENGTH`).
 * `chunkTranscript` splits a transcript into chunks under that cap.
 *
 * TWO SAFETY PROPERTIES, deliberately NOT the same strength:
 *
 *   1. NEVER split a UTF-16 surrogate pair. This is a HARD constraint —
 *      splitting one produces a lone surrogate, which is invalid text (not
 *      merely ugly). Enforced unconditionally, even in the pathological
 *      fallback path below.
 *   2. PREFER not to split inside an open ```code fence```. This is
 *      BEST-EFFORT — an UNTERMINATED fence (the transcript opens one and
 *      never closes it) makes "outside the fence" impossible to find for
 *      the remainder of the string, so the fallback hard-cut accepts
 *      splitting it rather than looping forever or refusing to chunk.
 *
 * DETERMINISM (the resume invariant, plan §4.6): this is a pure function of
 * its input string — no Date.now, no Math.random, no I/O — so re-chunking
 * the same transcript after a crash/resume reproduces IDENTICAL boundaries,
 * which is what makes `chunksSent`-based resume (lib/discord/trending/deliver.ts)
 * correct rather than merely plausible.
 *
 * ponytail: grapheme-cluster safety (combining marks, ZWJ emoji sequences)
 * is NOT attempted — only UTF-16 surrogate-pair safety (a correctness bug)
 * is hard-enforced. A combining mark split from its base character is a
 * cosmetic wrinkle, not corrupted text. Upgrade path if it ever bites:
 * `Intl.Segmenter({ granularity: "grapheme" })` boundary lookups instead of
 * the raw index math below.
 */

/** Discord's hard cap on a single message's `content` length. */
export const MAX_DISCORD_MESSAGE_LENGTH = 2000;

const FENCE_MARKER = "```";

/** Every index in `text` where a ``` fence marker starts, in ascending order. */
function fenceMarkerPositions(text: string): number[] {
  const positions: number[] = [];
  let i = 0;
  for (;;) {
    const found = text.indexOf(FENCE_MARKER, i);
    if (found === -1) break;
    positions.push(found);
    i = found + FENCE_MARKER.length;
  }
  return positions;
}

/** Count of fence-marker positions strictly before `index`, via binary search
 *  (positions are ascending) — avoids re-scanning the whole string per
 *  boundary candidate during the backward search below. */
function fenceMarkersBefore(positions: number[], index: number): number {
  let lo = 0;
  let hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (positions[mid] < index) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** True if splitting `text` at `index` (as `text.slice(0,index)` /
 *  `text.slice(index)`) lands inside an OPEN fence — an odd number of
 *  ``` markers precede it. */
function insideFence(positions: number[], index: number): boolean {
  return fenceMarkersBefore(positions, index) % 2 === 1;
}

/** True if splitting `text` at `index` would separate a UTF-16 surrogate
 *  pair — i.e. the character immediately before `index` is a high surrogate
 *  (its low-surrogate partner is the character at `index`, about to be cut
 *  into the next chunk on its own). This is the ONLY hard constraint. */
function splitsSurrogatePair(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const before = text.charCodeAt(index - 1);
  return before >= 0xd800 && before <= 0xdbff;
}

const PARAGRAPH_BREAK = "\n\n";

/**
 * Find the best boundary to end a chunk at, searching `(start, limit]`
 * (never `start` itself — that would produce an empty chunk). Preference
 * order: paragraph break > sentence end > whitespace > hard cut. Within a
 * tier, the candidate CLOSEST TO `limit` wins (maximizes chunk size).
 * Every returned index is guaranteed to satisfy `splitsSurrogatePair() === false`.
 */
function findBoundary(
  text: string,
  start: number,
  limit: number,
  fencePositions: number[],
): number {
  let sentenceCandidate = -1;
  let whitespaceCandidate = -1;

  for (let i = limit; i > start; i--) {
    if (splitsSurrogatePair(text, i)) continue;
    if (insideFence(fencePositions, i)) continue;

    const before = text[i - 1];

    // Paragraph break: text[i-2..i) === "\n\n". Highest priority — closest
    // to `limit` wins immediately since we're scanning limit -> start.
    if (i >= start + 2 && text.slice(i - 2, i) === PARAGRAPH_BREAK) {
      return i;
    }

    if (sentenceCandidate === -1 && /[.!?]/.test(before) && /\s/.test(text[i] ?? " ")) {
      sentenceCandidate = i;
    }

    if (whitespaceCandidate === -1 && /\s/.test(before)) {
      whitespaceCandidate = i;
    }
  }

  if (sentenceCandidate !== -1) return sentenceCandidate;
  if (whitespaceCandidate !== -1) return whitespaceCandidate;

  // No safe non-fence boundary in (start, limit] — e.g. thousands of chars
  // with no whitespace, or every candidate sits inside an unterminated
  // fence. Fall back to a hard cut at `limit`, backing off ONLY for
  // surrogate-pair safety (the one non-negotiable constraint).
  let cut = limit;
  while (cut > start + 1 && splitsSurrogatePair(text, cut)) cut--;
  return cut;
}

/**
 * Split `text` into chunks, each `<= MAX_DISCORD_MESSAGE_LENGTH` chars, that
 * concatenate back to the exact original string. Returns `[]` for an empty
 * transcript (nothing to send).
 */
export function chunkTranscript(text: string): string[] {
  if (text.length === 0) return [];

  const fencePositions = fenceMarkerPositions(text);
  const chunks: string[] = [];
  let pos = 0;

  while (pos < text.length) {
    const remaining = text.length - pos;
    if (remaining <= MAX_DISCORD_MESSAGE_LENGTH) {
      chunks.push(text.slice(pos));
      break;
    }
    const limit = pos + MAX_DISCORD_MESSAGE_LENGTH;
    const boundary = findBoundary(text, pos, limit, fencePositions);
    chunks.push(text.slice(pos, boundary));
    pos = boundary;
  }

  return chunks;
}
