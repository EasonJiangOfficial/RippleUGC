import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), eval: vi.fn(), rate: vi.fn(), provider: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ sharedRedis: () => mocks, checkRateLimit: mocks.rate }));
vi.mock("../note-translation-provider", async (load) => ({ ...await load<typeof import("../note-translation-provider")>(), translateNoteWithProvider: mocks.provider }));
import { noteTranslationKey, translateEditorNote } from "../note-translation";
const source = { kind: "request", id: "job", field: "original" } as const;
const result = { translatedText: "अनुवाद", sourceLanguage: "en" };
beforeEach(() => { vi.resetAllMocks(); mocks.get.mockResolvedValue(null); mocks.set.mockResolvedValue("OK"); mocks.eval.mockResolvedValue(1); mocks.rate.mockResolvedValue({ allowed: true }); mocks.provider.mockResolvedValue(result); });
it("keys exact content, field, entity, target and version separately", () => {
  const key = noteTranslationKey(source, "Text", "hi");
  expect(key).not.toContain("Text");
  expect(key).not.toBe(noteTranslationKey(source, "Text ", "hi"));
  expect(key).not.toBe(noteTranslationKey(source, "Text", "en"));
  expect(key).not.toBe(noteTranslationKey({ ...source, field: "revision" }, "Text", "hi"));
  expect(key).not.toBe(noteTranslationKey({ ...source, id: "other" }, "Text", "hi"));
});
it("reuses cached translations without provider spend", async () => {
  mocks.get.mockResolvedValue(JSON.stringify(result));
  expect(await translateEditorNote(source, "Text", "hi", "editor")).toEqual(result);
  expect(mocks.provider).not.toHaveBeenCalled();
});
it("coalesces concurrent requests and releases only its own distributed lock", async () => {
  const answers = await Promise.all(Array.from({ length: 12 }, () => translateEditorNote(source, "Text", "hi", "editor")));
  expect(answers).toHaveLength(12);
  expect(mocks.provider).toHaveBeenCalledTimes(1);
  expect(mocks.set).toHaveBeenCalledWith(expect.stringMatching(/:lock$/), expect.any(String), "EX", 60, "NX");
  expect(mocks.eval).toHaveBeenCalledWith(expect.stringContaining("ARGV[1]"), 1, expect.stringMatching(/:lock$/), expect.any(String));
});
it("does not reuse stale text after a revision edit", async () => {
  await translateEditorNote(source, "Before", "hi", "editor");
  await translateEditorNote(source, "After", "hi", "editor");
  expect(mocks.provider).toHaveBeenCalledTimes(2);
});
it("keeps empty input exact and bounds text, rate and cache failures", async () => {
  expect((await translateEditorNote(source, " \n ", "hi", "editor")).translatedText).toBe(" \n ");
  await expect(translateEditorNote(source, "x".repeat(5001), "hi", "editor")).rejects.toThrow("limit");
  mocks.rate.mockResolvedValue({ allowed: false });
  await expect(translateEditorNote(source, "Text", "hi", "editor")).rejects.toThrow("limit");
  expect(mocks.provider).not.toHaveBeenCalled();
  mocks.get.mockRejectedValue(new Error("cache down"));
  await expect(translateEditorNote(source, "Text", "hi", "editor")).rejects.toThrow();
  expect(mocks.provider).not.toHaveBeenCalled();
});
it("does not cache provider failure and allows a clean retry", async () => {
  mocks.provider.mockRejectedValueOnce(new Error("provider timeout"));
  await expect(translateEditorNote(source, "Text", "hi", "editor")).rejects.toThrow();
  expect(mocks.set.mock.calls.filter((args) => !String(args[0]).endsWith(":lock"))).toHaveLength(0);
  expect(await translateEditorNote(source, "Text", "hi", "editor")).toEqual(result);
});
