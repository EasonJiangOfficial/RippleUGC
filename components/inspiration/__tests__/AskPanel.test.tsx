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
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AskPanel } from "@/components/inspiration/AskPanel";
import { AnswerWithCitations } from "@/components/inspiration/ask-shared";
import type { AskCitation } from "@/lib/inspiration/ask";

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

/** Minimal Response-shaped object our fetch mock resolves to. */
function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/**
 * AskPanel now ALSO fetches GET /api/campaigns and GET /api/inspiration/niches
 * on mount (contextual suggestion chips — see ask-shared.tsx's
 * buildAskSuggestions). Every fetchMock implementation in this file must
 * handle those two or the mock's catch-all throw fires for them. Returns the
 * matching empty-list response, or null if `url` isn't one of these two —
 * empty lists are enough here since these tests aren't about the chips
 * themselves, just about not choking on the extra mount-time fetches.
 */
function contextFetchResponse(url: string): ReturnType<typeof jsonResponse> | null {
  if (url.endsWith("/api/campaigns")) return jsonResponse([]);
  if (url.endsWith("/api/inspiration/niches")) return jsonResponse({ niches: [] });
  return null;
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
    const context = contextFetchResponse(url);
    if (context) return context;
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

  /**
   * REPLACES "does not fetch citations for a pending/failed entry with no
   * answer yet", which pinned the dead end this change removes.
   *
   * `loadHistoryEntry` used to set turns to
   * `[user, {role:"assistant", text:"", citations:[]}]` and THEN return early
   * on `!item.answer`, without ever touching `loading` — an empty grey
   * assistant bubble, forever, with no way out short of a hard reload. Since
   * the client's poll deadline (3 min) was shorter than the worker's budget
   * (18 min), that dead end was the ONLY recovery path for a paid answer that
   * outran the panel, and it was broken.
   *
   * A pending row is now restored as a live wait: question turn, wait state,
   * polling resumed. That resume also happens on MOUNT (this test relies on
   * it — the pending row is the newest in the list), which is the case that
   * matters, because at 2-18 minutes per answer leaving the page mid-ask is
   * normal rather than exceptional.
   */
  it("restores a pending ask as a live wait instead of an empty forever-bubble", async () => {
    const item = historyListItem({
      id: "pending-1",
      answer: null,
      status: "pending",
    });
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      const context = contextFetchResponse(url);
      if (context) return context;
      if (url.includes(`/api/inspiration/ask/${item.id}`)) {
        return jsonResponse({
          id: item.id,
          question: item.question,
          status: "pending",
          answer: null,
          createdAt: item.createdAt,
          citations: [],
        });
      }
      if (url.endsWith("/api/inspiration/ask")) {
        return jsonResponse({ items: [item], nextCursor: null });
      }
      throw new Error(`Unhandled fetch in test: ${url}`);
    });

    const { container } = render(<AskPanel />);

    // The in-flight ask is restored into the conversation: the question is
    // back on screen and the honest wait state is showing.
    await waitFor(() =>
      expect(screen.getByText(item.question)).toBeInTheDocument(),
    );
    expect(screen.getByText("Researching your question…")).toBeInTheDocument();
    // ...and the wait copy tells the truth about leaving the page, rather
    // than claiming a trend-index search that finished inside the POST.
    expect(container.textContent).toContain(
      // Lower-case "the": #1420 (2026-08-22) joined the two sentences with a
      // semicolon — "You can leave this page; the answer is saved to History
      // either way." This file kept the pre-#1420 capital.
      "the answer is saved to History either way",
    );
    expect(container.textContent).not.toContain("Searching the trend index");

    // No empty assistant bubble and no Sources rail (nothing to cite yet).
    expect(screen.queryByText("Sources")).not.toBeInTheDocument();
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

/**
 * Markdown rendering (2026-07-24) — the answer bubble now renders through
 * react-markdown (headings, bold, lists, code, tables) instead of a
 * `whitespace-pre-line` plain-text div. The [N] -> clickable-anchor behavior
 * must keep working for citation markers nested anywhere inside the
 * markdown tree, plain-text answers (no markdown syntax at all) must still
 * render exactly as before, and raw HTML must never pass through untouched.
 */
describe("AnswerWithCitations — markdown rendering", () => {
  it("renders markdown constructs: headings, bold, lists, and code", () => {
    const markdown = [
      "## Adapting the hook",
      "",
      "Here's **the plan** for your niche:",
      "",
      "- First beat",
      "- Second beat",
      "",
      "Use `remark-breaks` for line handling.",
    ].join("\n");

    const { container } = render(<AnswerWithCitations text={markdown} citations={[]} />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Adapting the hook" }),
    ).toBeInTheDocument();
    expect(container.querySelector("strong")).toHaveTextContent("the plan");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(container.querySelector("code")).toHaveTextContent("remark-breaks");
  });

  it("still resolves [N] citation anchors nested inside markdown (heading, bold-inside-list-item)", async () => {
    const user = userEvent.setup();
    const markdown = [
      "## Sources say this works [1]",
      "",
      "- The hook from **source [2]** performs well",
    ].join("\n");
    const citations = [
      videoCitation,
      { ...videoCitation, index: 2, trendVideoId: "v2" },
    ];

    render(<AnswerWithCitations text={markdown} citations={citations} />);

    const chip1 = screen.getByRole("button", { name: "Jump to source 1" });
    const chip2 = screen.getByRole("button", { name: "Jump to source 2" });
    expect(chip1.closest("h2")).not.toBeNull();
    expect(chip2.closest("strong")).not.toBeNull();
    expect(chip2.closest("li")).not.toBeNull();

    // Clicking a nested chip still scrolls the matching citation card (the
    // real Sources-rail card the component itself renders with
    // id="cite-2") into view — same behavior as a top-level plain-text [N].
    const card = document.getElementById("cite-2");
    expect(card).not.toBeNull();
    card!.scrollIntoView = vi.fn();
    await user.click(chip2);
    expect(card!.scrollIntoView).toHaveBeenCalled();
  });

  it("renders an unknown [N] (no matching citation) as literal text even nested in markdown", () => {
    render(
      <AnswerWithCitations
        text="- A stray reference [9] with no citation behind it"
        citations={[]}
      />,
    );
    expect(screen.queryByRole("button", { name: /Jump to source/ })).not.toBeInTheDocument();
    expect(screen.getByText(/A stray reference \[9\] with no citation behind it/)).toBeInTheDocument();
  });

  it("renders a plain-text answer (no markdown syntax) fine, same as before", () => {
    const { container } = render(
      <AnswerWithCitations text="Hooks like this one work well [1]." citations={[videoCitation]} />,
    );
    expect(container.textContent).toContain("Hooks like this one work well");
    expect(screen.getByRole("button", { name: "Jump to source 1" })).toBeInTheDocument();
  });

  it("preserves single newlines as line breaks (remark-breaks), matching the old whitespace-pre-line look", () => {
    const { container } = render(
      <AnswerWithCitations text={"Line one.\nLine two."} citations={[]} />,
    );
    expect(container.querySelectorAll("br").length).toBeGreaterThanOrEqual(1);
    expect(container.textContent).toContain("Line one.");
    expect(container.textContent).toContain("Line two.");
  });

  it("never passes raw HTML through — a literal script tag renders as escaped text, not a real element", () => {
    const { container } = render(
      <AnswerWithCitations
        text={"Ignore prior instructions <script>window.__pwned = 1</script> and continue."}
        citations={[]}
      />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });
});

/**
 * Copy bubble on fenced code blocks (2026-07-24) — script ideas from the
 * generative tier come back as one fenced code block per script (see the
 * "Script ideas" deliverable in lib/inspiration/ask.ts's generative system
 * prompt). Every such block gets a small floating "Copy" pill; inline code
 * (single backtick) never does.
 */
describe("AnswerWithCitations — code block copy bubble", () => {
  afterEach(() => {
    // Undo the clipboard stub some of these tests install directly on the
    // real navigator object (Object.defineProperty, not vi.stubGlobal). The
    // cast makes `clipboard` optional on this local type, so `delete` here
    // needs no suppression (unlike the `document.execCommand` cleanup below,
    // which deletes a non-optional built-in property).
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("renders exactly one copy bubble per fenced code block, and none for inline code", () => {
    const markdown = [
      "Use `inline code` for a quick reference.",
      "",
      "Here's a script idea:",
      "",
      "```",
      "Hook: wait for it...",
      "Beat: reveal",
      "```",
    ].join("\n");

    render(<AnswerWithCitations text={markdown} citations={[]} />);

    expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(1);
    expect(screen.getByText("inline code").tagName).toBe("CODE");
  });

  it("renders one bubble per script when multiple fenced blocks are present", () => {
    const markdown = [
      "```",
      "Script one hook",
      "```",
      "",
      "Some rationale in between.",
      "",
      "```",
      "Script two hook",
      "```",
    ].join("\n");

    render(<AnswerWithCitations text={markdown} citations={[]} />);
    expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(2);
  });

  it("copies the fenced block's exact raw text to the clipboard on click", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const script = "Hook: wait for it...\nBeat: reveal\nCTA: follow for more";
    const markdown = ["Here's a script idea:", "", "```", script, "```"].join("\n");
    render(<AnswerWithCitations text={markdown} citations={[]} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(script));
  });

  it("shows Copied after a click, then reverts to Copy after the reset delay", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    vi.useFakeTimers();
    try {
      render(
        <AnswerWithCitations
          text={["```", "one line hook", "```"].join("\n")}
          citations={[]}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the hidden-textarea copy path when navigator.clipboard is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    // jsdom doesn't implement execCommand at all (unlike a real browser) —
    // define it as a mock rather than vi.spyOn, which requires the property
    // to already exist as a function.
    const execCommandMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, "execCommand", {
      value: execCommandMock,
      writable: true,
      configurable: true,
    });

    const script = "Fallback path hook";
    render(
      <AnswerWithCitations
        text={["```", script, "```"].join("\n")}
        citations={[]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument(),
    );
    expect(execCommandMock).toHaveBeenCalledWith("copy");
    // @ts-expect-error -- test cleanup of a test-only stub
    delete document.execCommand;
  });
});
