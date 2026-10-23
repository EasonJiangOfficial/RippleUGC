import { afterAll, beforeAll, expect, it, vi } from "vitest";
import Redis from "ioredis";
import { randomUUID } from "node:crypto";
import { resolveTestRedisUrl } from "./redis";
const state = vi.hoisted(() => ({ redis: null as unknown as Redis, provider: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ sharedRedis: () => state.redis, checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: async () => ({ ok: true }) }));
vi.mock("@/lib/editor/note-translation-provider", async (load) => ({ ...await load<typeof import("@/lib/editor/note-translation-provider")>(), translateNoteWithProvider: state.provider }));
const prefix = `note-translation-proof:${randomUUID()}:`;
beforeAll(async () => {
  state.redis = new Redis(resolveTestRedisUrl(), { keyPrefix: prefix, maxRetriesPerRequest: 1 });
  await state.redis.ping();
});
afterAll(async () => {
  const keys = await state.redis.keys(`${prefix}*`);
  // DEL gets unprefixed names because the client applies only our private prefix.
  if (keys.length) await state.redis.del(...keys.map((key) => key.slice(prefix.length)));
  await state.redis.quit();
});
it("two independent module instances share one provider call and cache; source edits miss", async () => {
  state.provider.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { translatedText: "ترجمہ", sourceLanguage: "en" };
  });
  const first = await import("@/lib/editor/note-translation");
  vi.resetModules();
  const second = await import("@/lib/editor/note-translation");
  const source = { kind: "request", id: randomUUID(), field: "revision" } as const;
  const results = await Promise.all([
    first.translateEditorNote(source, "Original revision", "ur", "test-editor"),
    second.translateEditorNote(source, "Original revision", "ur", "test-editor"),
  ]);
  expect(results).toHaveLength(2);
  expect(state.provider).toHaveBeenCalledTimes(1);
  expect(await state.redis.get(`${first.noteTranslationKey(source, "Original revision", "ur")}:lock`)).toBeNull();
  await second.translateEditorNote(source, "Original revision", "ur", "test-editor");
  expect(state.provider).toHaveBeenCalledTimes(1);
  await first.translateEditorNote(source, "Updated revision", "ur", "test-editor");
  expect(state.provider).toHaveBeenCalledTimes(2);
});
