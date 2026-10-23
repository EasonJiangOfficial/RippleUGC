// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";

const calls = vi.hoisted(() => ({ updated: vi.fn(), refresh: vi.fn(), success: vi.fn() }));
vi.mock("@/components/posts/SendClipsAccess", () => ({ useSendClipsAccess: () => ({ allowed: true, hasAssignedEditor: true, editors: [{ userId: "editor", name: "Editor" }], defaultEditorUserId: "editor", editorName: "Editor", poolEligible: false }) }));
vi.mock("@/components/posts/ClipsHandoffPanel", () => ({
  useHasEditAssets: () => ({ hasStoredAssets: true, hasPendingUploads: false }),
}));
vi.mock("@/components/posts/use-awaiting-editor", () => ({ useAwaitingEditorRefresh: () => calls.refresh }));
vi.mock("@/components/credits/use-credit-balance", () => ({ useCreditBalance: () => ({ balance: null }), credits: (x: number) => x }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ success: calls.success, info: vi.fn() }) }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const response = (ok = true) => ({ ok, json: async () => ok ? { creativePhase: "EDITING", editorState: "PENDING" } : { error: "Old post refused" } }) as Response;
const ui = (postId: string | null, ensurePostId?: () => Promise<string | null>) => <SendClipsToEditorButton referenceVideoId="ref-1" postId={postId} ensurePostId={ensurePostId} creativePhase="NOT_STARTED" hasVideo size="panel" onUpdated={calls.updated} />;
const send = () => fireEvent.click(screen.getByRole("button", { name: /Send clips to Editor/i }));
beforeEach(() => { vi.clearAllMocks(); });

it.each([true, false])("ignores an old post handoff response after another post is selected (ok=%s)", async (ok) => {
  const pending = deferred<Response>();
  vi.stubGlobal("fetch", vi.fn(() => pending.promise));
  const view = render(ui("post-A"));
  send();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  view.rerender(ui("post-B"));
  await act(async () => pending.resolve(response(ok)));
  expect(calls.updated).not.toHaveBeenCalled();
  expect(calls.refresh).not.toHaveBeenCalled();
  expect(calls.success).not.toHaveBeenCalled();
  expect(screen.queryByText("Old post refused")).toBeNull();
});

it("does not unlock a new post's pending send when the old response arrives", async () => {
  const old = deferred<Response>();
  const next = deferred<Response>();
  vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise));
  const view = render(ui("post-A"));
  send();
  view.rerender(ui("post-B"));
  send();
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => old.resolve(response()));
  expect(screen.getByRole("button", { name: /Sending/i })).toBeDisabled();
  expect(calls.updated).not.toHaveBeenCalled();
  await act(async () => next.resolve(response()));
  expect(calls.updated).toHaveBeenCalledTimes(1);
});

it("does not run local callbacks after unmount", async () => {
  const pending = deferred<Response>();
  vi.stubGlobal("fetch", vi.fn(() => pending.promise));
  const view = render(ui("post-A"));
  send();
  view.unmount();
  await act(async () => pending.resolve(response()));
  expect(calls.updated).not.toHaveBeenCalled();
  expect(calls.refresh).not.toHaveBeenCalled();
});

it.each(["created-draft", "another-post"])("checks draft creation belongs to the current post (%s)", async (selectedPost) => {
  const creation = deferred<string | null>();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
  const ensure = () => creation.promise;
  const view = render(ui(null, ensure));
  send();
  view.rerender(ui(selectedPost, ensure));
  await act(async () => creation.resolve("created-draft"));
  expect(fetch).toHaveBeenCalledTimes(selectedPost === "created-draft" ? 1 : 0);
  expect(calls.updated).toHaveBeenCalledTimes(selectedPost === "created-draft" ? 1 : 0);
});
