// @vitest-environment jsdom
/**
 * InspirationPickerPanel — inline preview flow (the "click a video → attach OR
 * transcribe" UX). Verifies:
 *   - clicking a card opens the preview (Back + Attach + transcript controls)
 *     instead of attaching immediately;
 *   - "Attach as reference" PATCHes /api/posts/[id]/reference-video and fires
 *     onPicked with the server snapshot;
 *   - "Get transcript" POSTs /api/transcribe and renders the returned text;
 *   - "Back to list" returns to the grid.
 *
 * Network is fully stubbed: the listing fetch, the attach PATCH, and the
 * transcribe POST are routed by (url, method) through one fetch mock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import { __transcriptCacheForTests } from "@/components/posts/useReferenceTranscript";
import { ToastProvider } from "@/lib/toast-context";
import type { ReactNode } from "react";

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

const CARD = {
  id: "pcv-1",
  type: "PUBLIC_CREATOR_VIDEO" as const,
  title: "Cool dance transition",
  thumbnailUrl: "https://cdn.example.com/pcv-1.jpg",
  videoUrl: "https://www.tiktok.com/@creator/video/123",
  platform: "tiktok",
  createdAt: "2026-05-01T00:00:00.000Z",
};

const SERVER_SNAPSHOT = {
  title: "Cool dance transition",
  thumbnailUrl: "https://cdn.example.com/pcv-1.jpg",
  videoUrl: "https://www.tiktok.com/@creator/video/123",
  postUrl: null,
  platform: "TIKTOK",
  createdAt: "2026-05-01T00:00:00.000Z",
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  __transcriptCacheForTests.clear();
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/api/inspiration/videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [CARD], nextCursor: null }),
      } as Response;
    }
    if (url.includes("/reference-video") && method === "PATCH") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ referenceVideoSnapshot: SERVER_SNAPSHOT }),
      } as Response;
    }
    if (url.includes("/api/transcribe") && method === "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ transcript: "hello from whisper" }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("InspirationPickerPanel — inline preview", () => {
  it("clicking a card opens the preview with Attach + transcript controls (does NOT attach yet)", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );

    // Card loads from the listing fetch.
    const card = await screen.findByRole("button", {
      name: /preview cool dance transition/i,
    });
    await user.click(card);

    // Preview is shown; nothing attached yet (no PATCH fired on click).
    expect(
      screen.getByRole("button", { name: /attach as reference/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /get transcript/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /back to list/i })).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init?.method ?? "GET").toUpperCase() === "PATCH",
      ),
    ).toBe(false);
  });

  it("Attach as reference PATCHes the post and fires onPicked with the server snapshot", async () => {
    const onPicked = vi.fn();
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={onPicked}
        />,
      ),
    );

    await user.click(
      await screen.findByRole("button", { name: /preview cool dance transition/i }),
    );
    await user.click(screen.getByRole("button", { name: /attach as reference/i }));

    await waitFor(() => expect(onPicked).toHaveBeenCalledTimes(1));
    expect(onPicked).toHaveBeenCalledWith({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-1",
      snapshot: SERVER_SNAPSHOT,
    });
    const patch = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes("/api/posts/post-1/reference-video") &&
        (init?.method ?? "").toUpperCase() === "PATCH",
    );
    expect(patch).toBeTruthy();
    expect(JSON.parse((patch![1] as RequestInit).body as string)).toEqual({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-1",
    });
  });

  it("Get transcript POSTs /api/transcribe and renders the transcript", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );

    await user.click(
      await screen.findByRole("button", { name: /preview cool dance transition/i }),
    );
    await user.click(screen.getByRole("button", { name: /get transcript/i }));

    expect(await screen.findByText("hello from whisper")).toBeInTheDocument();
    const transcribePost = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes("/api/transcribe") &&
        (init?.method ?? "").toUpperCase() === "POST",
    );
    expect(transcribePost).toBeTruthy();
    expect(
      JSON.parse((transcribePost![1] as RequestInit).body as string),
    ).toEqual({ videoId: "pcv-1", referenceType: "PUBLIC_CREATOR_VIDEO" });
  });

  it("a 429 asr_budget_exhausted denial shows the honest capacity message and disables Get transcript", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/inspiration/videos")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ items: [CARD], nextCursor: null }),
        } as Response;
      }
      if (url.includes("/api/transcribe") && method === "POST") {
        return {
          ok: false,
          status: 429,
          json: async () => ({
            error: "Transcription is temporarily at capacity. Please try again later.",
            code: "asr_budget_exhausted",
          }),
        } as Response;
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await user.click(
      await screen.findByRole("button", { name: /preview cool dance transition/i }),
    );
    await user.click(screen.getByRole("button", { name: /get transcript/i }));

    expect(
      await screen.findByText(
        /transcription is temporarily at capacity\. please try again later\./i,
      ),
    ).toBeInTheDocument();
    // No guaranteed-no-op retry once the daily budget is spent.
    expect(
      screen.getByRole("button", { name: /get transcript/i }),
    ).toBeDisabled();
  });

  it("renders a multi-sentence transcript one sentence per line (display-only reflow)", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/inspiration/videos")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ items: [CARD], nextCursor: null }),
        } as Response;
      }
      if (url.includes("/api/transcribe") && method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ transcript: "Hello world. This is a test." }),
        } as Response;
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await user.click(
      await screen.findByRole("button", { name: /preview cool dance transition/i }),
    );
    await user.click(screen.getByRole("button", { name: /get transcript/i }));

    // Removing the normalizeScriptSentences() call at the render site would
    // collapse this back to a single space-joined sentence and fail here.
    const el = await screen.findByTestId("transcript-text");
    expect(el.textContent).toBe("Hello world.\nThis is a test.");
  });

  it("Back to list returns to the grid", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );

    await user.click(
      await screen.findByRole("button", { name: /preview cool dance transition/i }),
    );
    await user.click(screen.getByRole("button", { name: /back to list/i }));

    // Tabs (grid view) are back; the preview's Attach button is gone.
    expect(screen.getByRole("tab", { name: /trend/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /attach as reference/i }),
    ).not.toBeInTheDocument();
  });
});
