// @vitest-environment jsdom
/**
 * Full-page chat mode — focusing the inline console's composer expands
 * AskPanel into a ChatGPT/Claude-style full-page takeover (AskPanelFullPage):
 * left sidebar of past threads, centered conversation, docked composer.
 *
 * Covers:
 *  - expand-on-focus: clicking/focusing the compact search bar opens the
 *    full-page dialog (mutation test: deleting the input's onFocus handler
 *    fails this).
 *  - collapse (Esc) restores the inline console with state intact — same
 *    `input` value carried across the expand/collapse boundary because both
 *    surfaces read the same lifted state, not a copy.
 *  - sidebar thread switching loads the right turns into the main thread.
 *  - composer submit wiring: Enter sends, Shift+Enter inserts a newline.
 *
 * framer-motion is mocked to plain passthrough elements (see AskPanel.test.tsx
 * for the same pattern) so AnimatePresence enter/exit doesn't need real
 * animation timing, and `{open && (...)}` toggles synchronously.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AskPanel } from "@/components/inspiration/AskPanel";

vi.mock("framer-motion", () => {
  const React = require("react");
  // Cache one component per tag: the Proxy getter below runs on every JSX
  // evaluation of `motion.div` etc., and an uncached passthrough() would
  // mint a NEW React.forwardRef identity each render. React then treats
  // consecutive renders as different component types and remounts the
  // subtree — losing focus/DOM state on every keystroke typed into a
  // controlled input nested under a `motion.*` element. (Undiscovered until
  // this suite — no existing test in this codebase types multi-character
  // text into something wrapped in `motion.*`; the other ~75 files that
  // copy this same mock pattern only click/read, so it never surfaced.)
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
 * handle those two or the mock's catch-all throw fires for them. Empty lists
 * are enough here — these tests aren't about the chips' content except the
 * dedicated "suggestion chips" test below, which asserts on the general
 * fallback (empty campaigns/niches is exactly that state).
 */
function contextFetchResponse(url: string): ReturnType<typeof jsonResponse> | null {
  if (url.endsWith("/api/campaigns")) return jsonResponse([]);
  if (url.endsWith("/api/inspiration/niches")) return jsonResponse({ niches: [] });
  return null;
}

// jsdom doesn't implement Element.scrollTo — both the inline console and the
// full-page thread call it on every turns/loading change.
Element.prototype.scrollTo = vi.fn();

// The COMPACT bar's placeholder (components/inspiration/AskPanel.tsx), not the
// overlay's — this constant is what the tests click to OPEN the full page. The
// overlay composer is matched separately, by regex, further down.
const COMPOSER_PLACEHOLDER =
  "Ask anything, or paste a TikTok or Instagram link for its script…";

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    const context = contextFetchResponse(url);
    if (context) return context;
    if (url.endsWith("/api/inspiration/ask")) {
      return jsonResponse({ items: [], nextCursor: null });
    }
    throw new Error(`Unhandled fetch in test: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.style.overflow = "unset";
});

describe("AskPanel — full-page chat mode", () => {
  it("expands into the full-page dialog when the compact search bar is focused (mutation: removing the onFocus handler fails)", async () => {
    const user = userEvent.setup();
    render(<AskPanel />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const compactInput = screen.getByPlaceholderText(COMPOSER_PLACEHOLDER);
    await user.click(compactInput); // click focuses a text input — this is the trigger

    expect(
      await screen.findByRole("dialog", { name: /full page chat/i }),
    ).toBeInTheDocument();
  });

  it("collapses back to the inline console on Escape, preserving the in-progress question exactly as it was", async () => {
    const user = userEvent.setup();
    render(<AskPanel />);

    const compactInput = screen.getByPlaceholderText(COMPOSER_PLACEHOLDER);
    await user.click(compactInput);

    const dialog = await screen.findByRole("dialog", { name: /full page chat/i });
    const overlayComposer = within(dialog).getByPlaceholderText(
      /Ask about hooks, formats, creators/,
    );
    await user.type(overlayComposer, "What hooks convert best");

    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    // The inline console re-renders from the same shared state — the text
    // typed into the overlay composer survived the round trip.
    const restoredInput = screen.getByPlaceholderText(COMPOSER_PLACEHOLDER);
    expect(restoredInput).toHaveValue("What hooks convert best");
  });

  it("collapses via the explicit close button too", async () => {
    const user = userEvent.setup();
    render(<AskPanel />);

    await user.click(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER));
    const dialog = await screen.findByRole("dialog", { name: /full page chat/i });

    await user.click(
      within(dialog).getByRole("button", { name: "Close the Ripple agent" }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(
      screen.getByPlaceholderText(COMPOSER_PLACEHOLDER),
    ).toBeInTheDocument();
  });

  it("sidebar thread switching loads the right turns into the main thread", async () => {
    // Deliberately NOT any of AskPanel's SUGGESTIONS strings — those render
    // as suggestion-chip buttons in the empty-thread state and would collide
    // with text queries against the sidebar's history item (see the same
    // caution in AskPanel.test.tsx's historyListItem helper).
    const itemA = {
      id: "thread-a",
      question: "Which skincare unboxing hooks convert best this month?",
      answer: "Pattern interrupts in the first second [1].",
      status: "done" as const,
      createdAt: new Date("2026-01-01T00:00:00Z").toISOString(),
    };
    const itemB = {
      id: "thread-b",
      question: "What's the best posting cadence for TikTok right now?",
      answer: "Unboxing with a delayed reveal is trending.",
      status: "done" as const,
      createdAt: new Date("2026-01-02T00:00:00Z").toISOString(),
    };

    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      const context = contextFetchResponse(url);
      if (context) return context;
      if (url.endsWith("/api/inspiration/ask")) {
        return jsonResponse({ items: [itemA, itemB], nextCursor: null });
      }
      if (url.includes(`/api/inspiration/ask/${itemA.id}`)) {
        return jsonResponse({ ...itemA, citations: [] });
      }
      if (url.includes(`/api/inspiration/ask/${itemB.id}`)) {
        return jsonResponse({ ...itemB, citations: [] });
      }
      throw new Error(`Unhandled fetch in test: ${url}`);
    });

    const user = userEvent.setup();
    render(<AskPanel />);

    await user.click(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER));
    const dialog = await screen.findByRole("dialog", { name: /full page chat/i });

    // Sidebar populated with both past threads.
    await waitFor(() => within(dialog).getByText(itemA.question));
    within(dialog).getByText(itemB.question);

    // Click thread B — its turns load into the main area.
    await user.click(within(dialog).getByText(itemB.question));
    await waitFor(() =>
      expect(
        within(dialog).getByText("Unboxing with a delayed reveal is trending."),
      ).toBeInTheDocument(),
    );
    expect(
      within(dialog).queryByText("Pattern interrupts in the first second [1]."),
    ).not.toBeInTheDocument();

    // Switch to thread A — the main area now shows A's turns instead.
    await user.click(within(dialog).getByText(itemA.question));
    await waitFor(() =>
      expect(
        within(dialog).getByText(/Pattern interrupts in the first second/),
      ).toBeInTheDocument(),
    );
    expect(
      within(dialog).queryByText("Unboxing with a delayed reveal is trending."),
    ).not.toBeInTheDocument();
  });

  it("sidebar 'New chat' clears the thread back to the empty state", async () => {
    const item = {
      id: "thread-a",
      question: "Which skincare unboxing hooks convert best this month?",
      answer: "Pattern interrupts in the first second.",
      status: "done" as const,
      createdAt: new Date("2026-01-01T00:00:00Z").toISOString(),
    };
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      const context = contextFetchResponse(url);
      if (context) return context;
      if (url.endsWith("/api/inspiration/ask")) {
        return jsonResponse({ items: [item], nextCursor: null });
      }
      if (url.includes(`/api/inspiration/ask/${item.id}`)) {
        return jsonResponse({ ...item, citations: [] });
      }
      throw new Error(`Unhandled fetch in test: ${url}`);
    });

    const user = userEvent.setup();
    render(<AskPanel />);
    await user.click(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER));
    const dialog = await screen.findByRole("dialog", { name: /full page chat/i });

    await waitFor(() => within(dialog).getByText(item.question));
    await user.click(within(dialog).getByText(item.question));
    await waitFor(() =>
      expect(
        within(dialog).getByText("Pattern interrupts in the first second."),
      ).toBeInTheDocument(),
    );

    await user.click(within(dialog).getByRole("button", { name: "New chat" }));

    expect(
      within(dialog).queryByText("Pattern interrupts in the first second."),
    ).not.toBeInTheDocument();
    // Back to the empty-thread hero copy.
    expect(
      within(dialog).getByRole("heading", { name: /Ask the\s*Ripple\s*agent/ }),
    ).toBeInTheDocument();
  });

  it("composer: Enter sends, Shift+Enter inserts a newline instead", async () => {
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const context = contextFetchResponse(url);
      if (context) return context;
      if (url.endsWith("/api/inspiration/ask") && (!init || init.method === undefined)) {
        return jsonResponse({ items: [], nextCursor: null });
      }
      if (url.endsWith("/api/inspiration/ask") && init?.method === "POST") {
        // Resolves synchronously (`status: "done"`) so submit() skips the
        // 1500ms pollForAnswer sleep — this test asserts composer wiring,
        // not the poll loop (already covered by the existing AskPanel suite).
        return jsonResponse({ id: "new-1", status: "done", citations: [] });
      }
      if (url.includes("/api/inspiration/ask/new-1")) {
        return jsonResponse({
          id: "new-1",
          status: "done",
          answer: "Here's what's trending.",
          citations: [],
        });
      }
      throw new Error(`Unhandled fetch in test: ${url}`);
    });

    const user = userEvent.setup();
    render(<AskPanel />);
    await user.click(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER));
    const dialog = await screen.findByRole("dialog", { name: /full page chat/i });
    const overlayComposer = within(dialog).getByPlaceholderText(
      /Ask about hooks, formats, creators/,
    ) as HTMLTextAreaElement;

    // "trending" is load-bearing, not decoration: every submission now goes
    // through `classifyRippleAgentRoute`, and a sentence naming no corpus
    // entity routes to the FAST help path by design. This test's subject is
    // composer wiring (Shift+Enter composes, Enter submits), so the text has
    // to be a RESEARCH question for the POST it asserts to be the one that
    // fires. See lib/agent/__tests__/ripple-agent-route.test.ts for the
    // routing rules themselves.
    await user.type(overlayComposer, "trending line one");
    await user.keyboard("{Shift>}{enter}{/Shift}");
    await user.type(overlayComposer, "line two");

    // Shift+Enter inserted a newline — no submit fired yet.
    expect(overlayComposer.value).toBe("trending line one\nline two");
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/inspiration/ask",
      expect.objectContaining({ method: "POST" }),
    );

    // Plain Enter submits the composed (multi-line) question.
    await user.keyboard("{enter}");

    // Asserted on the PARSED body rather than an exact JSON string: the POST
    // body gained `tzOffsetMinutes` (2026-08 — "this week" has to resolve
    // against the USER'S local week, and the browser is the only place that
    // knows the offset; see lib/inspiration/ask-time.ts). A byte-exact
    // `JSON.stringify` comparison pinned the field LIST, not this test's
    // subject, which is that Shift+Enter composes and Enter submits the
    // composed question. Strengthened while updating: the offset must actually
    // be there and be a real number, so a client that silently stopped sending
    // it — leaving every time-scoped ask to fall back to UTC — fails here.
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/inspiration/ask",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const askPost = fetchMock.mock.calls.find(
      (c: unknown[]) =>
        String(c[0]) === "/api/inspiration/ask" &&
        (c[1] as RequestInit | undefined)?.method === "POST",
    )!;
    const askBody = JSON.parse(
      String((askPost[1] as RequestInit).body),
    ) as { question: string; tzOffsetMinutes: number };
    expect(askBody.question).toBe("trending line one\nline two");
    expect(typeof askBody.tzOffsetMinutes).toBe("number");
    expect(Number.isFinite(askBody.tzOffsetMinutes)).toBe(true);

    await waitFor(() =>
      expect(
        within(dialog).getByText("Here's what's trending."),
      ).toBeInTheDocument(),
    );
  });

  it("suggestion chips in the empty full-page state submit their question, same as the inline console", async () => {
    // No campaigns/niches in this test (contextFetchResponse returns empty
    // lists for both) — buildAskSuggestions falls back to exactly the two
    // general chips, so this asserts the general-fallback text.
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const context = contextFetchResponse(url);
      if (context) return context;
      if (url.endsWith("/api/inspiration/ask") && init?.method === "POST") {
        return jsonResponse({ id: "sugg-1", status: "done", citations: [] });
      }
      if (url.endsWith("/api/inspiration/ask")) {
        return jsonResponse({ items: [], nextCursor: null });
      }
      if (url.includes("/api/inspiration/ask/sugg-1")) {
        return jsonResponse({
          id: "sugg-1",
          status: "done",
          answer: "Trending now: POV hooks.",
          citations: [],
        });
      }
      throw new Error(`Unhandled fetch in test: ${url}`);
    });

    const user = userEvent.setup();
    render(<AskPanel />);
    await user.click(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER));
    const dialog = await screen.findByRole("dialog", { name: /full page chat/i });

    await user.click(
      within(dialog).getByRole("button", {
        name: "What are the trending hooks right now?",
      }),
    );

    await waitFor(() =>
      expect(
        within(dialog).getByText("Trending now: POV hooks."),
      ).toBeInTheDocument(),
    );
  });
});
