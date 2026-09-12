// @vitest-environment jsdom
/**
 * AskPanel as THE RIPPLE AGENT — the merge contract.
 *
 * One composer, two engines underneath. What this pins is exactly the set of
 * things a refactor can break without any type error and without any other
 * suite going red:
 *
 *  1. A product question hits POST /api/help/chat and NEVER the queued,
 *     rate-limited research route. A regression here turns a one-second answer
 *     into a multi-minute background job and burns one of the hourly slots.
 *  2. A research question still POSTs /api/inspiration/ask with the same body
 *     and still polls the same row — i.e. the research surface did not change
 *     shape when the help path moved in beside it.
 *  3. A PASTED LINK still travels inside `question` to that same route, so the
 *     server-side parse and the Railway worker's fetch-and-transcribe run
 *     exactly where they always did. Nothing about link handling moved to the
 *     client or to Vercel.
 *  4. A creator with no research plan is routed to HELP, not refused. The help
 *     agent has always been on every plan; a 403 would be a dead end.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AskPanel } from "@/components/inspiration/AskPanel";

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

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** One SSE frame, then [DONE] — the exact wire shape /api/help/chat emits. */
function helpStream(text: string) {
  const chunks = [
    `data: ${JSON.stringify({ content: text })}\n`,
    "data: [DONE]\n",
  ];
  let i = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length
            ? { done: false, value: new TextEncoder().encode(chunks[i++]) }
            : { done: true, value: undefined },
      }),
    },
  };
}

const ROW_ID = "row-1";
let fetchMock: ReturnType<typeof vi.fn>;

/** Calls to one endpoint, as [url, init] pairs. */
function callsTo(path: string) {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes(path));
}

function bodyOf(call: unknown[]): Record<string, unknown> {
  return JSON.parse(String((call[1] as RequestInit).body));
}

beforeEach(() => {
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    // Mount context. Always handled so an unhandled URL below is a real signal.
    if (u.endsWith("/api/campaigns")) return jsonResponse([]);
    if (u.endsWith("/api/inspiration/niches")) return jsonResponse({ niches: [] });
    if (u.includes("/api/inspiration/ask?") || u.endsWith("/api/inspiration/ask"))
      if (!init || init.method !== "POST") return jsonResponse({ items: [] });
    if (u.endsWith("/api/inspiration/ask") && init?.method === "POST")
      return jsonResponse({ id: ROW_ID, citations: [] });
    if (u.includes(`/api/inspiration/ask/${ROW_ID}`))
      return jsonResponse({ status: "done", answer: "Researched answer.", citations: [] });
    if (u.endsWith("/api/help/chat")) return helpStream("Open Accounts, then Connect.");
    throw new Error(`unexpected fetch: ${u}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// LOCATOR ONLY — not an assertion. The composer copy was deliberately
// rewritten on 2026-08-17 (2d2c53c9d) when link-pasting landed, and
// `AskPanel-wait.test.tsx` + `AskPanelFullPage.test.tsx` both pin the current
// string. This file quoted the pre-rewrite copy, which is why every case in it
// failed to even find the textbox after the v2/catchup merge.
const COMPOSER =
  "Ask anything, or paste a TikTok or Instagram link for its script…";

/** Type a question into the inline console and send it. */
async function ask(question: string) {
  const user = userEvent.setup();
  const box = screen.getByPlaceholderText(COMPOSER);
  await user.type(box, question);
  await user.click(screen.getByRole("button", { name: "Send question" }));
}

describe("the Ripple agent routes one composer to two engines", () => {
  it("a product question goes to the FAST help path, and never to the research queue", async () => {
    render(<AskPanel />);
    await ask("How do I connect a TikTok account?");

    await waitFor(() =>
      expect(screen.getByText("Open Accounts, then Connect.")).toBeInTheDocument(),
    );
    expect(callsTo("/api/help/chat")).toHaveLength(1);
    expect(bodyOf(callsTo("/api/help/chat")[0])).toMatchObject({
      message: "How do I connect a TikTok account?",
    });
    // The expensive path was never touched. This is the whole point.
    const posts = callsTo("/api/inspiration/ask").filter(
      (c) => (c[1] as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(0);
  });

  it("a research follow-up that names no corpus noun still hits the research queue", async () => {
    render(<AskPanel />);
    await ask("What are the trending hooks right now?");
    await waitFor(() =>
      expect(screen.getByText("Researched answer.")).toBeInTheDocument(),
    );
    await ask("they dont have to be the same exact words but similar start");
    await waitFor(() => {
      const posts = callsTo("/api/inspiration/ask").filter(
        (c) => (c[1] as RequestInit | undefined)?.method === "POST",
      );
      expect(posts).toHaveLength(2);
    });
    expect(callsTo("/api/help/chat")).toHaveLength(0);
  });

  it("a research question still POSTs the same body and polls the same row", async () => {
    render(<AskPanel />);
    await ask("What are the trending hooks right now?");

    await waitFor(() =>
      expect(screen.getByText("Researched answer.")).toBeInTheDocument(),
    );
    const posts = callsTo("/api/inspiration/ask").filter(
      (c) => (c[1] as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(1);
    // The exact shape the route receives — still `toEqual`, so an extra field
    // is still a failure. `tzOffsetMinutes` joined `question` in 2026-08 so
    // "this week" resolves in the CREATOR's day, not UTC: the route's zod
    // schema takes it and `AskPanelFullPage.test.tsx` pins that it is sent.
    expect(bodyOf(posts[0])).toEqual({
      question: "What are the trending hooks right now?",
      tzOffsetMinutes: expect.any(Number),
    });
    expect(callsTo(`/api/inspiration/ask/${ROW_ID}`).length).toBeGreaterThan(0);
    // And the help brain never saw a corpus question.
    expect(callsTo("/api/help/chat")).toHaveLength(0);
  });

  it("a pasted link still resolves through the research route, not the client", async () => {
    // The fetch and the transcription belong to the Railway worker (it owns
    // yt-dlp). All the client does is put the link inside `question` and let
    // the route's own `extractVideoUrls` find it. If this ever starts calling
    // anything else, link resolution has been moved somewhere it cannot run.
    render(<AskPanel />);
    const link = "https://www.tiktok.com/@alice/video/123";
    await ask(`${link} what is the hook`);

    await waitFor(() =>
      expect(screen.getByText("Researched answer.")).toBeInTheDocument(),
    );
    const posts = callsTo("/api/inspiration/ask").filter(
      (c) => (c[1] as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(1);
    expect(String(bodyOf(posts[0]).question)).toContain(link);
    expect(callsTo("/api/help/chat")).toHaveLength(0);
  });

  it("a creator with no research plan is answered by help, never refused", async () => {
    render(<AskPanel access="help" />);
    // A question that WOULD have routed to research on a Max plan.
    await ask("What are the trending hooks right now?");

    await waitFor(() =>
      expect(screen.getByText("Open Accounts, then Connect.")).toBeInTheDocument(),
    );
    expect(callsTo("/api/help/chat")).toHaveLength(1);
    const posts = callsTo("/api/inspiration/ask").filter(
      (c) => (c[1] as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(0);
  });

  it("a help-only creator never fetches the research history it cannot read", async () => {
    // GET /api/inspiration/ask is Max-gated too, so asking for it would paint
    // a red error in the sidebar for someone who was refused nothing.
    render(<AskPanel access="help" />);
    await waitFor(() => expect(callsTo("/api/campaigns").length).toBe(1));
    expect(
      callsTo("/api/inspiration/ask").filter(
        (c) => (c[1] as RequestInit | undefined)?.method !== "POST",
      ),
    ).toHaveLength(0);
  });

  it("a help answer offers a one-click escalation to real research", async () => {
    // The router's tie-break is FAST, which is only honest if the expensive
    // path is one click away when the guess was wrong.
    render(<AskPanel />);
    await ask("How do I connect a TikTok account?");
    await waitFor(() =>
      expect(screen.getByText("Open Accounts, then Connect.")).toBeInTheDocument(),
    );

    const escalate = await screen.findByTestId("ask-escalate");
    await userEvent.setup().click(escalate);

    await waitFor(() => {
      const posts = callsTo("/api/inspiration/ask").filter(
        (c) => (c[1] as RequestInit | undefined)?.method === "POST",
      );
      expect(posts).toHaveLength(1);
      expect(bodyOf(posts[0])).toEqual({
        question: "How do I connect a TikTok account?",
        tzOffsetMinutes: expect.any(Number),
      });
    });
  });

  it("a help-only creator is never shown an escalation button that would 403", async () => {
    render(<AskPanel access="help" />);
    await ask("How do I connect a TikTok account?");
    await waitFor(() =>
      expect(screen.getByText("Open Accounts, then Connect.")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("ask-escalate")).not.toBeInTheDocument();
  });
});
