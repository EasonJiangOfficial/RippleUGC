// @vitest-environment jsdom
/**
 * The PUSH half of the transcript wait (app/api/transcribe/events/route.ts).
 *
 * The poll is a WAIT: on a job that finishes in ~3 s it can sit on a ready
 * transcript for the rest of a backoff interval. The SSE stream fires the
 * moment the worker is done and wakes the SAME poll loop early — one code
 * path produces the result, so the stream can never disagree with the poll
 * about what the transcript is.
 *
 * What must hold:
 *   - a 200 answered from cache opens NO connection at all;
 *   - the stream opens only after a 202;
 *   - a message re-POSTs immediately instead of waiting out the backoff;
 *   - losing the stream (no EventSource, or an error) costs LATENCY, never
 *     the transcript — the poll still delivers it;
 *   - the connection is closed on completion and on unmount.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, fireEvent, screen } from "@testing-library/react";
import {
  useReferenceTranscript,
  __transcriptCacheForTests,
} from "@/components/posts/useReferenceTranscript";

/** Minimal EventSource stand-in — jsdom has none. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
  }
}

function Probe({ id }: { readonly id: string }) {
  const { transcript, requestTranscript } = useReferenceTranscript({
    referenceType: "PUBLIC_CREATOR_VIDEO",
    referenceVideoId: id,
  });
  return (
    <div>
      <button type="button" onClick={() => void requestTranscript()}>
        Transcribe
      </button>
      {transcript ? <p data-testid="t">{transcript}</p> : null}
    </div>
  );
}

/** The hook's flat poll cadence — see POLL_INTERVAL_MS in the hook. */
const POLL_INTERVAL_MS = 5_000;

const processing = () =>
  ({ ok: true, status: 202, json: async () => ({ status: "processing" }) }) as Response;
const done = (transcript: string) =>
  ({ ok: true, status: 200, json: async () => ({ transcript }) }) as Response;

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  __transcriptCacheForTests.clear();
  FakeEventSource.instances = [];
  vi.useFakeTimers();
  fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function clickTranscribe() {
  await act(async () => {
    fireEvent.click(screen.getByText("Transcribe"));
  });
}

describe("transcript SSE push", () => {
  it("opens no stream when the first POST already returns the transcript", async () => {
    fetchSpy.mockResolvedValueOnce(done("cached"));
    render(<Probe id="v-cached" />);
    await clickTranscribe();

    expect(screen.getByTestId("t").textContent).toBe("cached");
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it("subscribes for THIS video after a 202", async () => {
    fetchSpy.mockResolvedValue(processing());
    render(<Probe id="v-202" />);
    await clickTranscribe();

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0].url).toBe(
      "/api/transcribe/events?videoId=v-202&referenceType=PUBLIC_CREATOR_VIDEO",
    );
  });

  it("re-POSTs on the worker's message instead of waiting out the backoff", async () => {
    fetchSpy
      .mockResolvedValueOnce(processing())
      .mockResolvedValueOnce(done("pushed"));
    render(<Probe id="v-push" />);
    await clickTranscribe();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // No timer advanced: the wake is what drives the second POST.
    await act(async () => {
      FakeEventSource.instances[0].onmessage?.({ data: '{"status":"ready"}' });
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("t").textContent).toBe("pushed");
    expect(FakeEventSource.instances[0].closed).toBe(true);
  });

  it("wakes the loop exactly once for a burst of messages", async () => {
    fetchSpy
      .mockResolvedValueOnce(processing())
      .mockResolvedValueOnce(done("pushed"));
    render(<Probe id="v-burst" />);
    await clickTranscribe();

    await act(async () => {
      const es = FakeEventSource.instances[0];
      es.onmessage?.({ data: '{"status":"ready"}' });
      es.onmessage?.({ data: '{"status":"ready"}' });
      es.onmessage?.({ data: '{"status":"ready"}' });
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("still delivers the transcript by POLL when the stream errors out", async () => {
    fetchSpy
      .mockResolvedValueOnce(processing())
      .mockResolvedValueOnce(done("polled"));
    render(<Probe id="v-proxy" />);
    await clickTranscribe();

    // A corporate proxy kills the stream. Nothing is surfaced to the user.
    await act(async () => {
      FakeEventSource.instances[0].onerror?.(new Event("error"));
    });
    expect(screen.queryByTestId("t")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    });
    expect(screen.getByTestId("t").textContent).toBe("polled");
  });

  it("works unchanged where EventSource does not exist", async () => {
    vi.stubGlobal("EventSource", undefined);
    fetchSpy
      .mockResolvedValueOnce(processing())
      .mockResolvedValueOnce(done("polled"));
    render(<Probe id="v-nosse" />);
    await clickTranscribe();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    });
    expect(screen.getByTestId("t").textContent).toBe("polled");
  });

  it("closes the stream on unmount — no connection leak per viewer", async () => {
    fetchSpy.mockResolvedValue(processing());
    const { unmount } = render(<Probe id="v-unmount" />);
    await clickTranscribe();
    expect(FakeEventSource.instances[0].closed).toBe(false);

    unmount();
    expect(FakeEventSource.instances[0].closed).toBe(true);
  });
});
