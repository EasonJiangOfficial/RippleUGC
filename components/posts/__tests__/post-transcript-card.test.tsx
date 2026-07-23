// @vitest-environment jsdom
/**
 * PostTranscriptCard — transcript render + transcribe/copy/re-transcribe flow.
 *
 *   - hidden entirely when the post has no video AND no stored transcript
 *     (synced fallback posts);
 *   - stored transcript renders immediately (seeded from the page GET) with
 *     Copy + Re-transcribe affordances;
 *   - "Transcribe" POSTs { force: false }, shows a loading state, renders the
 *     returned transcript;
 *   - "Re-transcribe" POSTs { force: true };
 *   - API errors render inline (friendly message, never a crash) and the
 *     button remains as the retry affordance;
 *   - Copy writes the transcript to the clipboard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PostTranscriptCard } from "@/components/posts/PostTranscriptCard";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

// framer-motion → plain elements. Passthroughs are CACHED per tag so
// re-renders don't remount the subtree (project memory: uncached Proxy mocks
// remount per render).
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
});

function jsonResponse(status: number, body: unknown) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);
}

describe("PostTranscriptCard — visibility", () => {
  it("renders nothing when there is no video and no stored transcript", () => {
    const { container } = render(
      <PostTranscriptCard
        postId="p1"
        hasVideo={false}
        initialTranscript={null}
        initialTranscribedAt={null}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("still shows a stored transcript when the video is gone (no re-transcribe)", () => {
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo={false}
        initialTranscript="kept transcript"
        initialTranscribedAt="2026-06-01T10:00:00.000Z"
      />,
    );
    expect(screen.getByText("kept transcript")).toBeInTheDocument();
    expect(screen.getByText("Copy")).toBeInTheDocument();
    expect(screen.queryByText("Re-transcribe")).not.toBeInTheDocument();
  });
});

describe("PostTranscriptCard — stored transcript", () => {
  it("renders the stored transcript with Copy + Re-transcribe", () => {
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript="hello from the database"
        initialTranscribedAt="2026-06-01T10:00:00.000Z"
      />,
    );
    expect(screen.getByText("hello from the database")).toBeInTheDocument();
    expect(screen.getByText("Copy")).toBeInTheDocument();
    expect(screen.getByText("Re-transcribe")).toBeInTheDocument();
    // No initial "Transcribe" CTA when a transcript already exists.
    expect(screen.queryByRole("button", { name: /^Transcribe$/ })).toBeNull();
  });

  it("copies the transcript to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript="copy me"
        initialTranscribedAt={null}
      />,
    );
    fireEvent.click(screen.getByText("Copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("copy me"));
    expect(toastMock.success).toHaveBeenCalled();
  });

  it("renders a multi-sentence stored transcript one sentence per line", () => {
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript="Hello world. This is a test."
        initialTranscribedAt={null}
      />,
    );
    // Display-only reflow via normalizeScriptSentences — the DOM node's
    // textContent must be the actual line-broken text, not the raw block.
    // Removing the normalize() call at the render site would make this fail
    // (textContent would collapse back to a single space-joined sentence).
    const el = screen.getByTestId("transcript-text");
    expect(el.textContent).toBe("Hello world.\nThis is a test.");
    expect(el.textContent?.split("\n")).toEqual([
      "Hello world.",
      "This is a test.",
    ]);
  });

  it("preserves an already line-broken stored transcript as-is (idempotent)", () => {
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript={"Line one.\nLine two."}
        initialTranscribedAt={null}
      />,
    );
    expect(screen.getByTestId("transcript-text").textContent).toBe(
      "Line one.\nLine two.",
    );
  });

  it("copies the LINE-BROKEN transcript (normalized), not the raw stored block", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript="Hello world. This is a test."
        initialTranscribedAt={null}
      />,
    );
    fireEvent.click(screen.getByText("Copy"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("Hello world.\nThis is a test."),
    );
    expect(toastMock.success).toHaveBeenCalled();
  });

  it("Re-transcribe POSTs force: true and swaps in the fresh transcript", async () => {
    fetchMock.mockReturnValue(
      jsonResponse(200, {
        transcript: "fresh words",
        transcribedAt: "2026-06-02T09:00:00.000Z",
        cached: false,
      }),
    );
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript="old words"
        initialTranscribedAt="2026-06-01T10:00:00.000Z"
      />,
    );
    fireEvent.click(screen.getByText("Re-transcribe"));
    await waitFor(() =>
      expect(screen.getByText("fresh words")).toBeInTheDocument(),
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/posts/p1/transcribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: true }),
    });
  });
});

describe("PostTranscriptCard — transcribe flow", () => {
  it("Transcribe POSTs force: false and renders the transcript", async () => {
    fetchMock.mockReturnValue(
      jsonResponse(200, {
        transcript: "freshly transcribed text",
        transcribedAt: "2026-06-02T09:00:00.000Z",
        cached: false,
      }),
    );
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript={null}
        initialTranscribedAt={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Transcribe/ }));
    await waitFor(() =>
      expect(screen.getByText("freshly transcribed text")).toBeInTheDocument(),
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/posts/p1/transcribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: false }),
    });
    expect(toastMock.success).toHaveBeenCalled();
  });

  it("renders the API's error message inline and keeps the retry affordance", async () => {
    fetchMock.mockReturnValue(
      jsonResponse(429, {
        error: "Daily transcription budget reached — try again tomorrow.",
      }),
    );
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript={null}
        initialTranscribedAt={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Transcribe/ }));
    await waitFor(() =>
      expect(
        screen.getByText(
          "Daily transcription budget reached — try again tomorrow.",
        ),
      ).toBeInTheDocument(),
    );
    // The button stays — it doubles as the retry affordance.
    expect(
      screen.getByRole("button", { name: /Transcribe/ }),
    ).toBeInTheDocument();
  });

  it("survives a network failure with a friendly message (never crashes)", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    render(
      <PostTranscriptCard
        postId="p1"
        hasVideo
        initialTranscript={null}
        initialTranscribedAt={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Transcribe/ }));
    await waitFor(() =>
      expect(
        screen.getByText(/check your connection and try again/i),
      ).toBeInTheDocument(),
    );
  });
});
