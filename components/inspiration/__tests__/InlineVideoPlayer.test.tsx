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
import {
  COACH_PREPARING_WAIT_MS,
  EXTENDED_POLL_SCHEDULE_MS,
  InlineVideoPlayer,
  preparingPollPlan,
} from "@/components/inspiration/InlineVideoPlayer";

const BASE = {
  id: "v1",
  source: "PUBLIC_CREATOR_VIDEO" as const,
  posterUrl: null,
};

function probeResponse(body: { state: string; reason?: string; url?: string }, ok = true) {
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

/**
 * The probe already resolved a playable URL; using it deletes a whole round
 * trip from every play (cold AND warm) and sends media Range requests straight
 * to the origin instead of re-entering the session-gated, `no-store` play route
 * on every seek.
 */
describe("InlineVideoPlayer — uses the url the probe already resolved", () => {
  it("points <video src> at the probe's url instead of round-tripping the route again", async () => {
    const signed = "https://bucket.s3.us-east-1.amazonaws.com/obj.mp4?X-Amz-Signature=abc";
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "playable", reason: "mirror", url: signed }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);

    expect(screen.getByTestId("inline-video-player").getAttribute("src")).toBe(signed);
    // Exactly one request: the probe. The second hop is gone.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the redirecting route url when the server supplies none", async () => {
    // Backward compatibility is load-bearing here: a client running against an
    // older deployment (or any future state that withholds the url) must still
    // play, via the 302 that has always worked.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "playable", reason: "stored" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="INSTAGRAM" />);
    await flush(0);

    expect(screen.getByTestId("inline-video-player").getAttribute("src")).toBe(
      "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO",
    );
  });

  it("refuses a non-http(s) url and falls back rather than mounting it", async () => {
    // The <video> src is the one place a server-supplied string becomes a live
    // subresource. The route only ever returns presigned S3 / allowlisted CDN
    // urls, but the value crosses the network as JSON, so the scheme is checked
    // rather than trusted.
    for (const hostile of ["javascript:alert(1)", "data:video/mp4;base64,AAAA", "/etc/passwd"]) {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(probeResponse({ state: "playable", reason: "mirror", url: hostile }));
      vi.stubGlobal("fetch", fetchMock);

      const { unmount } = render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
      await flush(0);

      expect(screen.getByTestId("inline-video-player").getAttribute("src")).toBe(
        "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO",
      );
      unmount();
    }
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
  it("renders distinct preparing UI, polls on the RAMP, and reveals <video> the instant the probe flips to playable (#1053 'never reveals' regression lock)", async () => {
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
    expect(screen.getByText(/downloading it from tiktok/i)).toBeInTheDocument();
    expect(screen.queryByTestId("inline-video-player")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // First poll lands at 600ms, NOT 3000ms. Production mirror jobs finish at a
    // p50 of ~6s and the fastest at ~3.5s, so a flat 3s cadence spent an
    // average of 1.5s (up to 3.4s) showing a spinner over an already-playable
    // video. Asserting the ramp's FIRST step is what locks that win in.
    await flush(599);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flush(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("inline-video-player-preparing")).toBeInTheDocument();

    // Second gap is 900ms — the ramp widens rather than staying tight forever.
    await flush(899);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // ...and flips to playable. The <video> must actually reveal here (exactly
    // the class of bug #1053 fixed for images: a resolved state that never
    // promotes past the loading UI).
    const video = screen.getByTestId("inline-video-player");
    expect(video.tagName).toBe("VIDEO");
    expect(screen.queryByTestId("inline-video-player-preparing")).not.toBeInTheDocument();
  });

  it("settles at a 3000ms cadence once the ramp is exhausted — the poll rate can never run away", async () => {
    // A ramp that kept accelerating (or never widened) would turn a 58s
    // preparing window into a request storm against the probe route. The
    // schedule must converge on its last step and stay there.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);

    // Walk the ramp: 600, 900, 1200, 1800, 2400 gets us to 6 requests total.
    for (const gap of [600, 900, 1200, 1800, 2400]) {
      await flush(gap);
    }
    expect(fetchMock).toHaveBeenCalledTimes(6);

    // From here every gap is 3000ms exactly.
    await flush(2999);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    await flush(1);
    expect(fetchMock).toHaveBeenCalledTimes(7);
    await flush(3000);
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("gives up after MAX_POLLS with a retryable preparing-timeout, issues no further fetch, and still waits ~58s", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The ramp buys RESPONSIVENESS, not impatience: the total wall-clock
    // ceiling must stay at the ~58s the flat 20 × 3000ms gave, or a slow-but-
    // succeeding mirror would start timing out that never did before. Sum the
    // real schedule and assert both the request count and the elapsed time.
    const gaps = [600, 900, 1200, 1800, 2400, ...Array<number>(17).fill(3000)];
    let elapsed = 0;
    for (const gap of gaps) {
      await flush(gap);
      elapsed += gap;
    }
    expect(fetchMock).toHaveBeenCalledTimes(23);
    expect(elapsed).toBe(57_900);
    expect(elapsed).toBeGreaterThan(55_000);

    // The final poll's answer is what tips it into the timeout — assert the UI
    // actually reflects that before checking no further fetch occurs.
    const unavailable = screen.getByTestId("inline-video-player-unavailable");
    // INVERTED (2026-08), not deleted. This used to pin "Still preparing this
    // video. Check back in a minute." — copy that ASSERTED the mirror was still
    // in flight and would land. It only ever held when a worker was actually
    // draining `inspiration-video-mirror`; production 2026-08 showed 4,603
    // TrendVideo rows, 1,453 mirrored, and no live mirror failures recorded in
    // 7 days, i.e. jobs that no worker was touching at all. Telling that reader
    // to "check back" was advice that could not come true, and it pointed them
    // away from the "Open on <platform>" link directly beneath it. The terminal
    // state must now say only what is known.
    expect(unavailable).toHaveTextContent(/we couldn't finish preparing this video in time\./i);
    expect(unavailable).not.toHaveTextContent(/check back in a minute/i);
    expect(unavailable).not.toHaveTextContent(/still preparing/i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();

    // No further poll — advancing well past another interval must not add calls.
    await flush(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(23);
  });

  /**
   * THE ESCAPE HATCH (owner, 2026-08: clicking a TikTok "sits on Preparing this
   * video… forever").
   *
   * The poll was already bounded — MAX_POLLS = 23 across the ramp = 57.9s, as
   * the test above pins — so the literal "forever" was not the defect. The
   * defect was that those 57.9s offered the reader NOTHING: `postUrl` is a
   * working link to the very video they clicked, it is known the whole time,
   * and it was rendered ONLY in the terminal shell. A mirror that is never
   * coming therefore held the user on a spinner for a full minute before
   * admitting anything.
   *
   * The reveal is bounded from BOTH sides on purpose, and the two tests below
   * are what make that non-vacuous: absent through the p50, present after it.
   * A one-sided assertion would pass just as happily on a link that always
   * showed (which would flash on every healthy cold play) or never did.
   */
  it("withholds the fallback link through a healthy cold play — it must not flash on every play", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InlineVideoPlayer {...BASE} platform="TIKTOK" postUrl="https://www.tiktok.com/@c/video/1" />,
    );
    await flush(0);

    // Walk to 6.9s — production mirror jobs finish at a p50 of ~6s, so a
    // healthy play is already showing a <video> by this point.
    for (const gap of [600, 900, 1200, 1800, 2400]) {
      await flush(gap);
    }

    expect(screen.getByTestId("inline-video-player-preparing")).toBeInTheDocument();
    expect(
      screen.queryByTestId("inline-video-player-preparing-fallback"),
    ).not.toBeInTheDocument();
  });

  it("offers the fallback link once the wait outlasts a healthy mirror, WITHOUT cancelling the poll", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InlineVideoPlayer {...BASE} platform="TIKTOK" postUrl="https://www.tiktok.com/@c/video/1" />,
    );
    await flush(0);

    // 12.9s = PREPARING_ESCAPE_HATCH_POLLS (8 preparing answers) on the ramp.
    for (const gap of [600, 900, 1200, 1800, 2400, 3000, 3000]) {
      await flush(gap);
    }

    const link = screen.getByTestId("inline-video-player-preparing-fallback");
    expect(link).toHaveAttribute("href", "https://www.tiktok.com/@c/video/1");
    expect(link).toHaveTextContent(/tiktok/i);

    // ADDITIVE, not a shortened ceiling: the spinner shell and its copy are
    // still mounted and the poll is still running, so a mirror that lands a
    // second later still promotes straight to <video>.
    expect(screen.getByTestId("inline-video-player-preparing")).toBeInTheDocument();
    expect(screen.getByText("Preparing this video…")).toBeInTheDocument();
    const callsAtReveal = fetchMock.mock.calls.length;
    await flush(3000);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAtReveal);
  });

  it("offers no fallback link when the caller supplied no postUrl — a url is never invented", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);
    for (const gap of [600, 900, 1200, 1800, 2400, 3000, 3000]) {
      await flush(gap);
    }

    expect(screen.getByTestId("inline-video-player-preparing")).toBeInTheDocument();
    expect(
      screen.queryByTestId("inline-video-player-preparing-fallback"),
    ).not.toBeInTheDocument();
  });

  it("never promises 'this only happens once' — that sentence was false in aggregate", async () => {
    // 15 of 3,653 TikTok inspiration rows were mirrored when this was measured
    // (2026-07-26 — 0.4%), so a browsing user hits an unmirrored video on very
    // nearly every click. "Only happens once" invited them to read the wait as
    // a toll already paid; it recurs per video, essentially every time.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);

    expect(screen.queryByText(/only happens once/i)).not.toBeInTheDocument();
    // Still sets an expectation, but plural and general — it never implies the
    // user has finished paying the cost.
    expect(screen.getByText(/first plays take a few seconds/i)).toBeInTheDocument();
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
      /this tiktok couldn't be downloaded right now\. it may be temporary, so try again in a bit\./i,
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

    // ...and that retry ASKS THE SERVER TO ACTUALLY RETRY. Without `retry=1`
    // the route sees the row still inside its 24h MIRROR_FAILURE_COOLDOWN_MS,
    // answers `tiktok-mirror-failed` again, and the button re-renders the
    // identical panel — for a full day, on a failure whose dominant cause is a
    // transient tiktok-api23 204. The button named an action it could not do.
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO&probe=1",
    );
    expect(fetchMock.mock.calls[1][0]).toBe(
      "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO&probe=1&retry=1",
    );
  });

  it("sends retry=1 only on the FIRST probe of a retry, never on the polls that follow", async () => {
    // Each `retry=1` can mint a forced mirror job and costs the route's narrow
    // force rate-limit bucket. Re-forcing on every poll would spend that budget
    // ~23 times per retry and enqueue duplicate work.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(probeResponse({ state: "unavailable", reason: "tiktok-mirror-failed" }))
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await flush(0);
    // Walk several polls of the ramp.
    await flush(600);
    await flush(900);
    await flush(1200);

    const retryUrls = fetchMock.mock.calls.filter((c: unknown[]) =>
      String(c[0]).includes("retry=1"),
    );
    expect(fetchMock.mock.calls.length).toBe(5);
    expect(retryUrls).toHaveLength(1);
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

describe("InlineVideoPlayer — an explicit playUrl (the coach post slideout, 2026-10-24)", () => {
  const PLAY = "/api/org/members/c1/posts/p1/play?orgKind=community";

  it("probes playUrl with &probe=1 when it already has a query, and falls back to playUrl itself as src", async () => {
    const fetchMock = vi.fn().mockResolvedValue(probeResponse({ state: "playable" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<InlineVideoPlayer playUrl={PLAY} posterUrl={null} platform="TIKTOK" />);
    await flush(0);
    expect(fetchMock.mock.calls[0][0]).toBe(`${PLAY}&probe=1`);
    expect(screen.getByTestId("inline-video-player").getAttribute("src")).toBe(PLAY);
  });

  it("uses ?probe=1 when playUrl has no query", async () => {
    const fetchMock = vi.fn().mockResolvedValue(probeResponse({ state: "playable", url: "https://cdn.example.com/a.mp4" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<InlineVideoPlayer playUrl="/api/x/play" posterUrl={null} platform="INSTAGRAM" />);
    await flush(0);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/x/play?probe=1");
    expect(screen.getByTestId("inline-video-player").getAttribute("src")).toBe("https://cdn.example.com/a.mp4");
  });

  it("Retry re-probes playUrl with &probe=1&retry=1, never the inspiration route", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(probeResponse({ state: "unavailable", reason: "no-source-video" }))
      .mockResolvedValueOnce(probeResponse({ state: "playable" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<InlineVideoPlayer playUrl={PLAY} posterUrl={null} platform="TIKTOK" />);
    await flush(0);
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await flush(0);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([`${PLAY}&probe=1`, `${PLAY}&probe=1&retry=1`]);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/inspiration/"))).toBe(false);
  });

  it("re-probes when playUrl changes (a different post)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(probeResponse({ state: "playable" }));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<InlineVideoPlayer playUrl={PLAY} posterUrl={null} platform="TIKTOK" />);
    await flush(0);
    rerender(
      <InlineVideoPlayer playUrl="/api/org/members/c1/posts/p2/play?orgKind=community" posterUrl={null} platform="TIKTOK" />,
    );
    await flush(0);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      `${PLAY}&probe=1`,
      "/api/org/members/c1/posts/p2/play?orgKind=community&probe=1",
    ]);
  });

  it("without playUrl the derived inspiration URLs are unchanged", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(probeResponse({ state: "unavailable", reason: "tiktok-mirror-failed" }))
      .mockResolvedValueOnce(probeResponse({ state: "playable" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    await flush(0);
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await flush(0);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO&probe=1",
      "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO&probe=1&retry=1",
    ]);
    expect(screen.getByTestId("inline-video-player").getAttribute("src")).toBe(
      "/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO",
    );
  });

  // Owner 2026-10-29 ("it doesn't allow me to play the video"): the coach
  // slideout waits longer on `preparing`. Opt-in only: every other caller keeps
  // the 23-poll / 57.9s ceiling pinned above.
  it("preparingWaitMs keeps polling past 57.9s on a ramp capped at 5s, then times out inside the budget", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<InlineVideoPlayer playUrl={PLAY} posterUrl={null} platform="TIKTOK" preparingWaitMs={180_000} />);
    await flush(0);

    const gaps = [600, 900, 1200, 1800, 2400, 3000, 4000, ...Array<number>(33).fill(5000)];
    let elapsed = 0;
    for (const [i, gap] of gaps.entries()) {
      // Never a gap wider than 5s: just short of it, nothing new is asked.
      await flush(gap - 1);
      expect(fetchMock).toHaveBeenCalledTimes(i + 1);
      await flush(1);
      elapsed += gap;
    }
    expect(fetchMock).toHaveBeenCalledTimes(41);
    expect(elapsed).toBe(178_900);
    expect(screen.getByTestId("inline-video-player-unavailable")).toHaveTextContent(
      "We couldn't finish preparing this video in time.",
    );
    await flush(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(41);
  });

  it("preparingWaitMs: still preparing at 70s, where the default player has already given up", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(probeResponse({ state: "preparing", reason: "tiktok-mirror-pending" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<InlineVideoPlayer playUrl={PLAY} posterUrl={null} platform="TIKTOK" preparingWaitMs={180_000} />);
    await flush(0);
    for (let t = 0; t < 70_000; t += 500) await flush(500);
    expect(screen.getByTestId("inline-video-player-preparing")).toBeInTheDocument();
    // 7 ramp gaps (13.9s) then 11 × 5s: 19 probes by 70s, gentler than the default's 23 by 57.9s.
    expect(fetchMock).toHaveBeenCalledTimes(19);
  });

  it("preparingPollPlan: omitted is exactly the default plan; 180s is 41 polls on the 5s-capped ramp", () => {
    expect(preparingPollPlan()).toEqual({ schedule: [600, 900, 1200, 1800, 2400, 3000], maxPolls: 23 });
    const plan = preparingPollPlan(COACH_PREPARING_WAIT_MS);
    expect(plan.maxPolls).toBe(41);
    expect(Math.max(...plan.schedule)).toBe(5000);
    expect(EXTENDED_POLL_SCHEDULE_MS.slice(0, 6)).toEqual([600, 900, 1200, 1800, 2400, 3000]);
  });

  it("names Facebook in the unsupported copy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(probeResponse({ state: "unsupported", reason: "no-playable-media-for-FACEBOOK" })),
    );
    render(<InlineVideoPlayer playUrl={PLAY} posterUrl={null} platform="FACEBOOK" postUrl="https://www.facebook.com/reel/1" />);
    await flush(0);
    expect(screen.getByText("Facebook playback isn't available on RippleUGC yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open on Facebook/ })).toHaveAttribute("href", "https://www.facebook.com/reel/1");
  });
});
