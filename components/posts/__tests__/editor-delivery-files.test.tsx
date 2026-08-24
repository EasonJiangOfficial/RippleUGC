// @vitest-environment jsdom
/**
 * The REST of the delivered round, on the creator's card.
 *
 * `ScheduledPost.editedVideoId` is ONE video. An editor who sends back a cut,
 * a thumbnail and an alternate version delivered three files and the creator
 * saw one, and the next round overwrote the column so round 1 stopped being
 * reachable at all.
 *
 * Two things must stay true while that list exists:
 *   1. Acceptance is UNCHANGED. Downloading a delivered file is not choosing
 *      it; the one press that repoints `videoId` is still "Use this video", so
 *      `lib/posts/editor-hold.ts` reads exactly the columns it always did.
 *   2. A round with files and NO cut on `editedVideoId` still reaches the
 *      creator. Returning null on `!editedVideo` alone was the same
 *      "delivered but invisible" bug one step over.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const DELIVERIES = [
  {
    id: "d3",
    revisionNumber: 1,
    videoId: "cut-1",
    filename: "final.mp4",
    sizeBytes: 30_000_000,
    downloadUrl: "https://s3.test/final.mp4",
  },
  {
    id: "d2",
    revisionNumber: 1,
    videoId: null,
    filename: "thumbnail.png",
    sizeBytes: 2_048,
    downloadUrl: "https://s3.test/thumb.png",
  },
  {
    id: "d1",
    revisionNumber: 0,
    videoId: "cut-0",
    filename: "first-pass.mp4",
    sizeBytes: 25_000_000,
    downloadUrl: null,
  },
];

let fetchMock: ReturnType<typeof vi.fn>;

function stubFetch(deliveries: unknown[]) {
  fetchMock = vi.fn(async (url: string) =>
    String(url).endsWith("/deliveries")
      ? { ok: true, json: async () => ({ deliveries }) }
      : { ok: true, json: async () => ({}) },
  );
  vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => {
  vi.clearAllMocks();
  stubFetch(DELIVERIES);
});

function renderCard(
  editedVideo: { id: string; filename: string } | null = {
    id: "cut-1",
    filename: "final.mp4",
  },
) {
  render(
    <ToastProvider>
      <EditorDeliveryCard
        postId="p1"
        editedVideo={editedVideo}
        editedVideoUrl={null}
        currentVideoId="raw-1"
      />
    </ToastProvider>,
  );
}

describe("every file of the round reaches the creator", () => {
  it("lists the other files, with their round and a download", async () => {
    renderCard();
    await waitFor(() =>
      expect(screen.getAllByTestId("editor-delivery-file-row")).toHaveLength(2),
    );
    expect(screen.getByText("thumbnail.png")).toBeTruthy();
    expect(screen.getByText("first-pass.mp4")).toBeTruthy();
    // Round is shown 1-based, so revisionNumber 0 reads as "Round 1".
    expect(screen.getByText(/Round 1/)).toBeTruthy();
    expect(screen.getByText(/Round 2/)).toBeTruthy();
  });

  it("does not repeat the cut that already has its own player above", async () => {
    renderCard();
    await waitFor(() =>
      expect(screen.getAllByTestId("editor-delivery-file-row")).toHaveLength(2),
    );
    expect(
      screen
        .getAllByTestId("editor-delivery-file-row")
        .some((row) => row.textContent?.includes("final.mp4")),
    ).toBe(false);
  });

  it("shows a row whose link could not be signed, without a dead link", async () => {
    renderCard();
    await waitFor(() => expect(screen.getByText("Link unavailable")).toBeTruthy());
    expect(screen.getAllByTestId("editor-delivery-file-download")).toHaveLength(1);
  });

  it("keeps earlier rounds reachable after a later one lands", async () => {
    renderCard();
    // `editedVideoId` holds only "cut-1"; round 1's "first-pass.mp4" survives
    // exactly because it is a row, not a column.
    await waitFor(() => expect(screen.getByText("first-pass.mp4")).toBeTruthy());
  });
});

describe("acceptance is untouched by the list", () => {
  it("still PATCHes videoId with the cut, and nothing else", async () => {
    renderCard();
    await waitFor(() => expect(screen.getByTestId("editor-delivery-use")).toBeTruthy());
    await userEvent.click(screen.getByTestId("editor-delivery-use"));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
        ),
      ).toBe(true),
    );
    const [url, init] = fetchMock.mock.calls.find(
      ([, i]) => (i as RequestInit | undefined)?.method === "PATCH",
    ) as [string, RequestInit];
    expect(url).toBe("/api/posts/p1");
    expect(JSON.parse(String(init.body))).toEqual({ videoId: "cut-1" });
  });

  it("the delivery listing is a plain GET: it writes nothing", async () => {
    renderCard();
    await waitFor(() =>
      expect(screen.getAllByTestId("editor-delivery-file-row")).toHaveLength(2),
    );
    for (const [url, init] of fetchMock.mock.calls as [string, RequestInit?][]) {
      if (String(url).endsWith("/deliveries")) {
        expect(init?.method ?? "GET").toBe("GET");
      }
    }
  });
});

describe("a round with files but no cut", () => {
  it("still shows the files rather than rendering nothing", async () => {
    renderCard(null);
    await waitFor(() => expect(screen.getByTestId("editor-delivery-files")).toBeTruthy());
    expect(screen.getAllByTestId("editor-delivery-file-row")).toHaveLength(3);
    // No cut means no hold and nothing to accept, so no acceptance controls.
    expect(screen.queryByTestId("editor-delivery-use")).toBeNull();
    expect(screen.queryByTestId("editor-delivery-hold-notice")).toBeNull();
  });

  it("renders nothing at all when there is no cut AND no file", async () => {
    stubFetch([]);
    const { container } = render(
      <ToastProvider>
        <EditorDeliveryCard
          postId="p1"
          editedVideo={null}
          editedVideoUrl={null}
          currentVideoId="raw-1"
        />
      </ToastProvider>,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.querySelector('[data-testid="editor-delivery-card"]')).toBeNull();
  });
});
