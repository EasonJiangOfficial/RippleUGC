// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { ClipsHandoffPanel, useHasEditAssets } from "../ClipsHandoffPanel";
import { RawClipsArea } from "../RawClipsArea";
const mocks = vi.hoisted(() => ({ upload: vi.fn(), remove: vi.fn() }));
vi.mock("@/components/posts/SendClipsAccess", () => ({ useSendClipsAccess: () => ({ status: "ready", allowed: true, autoEditingEnabled: true, editors: [], editorName: null }) }));
vi.mock("@/lib/upload/edit-asset-upload", () => ({ uploadEditAssetFile: mocks.upload, deleteEditAsset: mocks.remove, isUploadCancelled: () => false }));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
const asset = { id: "stored", filename: "clip.mp4", kind: "VIDEO", sizeBytes: 4, uploadedAt: "2026-09-07T12:00:00Z" };
const uploaded = { ...asset, assetId: asset.id };
const json = (assets: unknown[]) => ({ ok: true, json: async () => ({ assets }) });
function Ready() {
  const assets = useHasEditAssets();
  return (
    <button disabled={!assets?.hasStoredAssets || assets.hasPendingUploads}>
      Send stored files
    </button>
  );
}
function panel(postId: string | null, ensurePostId?: () => Promise<string | null>) { return <ClipsHandoffPanel postId={postId} ensurePostId={ensurePostId}><Ready /></ClipsHandoffPanel>; }
function pick(...files: File[]) {
  fireEvent.change(screen.getByTestId("clips-file-input"), {
    target: {
      files: files.length > 0
        ? files
        : [new File(["clip"], "clip.mp4", { type: "video/mp4" })],
    },
  });
}
beforeEach(() => { vi.clearAllMocks(); mocks.remove.mockResolvedValue(undefined); });
it.each(["during upload", "after confirmation"])("keeps a draft's file when an old empty list returns %s", async (when) => {
  const list = deferred<ReturnType<typeof json>>(); const upload = deferred<typeof uploaded>();
  vi.stubGlobal("fetch", vi.fn(() => list.promise)); mocks.upload.mockReturnValue(upload.promise);
  render(panel(null, async () => "new-post")); pick();
  await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
  if (when === "after confirmation") await act(async () => upload.resolve(uploaded));
  await act(async () => list.resolve(json([])));
  expect(screen.getAllByTestId("clips-asset-row")).toHaveLength(1);
  if (when === "during upload") await act(async () => upload.resolve(uploaded));
  expect(screen.getByRole("button", { name: "Send stored files" })).not.toBeDisabled();
  expect(screen.getAllByTestId("clips-asset-row")).toHaveLength(1);
});
it("keeps every file from the first multi-file selection when the new draft's empty list returns mid-batch", async () => {
  const list = deferred<ReturnType<typeof json>>();
  const first = deferred<typeof uploaded>();
  const second = deferred<typeof uploaded>();
  vi.stubGlobal("fetch", vi.fn(() => list.promise));
  mocks.upload
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);

  render(panel(null, async () => "new-post"));
  pick(
    new File(["one"], "one.mp4", { type: "video/mp4" }),
    new File(["two"], "two.mp4", { type: "video/mp4" }),
  );

  await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
  expect(screen.getAllByTestId("clips-asset-row")).toHaveLength(2);
  await act(async () => first.resolve({ ...uploaded, assetId: "one", filename: "one.mp4" }));
  await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));

  await act(async () => list.resolve(json([])));
  expect(screen.getAllByTestId("clips-asset-row")).toHaveLength(2);

  await act(async () => second.resolve({ ...uploaded, assetId: "two", filename: "two.mp4" }));
  expect(screen.getByText("one.mp4")).toBeTruthy();
  expect(screen.getByText("two.mp4")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send stored files" })).not.toBeDisabled();
});
it("keeps the real raw-clips area mounted while its newly created draft is loading", async () => {
  const row = deferred<ReturnType<typeof json>>();
  const request = deferred<ReturnType<typeof json>>();
  const assets = deferred<ReturnType<typeof json>>();
  const first = deferred<typeof uploaded>();
  const second = deferred<typeof uploaded>();
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const path = String(url);
    if (path.endsWith("/edit-request")) return request.promise;
    if (path.endsWith("/edit-assets")) return assets.promise;
    return row.promise;
  }));
  mocks.upload
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);

  function DraftHarness() {
    const [postId, setPostId] = useState<string | null>(null);
    const ensurePostId = async () => {
      setPostId("created-post");
      return "created-post";
    };
    return (
      <RawClipsArea postId={postId} ensurePostId={ensurePostId}>
        <Ready />
      </RawClipsArea>
    );
  }

  render(<DraftHarness />);
  pick(
    new File(["one"], "one.mp4", { type: "video/mp4" }),
    new File(["two"], "two.mp4", { type: "video/mp4" }),
  );

  await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
  expect(screen.getAllByTestId("clips-asset-row")).toHaveLength(2);
  await act(async () => first.resolve({ ...uploaded, assetId: "one", filename: "one.mp4" }));
  await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));
  await act(async () => second.resolve({ ...uploaded, assetId: "two", filename: "two.mp4" }));

  expect(screen.getByText("one.mp4")).toBeTruthy();
  expect(screen.getByText("two.mp4")).toBeTruthy();
  await act(async () => {
    row.resolve(json([]));
    request.resolve(json([]));
    assets.resolve(json([]));
  });
});
it("does not show the uploader while an initially existing final post is loading", async () => {
  const row = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
  const request = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) =>
    String(url).endsWith("/edit-request") ? request.promise : row.promise,
  ));

  render(
    <RawClipsArea postId="existing-post">
      <Ready />
    </RawClipsArea>,
  );

  expect(screen.queryByTestId("raw-clips-area")).toBeNull();
  expect(screen.queryByTestId("clips-file-input")).toBeNull();

  await act(async () => {
    row.resolve({
      ok: true,
      json: async () => ({
        creativePhase: "NOT_STARTED",
        videoId: "final-video",
        editedVideoId: null,
      }),
    });
    request.resolve({ ok: true, json: async () => ({ request: null }) });
  });
  expect(screen.queryByTestId("clips-file-input")).toBeNull();
});
it("does not expose an externally selected post while another draft creation is pending", async () => {
  const draft = deferred<string | null>();
  const row = deferred<ReturnType<typeof json>>();
  const request = deferred<ReturnType<typeof json>>();
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) =>
    String(url).endsWith("/edit-request") ? request.promise : row.promise,
  ));

  function SwitchingHarness() {
    const [postId, setPostId] = useState<string | null>(null);
    return (
      <>
        <button onClick={() => setPostId("existing-b")}>Open existing post</button>
        <RawClipsArea postId={postId} ensurePostId={() => draft.promise}>
          <Ready />
        </RawClipsArea>
      </>
    );
  }

  render(<SwitchingHarness />);
  pick(
    new File(["one"], "one.mp4", { type: "video/mp4" }),
    new File(["two"], "two.mp4", { type: "video/mp4" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open existing post" }));

  expect(screen.getByTestId("raw-clips-area")).not.toBeVisible();
  expect(screen.queryByRole("heading", { name: /Raw clips/i })).toBeNull();
  expect(screen.queryByTestId("clips-file-input")).toBeNull();
  await act(async () => draft.resolve("created-a"));
  expect(screen.getByTestId("raw-clips-area")).not.toBeVisible();
  expect(screen.queryByRole("heading", { name: /Raw clips/i })).toBeNull();
  expect(screen.queryByTestId("clips-file-input")).toBeNull();
  expect(mocks.upload).not.toHaveBeenCalled();

  await act(async () => {
    row.resolve(json([]));
    request.resolve(json([]));
  });
});
it("hides the whole shell synchronously when a settled draft switches to an unresolved final post", async () => {
  const nextRow = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
  const nextRequest = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const path = String(url);
    if (path.includes("existing-b") && path.endsWith("/edit-request")) {
      return nextRequest.promise;
    }
    if (path.includes("existing-b")) return nextRow.promise;
    if (path.endsWith("/edit-assets")) return Promise.resolve(json([]));
    if (path.endsWith("/edit-request")) {
      return Promise.resolve({ ok: true, json: async () => ({ request: null }) });
    }
    return Promise.resolve({
      ok: true,
      json: async () => ({ creativePhase: "NOT_STARTED", videoId: null, editedVideoId: null }),
    });
  }));

  function SettledSwitchHarness() {
    const [postId, setPostId] = useState("created-a");
    return (
      <>
        <button onClick={() => setPostId("existing-b")}>Open final post</button>
        <RawClipsArea postId={postId}>
          <Ready />
        </RawClipsArea>
      </>
    );
  }

  render(<SettledSwitchHarness />);
  await screen.findByTestId("clips-file-input");
  fireEvent.click(screen.getByRole("button", { name: "Open final post" }));

  expect(screen.getByTestId("raw-clips-area")).not.toBeVisible();
  expect(screen.queryByRole("heading", { name: /Raw clips/i })).toBeNull();
  expect(screen.queryByTestId("clips-file-input")).toBeNull();

  await act(async () => {
    nextRow.resolve({
      ok: true,
      json: async () => ({
        creativePhase: "NOT_STARTED",
        videoId: "final-video",
        editedVideoId: null,
      }),
    });
    nextRequest.resolve({ ok: true, json: async () => ({ request: null }) });
  });
  expect(screen.queryByTestId("raw-clips-area")).toBeNull();
  expect(screen.queryByRole("heading", { name: /Raw clips/i })).toBeNull();
});
it("does not render an awaiting post's stale card or cancel after switching posts", async () => {
  const nextRow = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
  const nextRequest = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const path = String(url);
    if (path.includes("existing-b") && path.endsWith("/edit-request")) {
      return nextRequest.promise;
    }
    if (path.includes("existing-b")) return nextRow.promise;
    if (path.endsWith("/edit-request")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          request: {
            id: "request-a",
            state: "AVAILABLE",
            creditsCharged: 4,
            claimDeadlineAt: "2026-09-14T12:00:00Z",
            deliveryDeadlineAt: null,
            editor: null,
          },
        }),
      });
    }
    return Promise.resolve({
      ok: true,
      json: async () => ({ creativePhase: "NOT_STARTED", videoId: null, editedVideoId: null }),
    });
  }));

  function AwaitingSwitchHarness() {
    const [postId, setPostId] = useState("awaiting-a");
    return (
      <>
        <button onClick={() => setPostId("existing-b")}>Open next post</button>
        <RawClipsArea postId={postId}>
          <Ready />
        </RawClipsArea>
      </>
    );
  }

  render(<AwaitingSwitchHarness />);
  await screen.findByTestId("awaiting-final-video");
  expect(screen.getByTestId("awaiting-final-video-cancel")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open next post" }));

  expect(screen.queryByTestId("awaiting-final-video")).toBeNull();
  expect(screen.queryByTestId("awaiting-final-video-cancel")).toBeNull();
  expect(screen.getByTestId("raw-clips-area")).not.toBeVisible();
  expect(screen.queryByRole("heading", { name: /Raw clips/i })).toBeNull();

  await act(async () => {
    nextRow.resolve({
      ok: true,
      json: async () => ({
        creativePhase: "NOT_STARTED",
        videoId: "final-video",
        editedVideoId: null,
      }),
    });
    nextRequest.resolve({ ok: true, json: async () => ({ request: null }) });
  });
  expect(screen.queryByTestId("awaiting-final-video")).toBeNull();
  expect(screen.queryByTestId("raw-clips-area")).toBeNull();
});
it("does not carry files or an old upload completion into another post", async () => {
  const upload = deferred<typeof uploaded>(); mocks.upload.mockReturnValue(upload.promise);
  vi.stubGlobal("fetch", vi.fn(async () => json([])));
  const view = render(panel("first")); await act(async () => {}); pick();
  await waitFor(() => expect(mocks.upload).toHaveBeenCalled());
  view.rerender(panel("second")); await act(async () => upload.resolve(uploaded));
  expect(screen.queryByTestId("clips-asset-row")).toBeNull();
  expect(screen.getByRole("button", { name: "Send stored files" })).toBeDisabled();
});

it("does not resurrect a removed upload when its old list arrives", async () => {
  const list = deferred<ReturnType<typeof json>>();
  vi.stubGlobal("fetch", vi.fn(() => list.promise)); mocks.upload.mockResolvedValue(uploaded);
  render(panel("post")); pick();
  await waitFor(() => expect(screen.getByRole("button", { name: "Remove clip.mp4" })).not.toBeDisabled());
  fireEvent.click(screen.getByRole("button", { name: "Remove clip.mp4" }));
  await act(async () => list.resolve(json([asset])));
  expect(screen.queryByTestId("clips-asset-row")).toBeNull();
});
it("deduplicates a confirmed file already included in the list snapshot", async () => {
  const list = deferred<ReturnType<typeof json>>(); const upload = deferred<typeof uploaded>();
  vi.stubGlobal("fetch", vi.fn(() => list.promise)); mocks.upload.mockReturnValue(upload.promise);
  render(panel("post")); pick();
  await act(async () => list.resolve(json([asset])));
  await act(async () => upload.resolve(uploaded));
  expect(screen.getAllByTestId("clips-asset-row")).toHaveLength(1);
});
it("ignores a draft creation that finishes after switching to an existing post", async () => {
  const draft = deferred<string | null>();
  vi.stubGlobal("fetch", vi.fn(async () => json([])));
  const view = render(panel(null, () => draft.promise)); pick();
  view.rerender(panel("other-post"));
  await act(async () => draft.resolve("old-draft"));
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(screen.queryByTestId("clips-asset-row")).toBeNull();
});
it("hides the old post's confirmed files while the new post's list is pending", async () => {
  const nextList = deferred<ReturnType<typeof json>>();
  vi.stubGlobal("fetch", vi.fn((url) => String(url).includes("first") ? Promise.resolve(json([asset])) : nextList.promise));
  const view = render(panel("first"));
  await screen.findByTestId("clips-asset-row");
  view.rerender(panel("second"));
  expect(screen.queryByTestId("clips-asset-row")).toBeNull();
  expect(screen.getByRole("button", { name: "Send stored files" })).toBeDisabled();
  await act(async () => nextList.resolve(json([])));
});
it("keeps a newly confirmed file when an unrelated removal fails", async () => {
  let reject!: () => void;
  mocks.remove.mockReturnValue(new Promise<void>((_, fail) => { reject = () => fail(new Error("offline")); }));
  vi.stubGlobal("fetch", vi.fn(async () => json([asset])));
  mocks.upload.mockResolvedValue({ ...uploaded, assetId: "new-file", filename: "new.mp4" });
  render(panel("post")); await screen.findByTestId("clips-asset-row");
  fireEvent.click(screen.getByRole("button", { name: "Remove clip.mp4" }));
  pick();
  await screen.findByText("new.mp4");
  await act(async () => reject());
  expect(screen.getAllByTestId("clips-asset-row")).toHaveLength(2);
});

it("keeps handoff disabled and the uploader mounted until every selected file settles", async () => {
  const first = deferred<typeof uploaded>();
  const second = deferred<typeof uploaded>();
  mocks.upload
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  vi.stubGlobal("fetch", vi.fn(async () => json([asset])));
  render(panel("post"));
  await screen.findByTestId("clips-asset-row");

  pick(
    new File(["one"], "one.mp4", { type: "video/mp4" }),
    new File(["two"], "two.mp4", { type: "video/mp4" }),
  );
  await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button", { name: "Send stored files" })).toBeDisabled();
  expect(screen.getByTestId("clips-file-input")).toBeTruthy();

  await act(async () => first.resolve({ ...uploaded, assetId: "one", filename: "one.mp4" }));
  await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("button", { name: "Send stored files" })).toBeDisabled();
  expect(screen.getByTestId("clips-file-input")).toBeTruthy();

  await act(async () => second.resolve({ ...uploaded, assetId: "two", filename: "two.mp4" }));
  expect(screen.getByRole("button", { name: "Send stored files" })).not.toBeDisabled();
});
