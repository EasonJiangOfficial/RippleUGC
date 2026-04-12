/**
 * Comment pool for the engagement bot.
 *
 * 120+ generic Gen-Z style comments across multiple "voices" (hype, relatable,
 * question, short-react, emoji-only). The pool is partitioned into sub-pools
 * so that per-account rotation can emphasize one voice per account — making
 * account comment histories look distinct even though they share the pool.
 *
 * Key anti-detection properties:
 *   - Pool is 120+ entries vs. the previous 9 (way less repetition per session)
 *   - Per-account voice bias means Account A mostly hypes, Account B mostly
 *     asks questions, etc. — so comment text doesn't cluster across accounts
 *   - Deterministic per-seed selection (same account uses the same voice)
 *   - Custom campaign comments are still supported and get merged in
 */
import { seededRng } from "./fingerprint";

// ─── Pools ──────────────────────────────────────────────────────────────────

// Hype / fire / this slaps
const HYPE_COMMENTS: readonly string[] = [
  "shi is fire 🔥🔥",
  "dayuuum so inspiring",
  "Legend 🐐",
  "Obsessed with this content 😭",
  "this slaps ngl",
  "no cuz this is elite",
  "THE BEST 🙌",
  "OK this is actually insane",
  "banger after banger",
  "top tier content fr",
  "crazy work 🔥",
  "shi went hard",
  "low key a masterpiece",
  "no notes",
  "W post",
  "big W 🙌",
  "shi is unreal",
  "ur shi is insane",
  "this hits different",
  "elite shi",
  "fire drop 🔥",
  "absolute W",
  "this is it chief",
  "OK I see u",
  "goated 🐐",
  "crazy good",
];

// Relatable / real / mood
const RELATABLE_COMMENTS: readonly string[] = [
  "naw fr tho thats valid 🙌",
  "love this shi so relatable ❤️",
  "Can't stop watching this shi is sick👀",
  "felt this in my soul",
  "why is this me tho 😭",
  "me every single day",
  "painfully relatable",
  "this is literally me",
  "fr fr",
  "you said it best",
  "everyone needed this",
  "finally someone said it",
  "this is the truth",
  "real talk tho",
  "ur speaking to my soul rn",
  "im screaming this is so accurate",
  "me too bestie 😭",
  "its the way i felt this",
  "this is so me core",
  "said what needed saying",
  "mood honestly",
  "big mood",
  "too real",
  "this is literally us",
];

// Underrated / deserves more
const UNDERRATED_COMMENTS: readonly string[] = [
  "shi deserves more views 🚀",
  "ur shi is underrated 👑",
  "why does this not have more likes",
  "algorithm needs to catch up",
  "this should be viral",
  "u should have millions of followers fr",
  "why is no one talking about this",
  "sleeper account alert 👀",
  "hidden gem",
  "u the best kept secret rn",
  "more ppl need to see this",
  "ur growing fast I can tell",
  "early gang",
  "ill be that one that was here early",
  "this gonna blow up watch",
  "bookmarking before it goes viral",
];

// Question / curious
const QUESTION_COMMENTS: readonly string[] = [
  "wait how",
  "pls drop the part 2",
  "need a tutorial asap",
  "where is this",
  "whats the song 😭",
  "how do u do this",
  "teach me pls",
  "need more like this",
  "part 2 when",
  "do a follow up",
  "wait explain",
  "whats the setup",
  "u gotta break this down",
  "drop the deets",
  "what app is that",
  "which one this time",
  "how long did this take",
];

// Short / single-word reactions
const SHORT_REACTS: readonly string[] = [
  "insane",
  "crazy",
  "wowww",
  "okayyy",
  "yessss",
  "iconic",
  "cinema",
  "actually",
  "respectfully,",
  "no bc",
  "literally",
  "unreal",
  "unmatched",
  "unbelievable",
  "speechless",
  "incredible",
  "thank u",
  "needed this",
  "saved",
];

// Emoji-heavy / emoji-only
const EMOJI_COMMENTS: readonly string[] = [
  "🔥🔥🔥",
  "😭😭😭",
  "🙌🙌",
  "👑👑",
  "💯💯",
  "🐐🐐",
  "🚀🚀",
  "❤️❤️",
  "😳😳",
  "🥹🥹",
  "👀👀",
  "🤯🤯",
  "💪💪",
  "✨✨",
  "🫶",
  "⚡️",
  "😤😤",
  "🙏🙏",
];

/**
 * Voice categories. Each account gets a weighted bias toward one voice,
 * producing distinct comment patterns across the account fleet.
 */
const VOICES = {
  hype: HYPE_COMMENTS,
  relatable: RELATABLE_COMMENTS,
  underrated: UNDERRATED_COMMENTS,
  question: QUESTION_COMMENTS,
  short: SHORT_REACTS,
  emoji: EMOJI_COMMENTS,
} as const;

type VoiceKey = keyof typeof VOICES;
const VOICE_KEYS = Object.keys(VOICES) as readonly VoiceKey[];

/**
 * All default comments combined. Order preserved across platform restarts
 * for stable behaviour (tests depend on length).
 */
export const DEFAULT_COMMENTS: readonly string[] = [
  ...HYPE_COMMENTS,
  ...RELATABLE_COMMENTS,
  ...UNDERRATED_COMMENTS,
  ...QUESTION_COMMENTS,
  ...SHORT_REACTS,
  ...EMOJI_COMMENTS,
];

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Pick a random comment from the full default pool (merged with custom
 * campaign comments if provided). Uniform weighting across the whole pool.
 *
 * For per-account voice biasing, use {@link pickCommentForAccount}.
 */
export function pickRandomComment(
  customComments?: readonly string[]
): string {
  const pool =
    customComments && customComments.length > 0
      ? [...DEFAULT_COMMENTS, ...customComments]
      : DEFAULT_COMMENTS;

  const index = Math.floor(Math.random() * pool.length);
  return pool[index];
}

/**
 * Pick a comment for a specific account. The account's fingerprint seed
 * determines its "voice" bias — 70% of comments come from the primary
 * voice, 30% from the full pool — so the account's comment history looks
 * like a distinct persona instead of a uniform sample of the whole pool.
 *
 * Within a voice, the actual selection is random each call (not seeded) so
 * comments don't repeat exactly in sequence.
 *
 * Custom comments, if provided, are appended to the full-pool fallback
 * (never to the primary voice) so they stay easy to spot in testing.
 */
export function pickCommentForAccount(
  seed: string | null | undefined,
  customComments?: readonly string[]
): string {
  const effectiveSeed = seed && seed.length > 0 ? seed : "default";
  // Use a seeded RNG just to select the voice — the actual comment choice
  // within the voice stays random each call.
  const voiceRng = seededRng(`${effectiveSeed}:voice`);
  const primaryVoice = VOICE_KEYS[Math.floor(voiceRng() * VOICE_KEYS.length)];
  const primaryPool = VOICES[primaryVoice];

  // 70% pick from primary voice, 30% pick from full pool
  if (Math.random() < 0.7) {
    return primaryPool[Math.floor(Math.random() * primaryPool.length)];
  }
  const fallback =
    customComments && customComments.length > 0
      ? [...DEFAULT_COMMENTS, ...customComments]
      : DEFAULT_COMMENTS;
  return fallback[Math.floor(Math.random() * fallback.length)];
}

/**
 * Returns the primary voice key for an account seed. Exposed for testing
 * and debugging (lets us verify two different seeds map to different voices
 * often enough).
 */
export function getAccountVoice(seed: string | null | undefined): VoiceKey {
  const effectiveSeed = seed && seed.length > 0 ? seed : "default";
  const voiceRng = seededRng(`${effectiveSeed}:voice`);
  return VOICE_KEYS[Math.floor(voiceRng() * VOICE_KEYS.length)];
}

/**
 * Get the full merged comment pool (defaults + optional custom). Exposed
 * for testing / UI preview ("what might this account post").
 */
export function getCommentPool(
  customComments?: readonly string[]
): readonly string[] {
  if (customComments && customComments.length > 0) {
    return [...DEFAULT_COMMENTS, ...customComments];
  }
  return DEFAULT_COMMENTS;
}
