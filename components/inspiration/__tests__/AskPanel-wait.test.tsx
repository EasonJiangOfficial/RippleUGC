// @vitest-environment jsdom
/**
 * AskPanel — the long-wait contract.
 *
 * The Ask worker's budget runs to 18 minutes (link resolution + the web-tier
 * LLM timeout + lock slack, behind `concurrency: 1` — see
 * lib/inspiration/ask-budgets.ts). The client used to stop polling at 3
 * minutes, i.e. before a TYPICAL generative ask finishes, and then told the
 * user to "please try again". A retry POSTs a new row and a new job (`jobId`
 * is per-row, so nothing dedupes), which is a second full-price metered call
 * plus a second of the 10 hourly slots consumed — for an answer that had
 * already been bought and was still on its way.
 *
 * Everything pinned here is about not doing that again:
 *  - the deadline covers the worker's whole budget,
 *  - the interval backs off instead of firing ~740 requests per answer,
 *  - a few consecutive network blips don't throw an in-flight answer away,
 *  - a genuinely unreachable row (404) stops immediately rather than retrying,
 *  - hitting the deadline says "still running, check History", never "try
 *    again", and never re-POSTs,
 *  - a terminal failure is NOT painted as an answer with a Sources rail,
 *  - the wait shows the citations the POST already returned, and
 *  - unmounting stops the loop.
 *
 * framer-motion is mocked to plain passthrough elements (same pattern as
 * AskPanel.test.tsx / AskPanelFullPage.test.tsx). Timers are faked because
 * the real waits here are minutes long.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { AskPanel } from "@/components/inspiration/AskPanel";
import type { AskCitation } from "@/lib/inspiration/ask";
import {
  ASK_POLL_DEADLINE_MS,
  ASK_POLL_FAST_INTERVAL_MS,
  ASK_POLL_MAX_CONSECUTIVE_FAILURES,
} from "@/lib/inspiration/ask-budgets";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } = props;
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

Element.prototype.scrollTo = vi.fn();

const videoCitation: AskCitation = {
  kind: "video",
  index: 1,
  trendVideoId: "v1",
  postUrl: "https://www.tiktok.com/@alice/video/1",
  platform: "TIKTOK",
  creatorHandle: "alice",
  hook: "Did you know?",
  format: "POV hook",
  thumbnailUrl: null,
  viewCount: 1000,
  likeCount: 100,
  source: "TREND_VIDEO",
};

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function contextFetchResponse(url: string) {
  if (url.endsWith("/api/campaigns")) return jsonResponse([]);
  if (url.endsWith("/api/inspiration/niches")) return jsonResponse({ niches: [] });
  return null;
}

/** The general fallback chip — clicking it submits without focusing the
 *  composer (focus would expand into the full-page takeover). */
const CHIP = "What are the trending hooks right now?";

const ROW_ID = "q1";

/**
 * Wire a fetch mock: mount context + history list are always handled, POST
 * returns `startStatus`, and each GET of the row is delegated to `onPoll`
 * (1-based call index) so a test can script a sequence of poll outcomes.
 */
function wireFetch(
  fetchMock: ReturnType<typeof vi.fn>,
  {
    startCitations = [] as AskCitation[],
    onPoll,
  }: {
    startCitations?: AskCitation[];
    onPoll: (call: number) => ReturnType<typeof jsonResponse>;
  },
) {
  const counts = { post: 0, poll: 0 };
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const context = contextFetchResponse(url);
    if (context) return context;
    if (url.endsWith("/api/inspiration/ask") && init?.method === "POST") {
      counts.post++;
      return jsonResponse({
        id: ROW_ID,
        status: "pending",
        citations: startCitations,
      });
    }
    if (url.endsWith("/api/inspiration/ask")) {
      return jsonResponse({ items: [], nextCursor: null });
    }
    if (url.includes(`/api/inspiration/ask/${ROW_ID}`)) {
      counts.poll++;
      return onPoll(counts.poll);
    }
    throw new Error(`Unhandled fetch in test: ${url}`);
  });
  return counts;
}

const pendingPoll = () =>
  jsonResponse({ id: ROW_ID, status: "pending", answer: null, citations: [] });

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Render, settle the mount fetches, then fire an ask via a suggestion chip.
 *
 * `fireEvent`, not `userEvent`: user-event's own internal waits deadlock
 * against faked timers here, and clicking a chip needs no pointer simulation.
 * Focusing the composer would expand into the full-page takeover, so the chip
 * is also the only way to submit from the inline console.
 */
async function startAsk() {
  const view = render(<AskPanel />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  fireEvent.click(screen.getByRole("button", { name: CHIP }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return view;
}

describe("AskPanel — poll deadline and backoff", () => {
  it("keeps watching past the old 3-minute cutoff, all the way to the worker's budget", async () => {
    const counts = wireFetch(fetchMock, {
      onPoll: (call) =>
        call < 30
          ? pendingPoll()
          : jsonResponse({
              id: ROW_ID,
              status: "done",
              answer: "Delayed-reveal unboxings are peaking.",
              citations: [],
            }),
    });

    await startAsk();
    // Well past the deleted POLL_TIMEOUT_MS (3 min) — the old client had
    // already given up and told the user to try again by here.
    await advance(10 * 60 * 1000);

    expect(
      screen.getByText("Delayed-reveal unboxings are peaking."),
    ).toBeInTheDocument();
    // Exactly one billed research run.
    expect(counts.post).toBe(1);
  });

  it("backs the interval off — an 18-minute wait costs a fraction of a flat 1.5s poll", async () => {
    const counts = wireFetch(fetchMock, { onPoll: () => pendingPoll() });

    await startAsk();
    await advance(ASK_POLL_DEADLINE_MS + 5000);

    const flatCost = Math.ceil(ASK_POLL_DEADLINE_MS / ASK_POLL_FAST_INTERVAL_MS);
    expect(counts.poll).toBeGreaterThan(20); // it really did keep polling
    expect(counts.poll).toBeLessThan(flatCost / 4);
  });

  it("on timeout says the answer is still running — never 'try again', and never re-POSTs", async () => {
    const counts = wireFetch(fetchMock, { onPoll: () => pendingPoll() });

    const { container } = await startAsk();
    await advance(ASK_POLL_DEADLINE_MS + 5000);

    expect(container.textContent).toContain(
      "The research agent is still working",
    );
    expect(container.textContent).toContain("will appear in History");
    // The retry invitation that cost a second metered call is gone.
    expect(container.textContent).not.toContain("Please try again");
    expect(container.textContent).not.toContain("took too long");
    expect(counts.post).toBe(1);
  });
});

describe("AskPanel — poll failure tolerance", () => {
  it("absorbs consecutive network blips and still delivers the paid answer", async () => {
    const blips = ASK_POLL_MAX_CONSECUTIVE_FAILURES - 1;
    wireFetch(fetchMock, {
      onPoll: (call) => {
        if (call <= blips) return jsonResponse({ error: "upstream" }, 502);
        return jsonResponse({
          id: ROW_ID,
          status: "done",
          answer: "Survived the blips.",
          citations: [],
        });
      },
    });

    await startAsk();
    await advance(5 * 60 * 1000);

    expect(screen.getByText("Survived the blips.")).toBeInTheDocument();
  });

  it("gives up once the failures are consecutive enough to mean the connection is gone", async () => {
    wireFetch(fetchMock, {
      onPoll: () => jsonResponse({ error: "upstream" }, 502),
    });

    const { container } = await startAsk();
    await advance(2 * 60 * 1000);

    expect(
      screen.queryByText("Researching your question…"),
    ).not.toBeInTheDocument();
    expect(container.textContent).toContain("upstream");
  });

  it("treats a 404 as terminal immediately — the row is gone, retrying can't help", async () => {
    const counts = wireFetch(fetchMock, {
      onPoll: () => jsonResponse({ error: "Not found" }, 404),
    });

    await startAsk();
    await advance(60 * 1000);

    expect(
      screen.getByText("That question is no longer available."),
    ).toBeInTheDocument();
    // One poll, not ASK_POLL_MAX_CONSECUTIVE_FAILURES of them.
    expect(counts.poll).toBe(1);
  });
});

describe("AskPanel — honest wait state", () => {
  it("renders the POST's citations in the Sources rail DURING the wait, before any answer text", async () => {
    wireFetch(fetchMock, {
      startCitations: [videoCitation],
      onPoll: () => pendingPoll(),
    });

    await startAsk();
    await advance(3000);

    // Still waiting...
    expect(screen.getByText("Researching your question…")).toBeInTheDocument();
    // ...but the sources the answer will cite are already on screen, which is
    // what app/api/inspiration/ask/route.ts has always claimed happens.
    expect(screen.getByText("Sources")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open video by @alice on TIKTOK" }),
    ).toBeInTheDocument();
  });

  it("shows an elapsed clock that advances, not one static line for the whole wait", async () => {
    wireFetch(fetchMock, { onPoll: () => pendingPoll() });

    await startAsk();
    await advance(1000);
    expect(screen.getByLabelText("Time elapsed").textContent).toBe("0:01");

    await advance(74 * 1000);
    expect(screen.getByLabelText("Time elapsed").textContent).toBe("1:15");
  });

  it("leaves the composer usable for drafting while an answer is in flight", async () => {
    wireFetch(fetchMock, { onPoll: () => pendingPoll() });

    await startAsk();
    await advance(3000);

    const composer = screen.getByPlaceholderText(
      "Ask anything, or paste a TikTok or Instagram link for its script…",
    );
    expect(composer).not.toBeDisabled();
    // The send button still holds, so a second billed ask can't be fired.
    expect(screen.getByRole("button", { name: "Send question" })).toBeDisabled();
  });
});

describe("AskPanel — terminal failure treatment", () => {
  it("renders a failed ask as a failure, not as an answer with a Sources rail", async () => {
    wireFetch(fetchMock, {
      startCitations: [videoCitation],
      onPoll: () =>
        jsonResponse({
          id: ROW_ID,
          status: "failed",
          answer: "Sorry — I couldn't complete that research run.",
          citations: [videoCitation],
        }),
    });

    const { container } = await startAsk();
    await advance(5000);

    expect(screen.getByText("Research failed")).toBeInTheDocument();
    expect(
      screen.getByText("Sorry — I couldn't complete that research run."),
    ).toBeInTheDocument();
    // No Sources rail: the agent did not research these sources to that
    // conclusion — it never reached a conclusion at all.
    expect(screen.queryByText("Sources")).not.toBeInTheDocument();
    expect(container.textContent).toContain("there are no sources to show");
  });
});

describe("AskPanel — unmount cleanup", () => {
  it("stops polling when the panel unmounts mid-ask", async () => {
    const counts = wireFetch(fetchMock, { onPoll: () => pendingPoll() });

    const { unmount } = await startAsk();
    await advance(5000);
    const pollsBefore = counts.poll;
    expect(pollsBefore).toBeGreaterThan(0);

    unmount();
    await advance(60 * 1000);

    expect(counts.poll).toBe(pollsBefore);
  });
});
