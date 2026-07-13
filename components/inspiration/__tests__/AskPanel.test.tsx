// @vitest-environment jsdom
/**
 * AskPanel — citations-persistence regression suite (bug: cited [1]-[8]
 * markers rendered with no attached video cards on refresh/history/revisit,
 * because citations were never persisted past the single live session — see
 * prisma/migrations/20260712100000_ask_citations_persist and
 * lib/inspiration/ask-citations.ts).
 *
 * Pinned:
 *  - `loadHistoryEntry` used to hardcode `citations: []` — the regression
 *    test below fetches GET /api/inspiration/ask/[id] for the clicked entry
 *    and renders its real citations (Sources rail + inline [N] chips).
 *  - A legacy row (citations column null pre-migration, sanitized to [] by
 *    the API) renders exactly as before the fix: bare "[1]" literal text, no
 *    Sources rail, no crash.
 *  - A malformed citations payload (wrong shape entirely, or an array with a
 *    junk entry mixed in with a valid one) never crashes the panel — the
 *    real `sanitizeAskCitations` (not a test double) drops what it can't
 *    trust and renders the rest.
 *
 * framer-motion is mocked to plain passthrough elements (see
 * CreatorShareSection.test.tsx for the same pattern) so the real
 * history/citation-loading logic renders without animation timing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AskPanel } from "@/components/inspiration/AskPanel";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const videoCitation = {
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

/** Minimal Response-shaped object our fetch mock resolves to. */
function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

// Deliberately NOT one of AskPanel's SUGGESTIONS strings — those render as
// suggestion-chip buttons before any conversation starts, and would collide
// with text queries against the history drawer's item.
const historyListItem = (over: Record<string, unknown> = {}) => ({
  id: "q1",
  question: "Which skincare unboxing hooks convert best this month?",
  answer: "Hooks like this one work well [1].",
  status: "done" as const,
  createdAt: new Date("2026-01-01T00:00:00Z").toISOString(),
  ...over,
});

// jsdom doesn't implement Element.scrollTo — AskPanel's scroll-to-bottom
// effect calls it on every turns/loading change (unrelated to citations, but
// unstubbed it throws and takes the whole render down).
Element.prototype.scrollTo = vi.fn();

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Open the history drawer given a single list item + a queued [id] response. */
async function openHistoryAndClick(
  user: ReturnType<typeof userEvent.setup>,
  listItem: ReturnType<typeof historyListItem>,
  entryResponse: unknown,
) {
  fetchMock.mockImplementation(async (input: unknown) => {
    const url = String(input);
    if (url.endsWith("/api/inspiration/ask")) {
      return jsonResponse({ items: [listItem], nextCursor: null });
    }
    if (url.includes(`/api/inspiration/ask/${listItem.id}`)) {
      return jsonResponse(entryResponse);
    }
    throw new Error(`Unhandled fetch in test: ${url}`);
  });

  const result = render(<AskPanel />);
  await user.click(screen.getByRole("button", { name: "Toggle ask history" }));
  await waitFor(() => screen.getByText(listItem.question));
  await user.click(screen.getByText(listItem.question));
  return result;
}

describe("AskPanel — history entry citations", () => {
  it("fetches and renders the entry's real citations (regression: loadHistoryEntry no longer hardcodes [])", async () => {
    const user = userEvent.setup();
    const item = historyListItem();

    await openHistoryAndClick(user, item, {
      id: item.id,
      question: item.question,
      status: "done",
      answer: item.answer,
      createdAt: item.createdAt,
      citations: [videoCitation],
    });

    // Sources rail appears once citations load.
    await waitFor(() => expect(screen.getByText("Sources")).toBeInTheDocument());
    // The citation card itself rendered (VideoCitationCard's aria-label).
    expect(
      screen.getByRole("link", { name: "Open video by @alice on TIKTOK" }),
    ).toBeInTheDocument();
    // The inline [1] marker became a clickable chip, not literal text.
    expect(
      screen.getByRole("button", { name: "Jump to source 1" }),
    ).toBeInTheDocument();

    // The [id] route was actually hit for this entry (not the list response).
    expect(fetchMock).toHaveBeenCalledWith(`/api/inspiration/ask/${item.id}`);
  });

  it("renders a legacy entry (citations null -> []) exactly as today: bare [n] text, no Sources rail, no crash", async () => {
    const user = userEvent.setup();
    const item = historyListItem({
      id: "legacy-1",
      answer: "Great hooks like [1] and [2] work well.",
    });

    const { container } = await openHistoryAndClick(user, item, {
      id: item.id,
      question: item.question,
      status: "done",
      answer: item.answer,
      createdAt: item.createdAt,
      citations: [], // API already sanitized a null DB column to [].
    });

    await waitFor(() =>
      expect(container.textContent).toContain("Great hooks like [1] and [2] work well."),
    );
    expect(screen.queryByText("Sources")).not.toBeInTheDocument();
    expect(
      screen.queryAllByRole("button", { name: /Jump to source/ }),
    ).toHaveLength(0);
  });

  it("does not fetch citations for a pending/failed entry with no answer yet", async () => {
    const user = userEvent.setup();
    const item = historyListItem({
      id: "pending-1",
      answer: null,
      status: "pending",
    });
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/api/inspiration/ask")) {
        return jsonResponse({ items: [item], nextCursor: null });
      }
      throw new Error(`Unexpected fetch for a pending entry: ${url}`);
    });

    render(<AskPanel />);
    await user.click(screen.getByRole("button", { name: "Toggle ask history" }));
    await waitFor(() => screen.getByText(item.question));
    await user.click(screen.getByText(item.question));

    // Only the list fetch happened — no [id] fetch was ever made.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).not.toHaveBeenCalledWith(`/api/inspiration/ask/${item.id}`);
  });

  describe("malformed citations JSON — real sanitizeAskCitations must not crash the panel", () => {
    it.each([
      [
        "the whole column is the wrong shape (a string, not an array)",
        "not-an-array" as unknown,
        false,
      ],
      [
        "the array mixes a valid citation with a junk entry",
        [videoCitation, { junk: true }],
        true,
      ],
    ])("%s", async (_label, citations, expectRail) => {
      const user = userEvent.setup();
      const item = historyListItem({
        id: "malformed-1",
        answer: "Hooks like [1] work well.",
      });

      const { container } = await openHistoryAndClick(user, item, {
        id: item.id,
        question: item.question,
        status: "done",
        answer: item.answer,
        createdAt: item.createdAt,
        citations,
      });

      // The answer text always renders — a malformed citations payload never
      // takes down the panel.
      await waitFor(() =>
        expect(container.textContent).toContain("Hooks like"),
      );

      if (expectRail) {
        // The junk entry ({ junk: true }, no kind/index) was dropped; only
        // the one valid citation survived sanitizeAskCitations.
        await waitFor(() =>
          expect(screen.getByText("Sources")).toBeInTheDocument(),
        );
        expect(screen.getAllByRole("link", { name: /Open video by @alice/ })).toHaveLength(1);
      } else {
        expect(screen.queryByText("Sources")).not.toBeInTheDocument();
      }
    });
  });
});
