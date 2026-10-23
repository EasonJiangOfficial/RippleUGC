// @vitest-environment jsdom
/**
 * The poll WINDOW, its backoff, and the resume affordance — the three things
 * that made a finished transcript invisible before 2026-09-01.
 *
 * Old behaviour: a flat 5s interval capped at 24 attempts (a hard 120s
 * ceiling), then a dead end — "Still transcribing. Check back in a moment."
 * with no control, so only a full page reload could ever show a transcript
 * that landed a second later, and that reload also threw away the shared
 * transcript cache. The server's OWN download budget reaches 240s (yt-dlp
 * `timeout: 120_000` tried against two binary paths in lib/transcription.ts),
 * i.e. twice the window the client was willing to watch for.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { useReferenceTranscript, __transcriptCacheForTests } from "@/components/posts/useReferenceTranscript";
import { TranscriptStatusLine } from "@/components/posts/TranscriptStatusLine";
import {
  TRANSCRIBE_POLL_WINDOW_MS,
  transcribePollDelayMs,
} from "@/components/posts/transcript-poll";

function Probe({ id }: { readonly id: string }) {
  const {
    transcript,
    transcriptStatus,
    budgetExhausted,
    pollExpired,
    requestTranscript,
  } = useReferenceTranscript({
    referenceType: "PUBLIC_CREATOR_VIDEO",
    referenceVideoId: id,
  });
  return (
    <div>
      <button type="button" onClick={() => void requestTranscript()}>
        Transcribe
      </button>
      <TranscriptStatusLine
        status={transcriptStatus}
        onResume={
          pollExpired && !budgetExhausted ? () => void requestTranscript() : null
        }
      />
      {transcript ? <p data-testid="t">{transcript}</p> : null}
    </div>
  );
}

const processing = () =>
  ({ ok: true, status: 202, json: async () => ({ status: "processing" }) }) as Response;
const done = (transcript: string) =>
  ({ ok: true, status: 200, json: async () => ({ transcript }) }) as Response;

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  __transcriptCacheForTests.clear();
  vi.useFakeTimers();
  fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Run the loop to the end of its window, returning the elapsed ms. */
async function exhaustWindow() {
  let elapsed = 0;
  for (let attempt = 0; ; attempt += 1) {
    const delay = transcribePollDelayMs(attempt);
    if (elapsed + delay >= TRANSCRIBE_POLL_WINDOW_MS) break;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(delay);
    });
    elapsed += delay;
  }
  return elapsed;
}

describe("transcript poll window", () => {
  it("backs off instead of hammering a flat interval, and covers far more than the old 120s ceiling", async () => {
    fetchSpy.mockImplementation(async () => processing());
    render(<Probe id="win-1" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Transcribe" }));
    });

    const elapsed = await exhaustWindow();

    // The window is genuinely longer than the old ceiling AND longer than the
    // server's own 240s download budget.
    expect(elapsed).toBeGreaterThan(240_000);
    // …reached in far fewer requests than a flat 5s loop would have needed
    // to cover the same wall-clock window.
    expect(fetchSpy.mock.calls.length).toBeLessThan(elapsed / 5_000);
    // And the FIRST re-poll is tighter than the old flat 5s, so the common
    // ~3s job (measured 2.0-3.1s end to end) is no longer invisible for five
    // seconds after it finishes.
    expect(transcribePollDelayMs(0)).toBeLessThan(5_000);
  });

  it("never promises a duration while polling", async () => {
    fetchSpy.mockImplementation(async () => processing());
    render(<Probe id="win-2" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Transcribe" }));
    });
    expect(screen.getByRole("status")).not.toHaveTextContent(/minute|second/i);
  });

  it("offers a live resume control when the window expires, and resuming lands the transcript with no reload", async () => {
    fetchSpy.mockImplementation(async () => processing());
    render(<Probe id="win-3" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Transcribe" }));
    });
    await exhaustWindow();

    const resume = screen.getByTestId("transcript-resume");
    expect(resume).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/still running/i);

    // The worker finished in the meantime. Resuming picks it up in place.
    fetchSpy.mockImplementation(async () => done("the script"));
    await act(async () => {
      fireEvent.click(resume);
    });
    expect(screen.getByTestId("t")).toHaveTextContent("the script");
  });

  it("offers NO resume control when the shared daily ASR budget is exhausted", async () => {
    fetchSpy.mockImplementation(
      async () =>
        ({
          ok: false,
          status: 429,
          json: async () => ({
            error: "Transcription is temporarily at capacity. Please try again later.",
            code: "asr_budget_exhausted",
          }),
        }) as Response,
    );
    render(<Probe id="win-4" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Transcribe" }));
    });
    expect(screen.queryByTestId("transcript-resume")).not.toBeInTheDocument();
  });
});
