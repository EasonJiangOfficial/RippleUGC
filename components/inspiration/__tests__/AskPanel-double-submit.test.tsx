// @vitest-environment jsdom
/**
 * ONE SUBMIT PER QUESTION — the owner's live report, 2026-08-16.
 *
 * Typing *"Find the top 10 viral videos in Ai tool from this week"* posted the
 * question TWICE. The guard was `if (!trimmed || busy) return;` and `busy` is
 * React STATE: it does not change until React re-renders, so two submit events
 * raised in the SAME frame — a double click, a repeated Enter, the
 * touchend+click pair every mobile browser fires — both read `busy === false`
 * and both went through. Two rows, two worker jobs, two of the ten metered Ask
 * slots an hour, one answer.
 *
 * ⚠️ THE POINT OF THIS FILE IS THAT ONE CLICK PROVES NOTHING. Both tests fire
 * TWO submits with no `await` between them, so React cannot commit `busy`
 * in the gap. Against a state-only guard they post twice and fail; they pass
 * only because `submittingRef` is checked and set synchronously.
 *
 * The same shape as the `submittingRef` guards in AskProposalCard.tsx and
 * AddToPlannerSlideout.tsx, which exist for this exact reason.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AskPanel } from "@/components/inspiration/AskPanel";

// One cached component per tag — an uncached passthrough mints a new
// forwardRef identity per render, React remounts the subtree, and every
// keystroke typed into the composer is lost. See AskPanelFullPage.test.tsx,
// where that was first found.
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

/** The owner's question, verbatim. */
const QUESTION = "Find the top 10 viral videos in Ai tool from this week";

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// jsdom has no Element.scrollTo, and the panel's scroll-to-bottom effect runs
// on every turns change.
Element.prototype.scrollTo = vi.fn();

let fetchMock: ReturnType<typeof vi.fn>;
/** Every POST /api/inspiration/ask the panel made — the thing under test. */
let asksStarted: string[];

beforeEach(() => {
  asksStarted = [];
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/campaigns")) return jsonResponse([]);
    if (url.endsWith("/api/inspiration/niches")) return jsonResponse({ niches: [] });
    if (url.endsWith("/api/inspiration/ask") && init?.method === "POST") {
      asksStarted.push(String(JSON.parse(String(init.body)).question));
      return jsonResponse({ id: `ask-${asksStarted.length}`, status: "pending", citations: [] });
    }
    // History list on mount.
    if (url.endsWith("/api/inspiration/ask")) return jsonResponse({ items: [], nextCursor: null });
    // Poll for the answer.
    if (url.includes("/api/inspiration/ask/")) {
      return jsonResponse({
        id: "ask-1",
        question: QUESTION,
        status: "done",
        answer: "Our corpus has nothing matching that yet.",
        citations: [],
      });
    }
    if (url.endsWith("/api/help/chat")) {
      throw new Error(`help route must not be used for a research question: ${url}`);
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Render the full-screen agent and type the question into the composer. */
async function openWithQuestion() {
  const user = userEvent.setup();
  render(<AskPanel access="full" takeover={{ open: true, onClose: () => {} }} />);
  const input = await screen.findByLabelText("Ask a question about UGC trends");
  await user.type(input, QUESTION);
  return input.closest("form") as HTMLFormElement;
}

/**
 * Raise `count` submit events with NO await in between, inside a single act()
 * — the same-frame condition. Awaiting between them would let React commit
 * `busy`, which is exactly the case the broken guard already handled and the
 * reason a one-click test proves nothing.
 */
async function submitTwice(form: HTMLFormElement, count = 2) {
  await act(async () => {
    for (let i = 0; i < count; i++) fireEvent.submit(form);
  });
}

describe("AskPanel — one submit per question", () => {
  it("posts ONE ask when two submits land in the same frame", async () => {
    const form = await openWithQuestion();

    await submitTwice(form);
    await waitFor(() => expect(asksStarted.length).toBeGreaterThan(0));

    // The whole bug: this was 2.
    expect(asksStarted).toEqual([QUESTION]);
  });

  it("shows the question ONCE in the transcript", async () => {
    const form = await openWithQuestion();

    await submitTwice(form, 3);
    await waitFor(() => expect(asksStarted.length).toBeGreaterThan(0));

    // The owner's screen showed the question twice. One submit, one user turn.
    await waitFor(() =>
      expect(screen.getAllByText(QUESTION)).toHaveLength(1),
    );
    expect(asksStarted).toHaveLength(1);
  });
});
