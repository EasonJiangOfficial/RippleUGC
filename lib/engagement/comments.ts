/**
 * Comment pool for the engagement bot.
 * ~20 predefined generic comments + support for custom per-campaign comments.
 */

const DEFAULT_COMMENTS: readonly string[] = [
  "naw fr tho thats valid 🙌",
  "shi is fire 🔥🔥",
  "love this shi so relatable ❤️",
  "dayuuum so inspiring",
  "Can't stop watching this shi is sick👀",
  "shi deserves more views 🚀",
  "Obsessed with this content 😭",
  "ur shi is underrated 👑",
  "Legend 🐐",
] as const;

/**
 * Pick a random comment from the pool.
 * If custom campaign comments are provided, they're merged with the defaults.
 */
export function pickRandomComment(
  customComments?: readonly string[]
): string {
  const pool =
    customComments && customComments.length > 0
      ? [...DEFAULT_COMMENTS, ...customComments]
      : [...DEFAULT_COMMENTS];

  const index = Math.floor(Math.random() * pool.length);
  return pool[index];
}

/**
 * Get the full comment pool (defaults + optional custom).
 */
export function getCommentPool(
  customComments?: readonly string[]
): readonly string[] {
  if (customComments && customComments.length > 0) {
    return [...DEFAULT_COMMENTS, ...customComments];
  }
  return DEFAULT_COMMENTS;
}
