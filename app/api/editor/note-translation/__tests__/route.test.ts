import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ load: vi.fn(), translate: vi.fn(), rate: vi.fn() }));
vi.mock("@/lib/editor/note-translation-source", () => ({ loadEditorNote: mocks.load }));
vi.mock("@/lib/editor/note-translation", () => ({ translateEditorNote: mocks.translate }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.rate }));
import { POST } from "../route";
const original = "  Keep it fast.\n00:04  ";
const request = (extra = {}) => new Request("http://localhost/api/editor/note-translation", { method: "POST", body: JSON.stringify({ kind: "request", id: "job", field: "original", locale: "hi", ...extra }) });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.load.mockResolvedValue({ userId: "editor", original });
  mocks.translate.mockResolvedValue({ translatedText: "तेज़ रखें।", sourceLanguage: "en" });
  mocks.rate.mockResolvedValue({ allowed: true });
});
it.each([401, 403, 404])("never calls translation/cache for unauthorized source %s", async (status) => {
  mocks.load.mockResolvedValue({ error: Response.json({}, { status }) });
  expect((await POST(request())).status).toBe(status);
  expect(mocks.translate).not.toHaveBeenCalled();
});
it("rejects arbitrary client notes and unsupported languages", async () => {
  expect((await POST(request({ notes: "secret arbitrary text" }))).status).toBe(400);
  expect((await POST(request({ locale: "fr" }))).status).toBe(400);
  expect(mocks.load).not.toHaveBeenCalled();
});
it.each(["en", "hi", "tl", "ur", "id"])("supports %s and preserves exact source", async (locale) => {
  const result = await POST(request({ locale }));
  expect(result.headers.get("Cache-Control")).toContain("no-store");
  expect(await result.json()).toMatchObject({ original, targetLocale: locale });
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(mocks.translate.mock.calls[0][1]).toBe(original);
});
it("rechecks authorization after cache/provider completion", async () => {
  mocks.load.mockResolvedValueOnce({ userId: "editor", original }).mockResolvedValueOnce({ error: Response.json({}, { status: 404 }) });
  expect((await POST(request())).status).toBe(404);
});
it("rejects a changed revision after translation", async () => {
  mocks.load.mockResolvedValueOnce({ userId: "editor", original }).mockResolvedValueOnce({ userId: "editor", original: "New feedback" });
  expect((await POST(request({ field: "revision" }))).status).toBe(409);
});
it("fails safely on rate limits and provider errors", async () => {
  mocks.rate.mockResolvedValueOnce({ allowed: false });
  expect((await POST(request())).status).toBe(429);
  expect(mocks.translate).not.toHaveBeenCalled();
  mocks.translate.mockRejectedValue(new Error("private provider body"));
  const result = await POST(request());
  expect(result.status).toBe(503);
  expect(await result.text()).not.toContain("private provider body");
});
