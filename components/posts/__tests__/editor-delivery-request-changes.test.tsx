// @vitest-environment jsdom
/**
 * "Request changes" — REQUEST_REVISION was a valid FootageAction with a full
 * server transition and ZERO .tsx callers, so a creator who disliked the cut
 * could only accept it or discard it. Only a VA could send work back.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

let fetchMock: ReturnType<typeof vi.fn>;

/**
 * The card also GETs `/api/posts/[id]/deliveries` on mount (the rest of the
 * round: thumbnails, alternate cuts, earlier rounds), so the PATCH is not
 * necessarily call 0. Pick it by method rather than by index.
 */
function patchCall(): [string, RequestInit] {
  const call = fetchMock.mock.calls.find(
    ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
  );
  expect(call).toBeTruthy();
  return call as [string, RequestInit];
}

beforeEach(() => {
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  vi.stubGlobal("fetch", fetchMock);
});

function renderCard(
  onRevisionRequested = vi.fn(),
  currentVideoId: string | null = "raw-1",
) {
  render(
    <ToastProvider>
      <EditorDeliveryCard
        postId="p1"
        editedVideo={{ id: "cut-1", filename: "final.mp4" }}
        editedVideoUrl={null}
        currentVideoId={currentVideoId}
        onRevisionRequested={onRevisionRequested}
      />
    </ToastProvider>,
  );
  return onRevisionRequested;
}

/**
 * Owner, 2026-08-28: *"why is 'Keep Original' a thing? There is no 'Keep
 * Original'"*. On the raw-clips rail the post has NO video of the creator's
 * (`videoId === null`), so the button offered a choice that does not exist and
 * would have released the publish hold onto a post with nothing to publish.
 * It survives only where an original actually exists.
 */
describe("EditorDeliveryCard — keep-my-original needs an original", () => {
  it("is absent, and unpromised, when the post has no video of its own", () => {
    renderCard(vi.fn(), null);
    expect(screen.queryByTestId("editor-delivery-keep-original")).toBeNull();
    expect(
      screen.getByTestId("editor-delivery-hold-notice").textContent,
    ).toBe(
      "This post will not publish until you use this video or send it back for changes.",
    );
    // The two remaining controls still cover every way out of the hold.
    expect(screen.getByTestId("editor-delivery-use")).toBeTruthy();
    expect(screen.getByTestId("editor-delivery-request-changes")).toBeTruthy();
  });

  it("stays where an original DOES exist, and the sentence still promises it", () => {
    renderCard(vi.fn(), "raw-1");
    expect(screen.getByTestId("editor-delivery-keep-original")).toBeTruthy();
    expect(
      screen.getByTestId("editor-delivery-hold-notice").textContent,
    ).toContain("keep the one you filmed");
  });
});

describe("EditorDeliveryCard — request changes", () => {
  it("offers the control beside accept and keep-mine", () => {
    renderCard();
    expect(screen.getByTestId("editor-delivery-use")).toBeTruthy();
    expect(screen.getByTestId("editor-delivery-request-changes")).toBeTruthy();
    expect(screen.getByTestId("editor-delivery-keep-original")).toBeTruthy();
  });

  it("sends REQUEST_REVISION with the creator's note", async () => {
    const onRevisionRequested = renderCard();
    await userEvent.click(screen.getByTestId("editor-delivery-request-changes"));
    await userEvent.type(
      screen.getByTestId("editor-delivery-revision-note"),
      "Recut the hook",
    );
    await userEvent.click(screen.getByTestId("editor-delivery-send-revision"));

    await waitFor(() => expect(onRevisionRequested).toHaveBeenCalled());
    const [url, init] = patchCall();
    expect(url).toBe("/api/posts/p1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({
      footageAction: "REQUEST_REVISION",
      revisionNote: "Recut the hook",
    });
    expect(screen.getByTestId("editor-delivery-sent-back")).toBeTruthy();
  });

  it("does not require a note", async () => {
    renderCard();
    await userEvent.click(screen.getByTestId("editor-delivery-request-changes"));
    await userEvent.click(screen.getByTestId("editor-delivery-send-revision"));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([, i]) => (i as RequestInit | undefined)?.method === "PATCH",
        ),
      ).toBe(true),
    );
    const [, init] = patchCall();
    expect(JSON.parse(String(init.body))).toEqual({
      footageAction: "REQUEST_REVISION",
    });
  });
});

/**
 * ⛔ THE POOL RAIL — the strand this card used to cause.
 *
 * `ScheduledPost.editedVideoId` is written by BOTH hand-off rails, and this one
 * card is mounted on all four creator surfaces that show it. Sending the NAMED
 * rail's `footageAction: REQUEST_REVISION` on a POOL cut nulls `editedVideoId`,
 * rewinds the phase and notifies NOBODY (a pool job has no `EditorAssignment`
 * rows), while the `EditRequest` stays DELIVERED — so the job never returns to
 * any editor, every control on this card disappears, the publish worker holds
 * the row forever and the 4 credits are spent.
 *
 * The rail is resolved from `GET /api/posts/[id]/edit-request`; a request
 * sitting at DELIVERED owns the cut on this post.
 */
describe("EditorDeliveryCard — the pool rail sends the pool remake", () => {
  function stubRail(state: string | null) {
    fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      json: async () =>
        String(url).includes("/edit-request")
          ? { request: state ? { id: "er_9", state } : null }
          : {},
    }));
    vi.stubGlobal("fetch", fetchMock);
  }

  /** The rail read has to land before the control can route correctly. */
  async function railResolved() {
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes("/edit-request")),
      ).toBe(true),
    );
  }

  it("PATCHes /api/editing/requests/[id] with the note, not /api/posts/[id]", async () => {
    stubRail("DELIVERED");
    const onRevisionRequested = renderCard(vi.fn(), null);
    await railResolved();

    await userEvent.click(screen.getByTestId("editor-delivery-request-changes"));
    await userEvent.type(
      screen.getByTestId("editor-delivery-revision-note"),
      "Recut the hook",
    );
    await userEvent.click(screen.getByTestId("editor-delivery-send-revision"));

    await waitFor(() => expect(onRevisionRequested).toHaveBeenCalled());
    const [url, init] = patchCall();
    expect(url).toBe("/api/editing/requests/er_9");
    // The pool route's schema: `{ note }`, and nothing from the named rail.
    expect(JSON.parse(String(init.body))).toEqual({ note: "Recut the hook" });
  });

  it("will not send a blank note, because the pool route 400s on one", async () => {
    stubRail("DELIVERED");
    renderCard(vi.fn(), null);
    await railResolved();

    await userEvent.click(screen.getByTestId("editor-delivery-request-changes"));
    const send = screen.getByTestId(
      "editor-delivery-send-revision",
    ) as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(true));
    await userEvent.click(send);
    expect(
      fetchMock.mock.calls.some(
        ([, i]) => (i as RequestInit | undefined)?.method === "PATCH",
      ),
    ).toBe(false);
  });

  it("stays on the named rail when the request is not the delivered one", async () => {
    // Already sent back once — this cut is not the pool's to rewind.
    stubRail("CLAIMED");
    renderCard(vi.fn(), "raw-1");
    await railResolved();

    await userEvent.click(screen.getByTestId("editor-delivery-request-changes"));
    await userEvent.click(screen.getByTestId("editor-delivery-send-revision"));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([, i]) => (i as RequestInit | undefined)?.method === "PATCH",
        ),
      ).toBe(true),
    );
    expect(patchCall()[0]).toBe("/api/posts/p1");
  });
});
