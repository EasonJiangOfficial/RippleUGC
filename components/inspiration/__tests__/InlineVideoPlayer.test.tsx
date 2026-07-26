// @vitest-environment jsdom
/**
 * InlineVideoPlayer — the probe/poll state machine (owner: "why isn't this
 * available for trending posts, I don't care what the source is you just
 * need to download it and display it on Ripple" — TikTok must never again
 * show a dead-end "playback isn't available" message).
 *
 * The component never trusts a <video>'s opaque `error` event to decide WHY
 * playback failed. Instead it fetches `?probe=1` against the play route
 * (C4 in the cross-unit contract) and drives an honest state machine:
 *
 *   probing -> preparing (polling, up to 20x every 3000ms) -> playing
 *                                                           -> unavailable
 *
 * `fetch` is always mocked here — these tests must never hit the network —
 * and fake timers drive the poll interval deterministically.
 *
 * IMPORTANT: with `vi.useFakeTimers()` active, Testing Library's async
 * `findBy*`/`waitFor` queries deadlock — their internal retry poll is itself
 * scheduled on the (frozen) fake clock, so nothing ever wakes it back up.
 * `flush()` below already drives `act()` + `vi.advanceTimersByTimeAsync`
 * to completion for every pending microtask/timer, so by the time it
 * resolves the DOM has already settled — every assertion below uses the
 * SYNCHRONOUS `getBy*`/`queryBy*` queries instead of `findBy*`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { InlineVideoPlayer } from "@/components/inspiration/InlineVideoPlayer";

const BASE = {
  id: "v1",
  source: "PUBLIC_CREATOR_VIDEO" as const,
  posterUrl: null,
};

function probeResponse(body: { state: string; reason?: string }, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body };
}

/** Advance fake timers AND flush microtasks (the mocked fetch's resolved
 *  promise chain) inside `act`, matching this repo's existing
 *  ReconcileGate.test.tsx convention for fake-timer + fetch-mock tests. */
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("InlineVideoPlayer — playable state", () => {
  it("TikTok + state:'playable' renders a <video>, never the old dead-end copy", async () => {
    const fetchMock = vi.fn().mockResolvedValue(probeResponse({ state: "playable" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" postUrl="https://www.tiktok.com/@c/video/1" />);
    await flush(0);

    const video = screen.getByTestId("inline-video-player");
    expect(video.tagName).toBe("VIDEO");
    expect(video.getAttribute("src")).toBe(
      "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO",
    );
    expect(
      screen.queryByText(/tiktok playback isn't available on rippleugc yet/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("inline-video-player-unavailable")).not.toBeInTheDocument();

    const probeCall = fetchMock.mock.calls[0];
    expect(probeCall[0]).toBe(
      "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO&probe=1",
    );
  });
});

describe("InlineVideoPlayer — the probing state is bounded and captioned", () => {
  it("captions the initial spinner instead of rendering a wordless one", async () => {
    // A fetch that never settles holds the component in `probing`. That shell
    // used to be a bare <Loader2> — no text, no Retry, no fallback link (the
    // copy was gated on `isPreparing`) — so a hung route read as a silent,
    // permanent spinner.
    const fetchMock = vi.fn().mockReturnValue(new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);

    const probing = screen.getByTestId("inline-video-player-probing");
    expect(probing).toBeInTheDocument();
    expect(probing).toHaveTextContent(/loading video/i);
    expect(container.textContent?.trim()).not.toBe("");
  });

  it("bounds every probe request with an AbortSignal — nothing can hang forever", async () => {
    const fetchMock = vi.fn().mockResolvedValue(probeResponse({ state: "playable" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.cache).toBe("no-store");
    // Without this the `probing` state has no ceiling at all: fetch has no
    // default timeout, so a route that accepts the connection and never
    // answers strands the UI with no Retry and no way out.
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("a timed-out probe lands in the retryable unavailable shell, not a spinner", async () => {
    // What AbortSignal.timeout throws when it fires.
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    const fetchMock = vi.fn().mockRejectedValue(timeout);
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InlineVideoPlayer
        {...BASE}
        platform="TIKTOK"
        postUrl="https://www.tiktok.com/@c/video/1"
      />,
    );
    await flush(0);

    expect(screen.queryByTestId("inline-video-player-probing")).not.toBeInTheDocument();
    const unavailable = screen.getByTestId("inline-video-player-unavailable");
    expect(unavailable).toHaveTextContent(/taking longer than expected/i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open on tiktok/i })).toBeInTheDocument();
  });

  it("treats a plain AbortError the same way (retryable, never 'unsupported')", async () => {
    const aborted = new Error("aborted");
    aborted.name = "AbortError";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(aborted));

    render(<InlineVideoPlayer {...BASE} platform="INSTAGRAM" />);
    await flush(0);

    expect(screen.getByTestId("inline-video-player-unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});

describe("InlineVideoPlayer — preparing state (TikTok mirror in progress)", () => {
  it("renders distinct preparing UI, polls every 3000ms, and reveals <video> the instant the probe flips to playable (#1053 'never reveals' regression lock)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }))
      .mockResolvedValueOnce(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }))
      .mockResolvedValueOnce(probeResponse({ state: "playable" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);

    expect(screen.getByTestId("inline-video-player-preparing")).toBeInTheDocument();
    expect(screen.getByText(/preparing this video/i)).toBeInTheDocument();
    expect(screen.getByText(/fetching it from tiktok/i)).toBeInTheDocument();
    expect(screen.queryByTestId("inline-video-player")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // First poll — still preparing.
    await flush(3000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("inline-video-player-preparing")).toBeInTheDocument();

    // Second poll — flips to playable. The <video> must actually reveal here
    // (this is exactly the class of bug #1053 fixed for images: a resolved
    // state that never promotes past the loading UI).
    await flush(3000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const video = screen.getByTestId("inline-video-player");
    expect(video.tagName).toBe("VIDEO");
    expect(screen.queryByTestId("inline-video-player-preparing")).not.toBeInTheDocument();
  });

  it("gives up after 20 polls with a retryable preparing-timeout message and issues NO 21st fetch", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 19 more polls (3000ms apart) bring the total to 20 — still preparing
    // through all of them since the mock never changes its answer.
    for (let i = 0; i < 19; i++) {
      await flush(3000);
    }
    expect(fetchMock).toHaveBeenCalledTimes(20);

    // The 20th poll's answer is what tips it into the timeout — assert the
    // UI actually reflects that before checking no further fetch occurs.
    const unavailable = screen.getByTestId("inline-video-player-unavailable");
    expect(unavailable).toHaveTextContent(/still preparing this video\. check back in a minute\./i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();

    // No 21st poll — advancing well past another interval must not add calls.
    await flush(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(20);
  });
});

describe("InlineVideoPlayer — terminal unavailable states", () => {
  it("tiktok-mirror-failed renders the honest 'couldn't be downloaded' copy, offers Retry, and never spins forever", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "unavailable", reason: "tiktok-mirror-failed" }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InlineVideoPlayer
        {...BASE}
        platform="TIKTOK"
        postUrl="https://www.tiktok.com/@creator/video/1"
      />,
    );
    await flush(0);

    const unavailable = screen.getByTestId("inline-video-player-unavailable");
    expect(unavailable).toHaveTextContent(
      /this tiktok couldn't be downloaded right now\. it may be temporary — try again in a bit\./i,
    );
    // Retryable — a fresh mirror attempt might succeed even after a prior
    // failure (server-side cooldown is a server concern; the client still
    // offers a manual retry that re-issues the probe).
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByTestId("inline-video-player-preparing")).not.toBeInTheDocument();
    expect(screen.queryByTestId("inline-video-player-probing")).not.toBeInTheDocument();

    // Retry re-issues the probe (a fresh fetch call).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("YOUTUBE unsupported renders honest copy with NO Retry button", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "unsupported", reason: "no-playable-media-for-YOUTUBE" }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InlineVideoPlayer
        {...BASE}
        platform="YOUTUBE"
        postUrl="https://www.youtube.com/watch?v=1"
      />,
    );
    await flush(0);

    const unavailable = screen.getByTestId("inline-video-player-unavailable");
    expect(unavailable).toHaveTextContent(/youtube playback isn't available on rippleugc yet\./i);
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();

    // The fallback link is still offered — a permanently-unsupported failure
    // is not a dead end, it just can't be retried.
    const link = screen.getByRole("link", { name: /open on youtube/i });
    expect(link).toHaveAttribute("href", "https://www.youtube.com/watch?v=1");
  });

  it("a raw network/probe failure is retryable, not treated as permanently unsupported", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="INSTAGRAM" />);
    await flush(0);

    const unavailable = screen.getByTestId("inline-video-player-unavailable");
    expect(unavailable).toHaveTextContent(/playback isn't available for this video right now\./i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("a generic server-reported 'unavailable' (e.g. transient Instagram) keeps Retry offered", async () => {
    const fetchMock = vi.fn().mockResolvedValue(probeResponse({ state: "unavailable" }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InlineVideoPlayer
        {...BASE}
        platform="INSTAGRAM"
        postUrl="https://www.instagram.com/p/v1/"
      />,
    );
    await flush(0);

    expect(screen.getByTestId("inline-video-player-unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /open on instagram/i });
    expect(link).toHaveAttribute("href", "https://www.instagram.com/p/v1/");
  });

  it("renders no fallback link when postUrl is omitted, and does not crash", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "unsupported", reason: "no-playable-media-for-YOUTUBE" }));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<InlineVideoPlayer {...BASE} platform="YOUTUBE" />);
    await flush(0);

    expect(screen.getByTestId("inline-video-player-unavailable")).toBeInTheDocument();
    expect(container.querySelector("a")).toBeNull();
  });
});

describe("InlineVideoPlayer — a <video> playback error after 'playable' degrades honestly", () => {
  it("falls back to the retryable unavailable shell if the mounted <video> itself errors", async () => {
    const fetchMock = vi.fn().mockResolvedValue(probeResponse({ state: "playable" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" postUrl="https://www.tiktok.com/@c/video/1" />);
    await flush(0);

    const video = screen.getByTestId("inline-video-player");
    fireEvent.error(video);

    const unavailable = screen.getByTestId("inline-video-player-unavailable");
    expect(unavailable).toHaveTextContent(/playback isn't available for this video right now\./i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});

describe("InlineVideoPlayer — race safety", () => {
  it("clears its poll timer on unmount and never fetches again (no post-unmount state update)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    unmount();
    await flush(30_000);

    // No further polls after unmount, and no React warning about updating
    // state on an unmounted component.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("resets cleanly to probing when `id` changes mid-preparing, ignoring the stale in-flight probe", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/video/v1/")) {
        return Promise.resolve(
          probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }),
        );
      }
      return Promise.resolve(probeResponse({ state: "playable" }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(<InlineVideoPlayer {...BASE} id="v1" platform="TIKTOK" />);
    await flush(0);
    expect(screen.getByTestId("inline-video-player-preparing")).toBeInTheDocument();

    rerender(<InlineVideoPlayer {...BASE} id="v2" platform="TIKTOK" />);
    // Immediately after the id change (before the new probe resolves) the UI
    // must NOT be stuck showing the previous video's preparing state as if it
    // were v2's — it resets to a fresh probing/preparing cycle for v2.
    await flush(0);
    const video = screen.getByTestId("inline-video-player");
    expect(video.getAttribute("src")).toBe(
      "/api/inspiration/video/v2/play?source=PUBLIC_CREATOR_VIDEO",
    );
  });
});
