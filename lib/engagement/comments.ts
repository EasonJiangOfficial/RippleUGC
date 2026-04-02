/**
 * Comment pool for the engagement bot.
 * ~20 predefined generic comments + support for custom per-campaign comments.
 */

const DEFAULT_COMMENTS: readonly string[] = [
  "Love this! 🔥",
  "This is amazing! 🙌",
  "So good!! 💯",
  "Wow, great content! 👏",
  "Need more of this! 😍",
  "This is fire 🔥🔥",
  "Absolutely love this ❤️",
  "So inspiring! ✨",
  "This made my day 😊",
  "Incredible work! 💪",
  "Can't stop watching this 👀",
  "This deserves more views! 🚀",
  "Obsessed with this content 😭",
  "Keep creating! 🎬",
  "This is everything 💫",
  "So underrated! 👑",
  "Vibes are immaculate ✨",
  "Saved this for later 🔖",
  "The quality is insane 🤯",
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
