import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), queue: vi.fn(), planner: vi.fn() }));
vi.mock("@/lib/editor/auth", () => ({ requireEditor: mocks.auth }));
vi.mock("@/lib/editor/request-queue", () => ({ getEditorRequestQueue: mocks.queue }));
vi.mock("@/lib/editor/planner", () => ({ getEditorPlanner: mocks.planner }));
import { loadEditorNote } from "../note-translation-source";
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ userId: "editor", brandId: "org", creatorUserIds: ["assigned"] });
  mocks.queue.mockResolvedValue({ available: [], claimed: [], delivered: [], lapsed: [] });
  mocks.planner.mockResolvedValue({ posts: [] });
});
it.each(["available", "claimed", "delivered", "lapsed"])("reads original and revision from the existing scoped %s projection", async (bucket) => {
  const queue = { available: [], claimed: [], delivered: [], lapsed: [], [bucket]: [{ id: "job", notes: "  Original\n", latestRevisionNote: " Revision\n" }] };
  mocks.queue.mockResolvedValue(queue);
  expect(await loadEditorNote({ kind: "request", id: "job", field: "original" })).toMatchObject({ original: "  Original\n" });
  expect(await loadEditorNote({ kind: "request", id: "job", field: "revision" })).toMatchObject({ original: " Revision\n" });
  expect(mocks.queue).toHaveBeenCalledWith("editor", "org");
});
it("denies a request not visible in the current queue (including another editor's claim)", async () => {
  const result = await loadEditorNote({ kind: "request", id: "hidden", field: "original" });
  expect(result.error?.status).toBe(404);
});
it("uses current direct assignments and never treats scripts/captions as editing notes", async () => {
  mocks.planner.mockResolvedValue({ posts: [{ id: "post", latestRevisionNote: "  Revision\n" }] });
  expect(await loadEditorNote({ kind: "post", id: "post", field: "revision" })).toMatchObject({ original: "  Revision\n" });
  expect(mocks.planner).toHaveBeenCalledWith(["assigned"]);
  expect((await loadEditorNote({ kind: "post", id: "post", field: "original" })).error?.status).toBe(404);
  expect((await loadEditorNote({ kind: "post", id: "unassigned", field: "revision" })).error?.status).toBe(404);
});
it("does not load any source for a non-editor", async () => {
  mocks.auth.mockResolvedValue({ error: Response.json({}, { status: 403 }) });
  expect((await loadEditorNote({ kind: "request", id: "job", field: "original" })).error?.status).toBe(403);
  expect(mocks.queue).not.toHaveBeenCalled();
});
