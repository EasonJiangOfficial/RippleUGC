import { createHash, randomUUID } from "node:crypto";
import { checkRateLimit, sharedRedis } from "@/lib/rate-limit";
import type { Locale } from "@/lib/i18n/locales";
import type { EditorNoteSource } from "./note-translation-source";
import { MAX_NOTE_LENGTH, NOTE_TRANSLATOR_VERSION, TranslationResultSchema, translateNoteWithProvider, type NoteTranslation } from "./note-translation-provider";

const TTL_SECONDS = 7 * 24 * 3600;
const LOCK_SECONDS = 60; // exceeds provider timeout + bounded metering/cache work
const RELEASE = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
const inFlight = new Map<string, Promise<NoteTranslation>>();

export function noteTranslationKey(source: EditorNoteSource, original: string, locale: Locale) {
  const hash = createHash("sha256").update(original).digest("hex");
  const identity = createHash("sha256").update(JSON.stringify(source)).digest("hex");
  return `editor-note:${NOTE_TRANSLATOR_VERSION}:${identity}:${hash}:${locale}`;
}

/** Redis errors fail closed for provider spend. A delayed Redis command can
 * leave only a short-lived lock/cache entry; it cannot trigger a late call. */
async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Translation cache unavailable")), 2500); })]); }
  finally { clearTimeout(timer); }
}

export async function translateEditorNote(source: EditorNoteSource, original: string, locale: Locale, userId: string): Promise<NoteTranslation> {
  if (original.length > MAX_NOTE_LENGTH) throw new Error("Note exceeds translation limit");
  if (!original.trim()) return { translatedText: original, sourceLanguage: "und" };
  const key = noteTranslationKey(source, original, locale);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const task = translateCached();
  inFlight.set(key, task);
  try { return await task; } finally { if (inFlight.get(key) === task) inFlight.delete(key); }

  async function translateCached(): Promise<NoteTranslation> {
    const redis = sharedRedis();
    const read = async () => {
      const cached = await bounded(redis.get(key));
      if (!cached) return null;
      return TranslationResultSchema.parse(JSON.parse(cached));
    };
    const cached = await read();
    if (cached) return cached;
    const token = randomUUID();
    const acquired = await bounded(redis.set(`${key}:lock`, token, "EX", LOCK_SECONDS, "NX"));
    if (!acquired) {
      // Another process already owns the provider call. Wait only for its
      // result, never steal the lock or start a second paid request.
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const result = await read();
        if (result) return result;
      }
      throw new Error("Translation pending");
    }
    try {
      const raced = await read();
      if (raced) return raced;
      for (const [limitKey, maxRequests, windowSec] of [
        [`editor-note-provider:${userId}`, 30, 60],
        [`editor-note-provider-day:${userId}`, 200, 86400],
        ["editor-note-provider-global", 2000, 86400],
      ] as const) {
        const limit = await bounded(checkRateLimit(limitKey, { maxRequests, windowSec, failClosed: true }));
        if (!limit.allowed) throw new Error("Translation limit reached");
      }
      const result = await translateNoteWithProvider(original, locale, userId);
      await bounded(redis.set(key, JSON.stringify(result), "EX", TTL_SECONDS));
      return result;
    } finally {
      await bounded(redis.eval(RELEASE, 1, `${key}:lock`, token)).catch(() => {});
    }
  }
}
