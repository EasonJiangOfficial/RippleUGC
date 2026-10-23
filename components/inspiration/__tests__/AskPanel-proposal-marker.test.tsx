// @vitest-environment jsdom
/**
 * The SEAM between the worker and the confirm card.
 *
 * `TrendAskQuery.answer` is the worker's only channel to this panel, so a
 * proposal id travels INSIDE the answer text as a trailing
 * `[[ripple-proposal:<uuid>]]` marker (see `extractAskProposalMarker` in
 * lib/inspiration/ask-intent.ts). Two things can go wrong at that seam, and
 * both are invisible in a diff:
 *
 *  1. The panel forgets to strip the marker, and a creator reads a raw
 *     `[[ripple-proposal:2c1f…]]` token at the end of their answer. That is
 *     also what happens if anyone ever hand-rolls the regex and gets it
 *     slightly wrong, which is why the helper is the only permitted parser.
 *  2. The panel strips it but never renders the card, so the agent's whole
 *     proposal silently evaporates and the owner's button never appears.
 *
 * This file pins both, through the REAL panel and the REAL helper, on the
 * history path — the path that also proves a proposal survives a reload.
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

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

Element.prototype.scrollTo = vi.fn();

const PROPOSAL_ID = "2c1f9a44-0f1e-4a3b-9c2d-6b5e1f0a7d33";
const PROSE = "Here are four videos worth planning this week.";
const ANSWERED = `${PROSE}\n\n[[ripple-proposal:${PROPOSAL_ID}]]`;

const HISTORY_ITEM = {
  id: "q1",
  question: "Find viral videos in my niche and add them to my planner as rows",
  answer: ANSWERED,
  status: "done" as const,
  createdAt: new Date("2026-08-16T00:00:00Z").toISOString(),
};

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.endsWith("/api/campaigns")) {
      return jsonResponse([{ id: "camp-1", name: "Phrasly" }]);
    }
    if (url.endsWith("/api/inspiration/niches")) return jsonResponse({ niches: [] });
    if (url.endsWith("/api/inspiration/ask")) {
      return jsonResponse({ items: [HISTORY_ITEM], nextCursor: null });
    }
    if (url.includes(`/api/inspiration/ask/proposal/${PROPOSAL_ID}`)) {
      return jsonResponse({
        status: "pending",
        proposalId: PROPOSAL_ID,
        campaignId: "camp-1",
        createdAt: HISTORY_ITEM.createdAt,
        items: [
          {
            ref: `${PROPOSAL_ID}:0`,
            source: "TREND_VIDEO",
            videoId: "v1",
            handle: "skincarequeen",
            thumbnailUrl: null,
            postedAt: "2026-08-03T00:00:00.000Z",
            hasScript: true,
          },
        ],
      });
    }
    if (url.includes(`/api/inspiration/ask/${HISTORY_ITEM.id}`)) {
      return jsonResponse({ ...HISTORY_ITEM, citations: [] });
    }
    throw new Error(`Unhandled fetch in test: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AskPanel — the proposal marker", () => {
  it("strips the marker from the prose and renders the confirm card from it", async () => {
    const user = userEvent.setup();
    render(<AskPanel />);
    await user.click(screen.getByRole("button", { name: "Toggle ask history" }));
    await waitFor(() => screen.getByText(HISTORY_ITEM.question));
    await user.click(screen.getByText(HISTORY_ITEM.question));

    // 1 — the answer reads as clean prose, with no token in sight.
    await waitFor(() => expect(screen.getByText(PROSE)).toBeInTheDocument());
    expect(document.body.textContent).not.toContain("ripple-proposal");
    expect(document.body.textContent).not.toContain("[[");

    // 2 — and the card the marker exists to summon is actually on screen,
    // with the campaign named from the list the panel already fetched.
    const card = await screen.findByTestId("ask-proposal-card");
    expect(card.textContent).toContain("Phrasly");
    expect(screen.getByTestId("ask-proposal-confirm")).not.toBeDisabled();
  });

  it("an answer with no marker renders no card, and is otherwise untouched", async () => {
    const plain = { ...HISTORY_ITEM, id: "q2", answer: PROSE };
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/api/campaigns")) return jsonResponse([]);
      if (url.endsWith("/api/inspiration/niches")) return jsonResponse({ niches: [] });
      if (url.endsWith("/api/inspiration/ask")) {
        return jsonResponse({ items: [plain], nextCursor: null });
      }
      if (url.includes(`/api/inspiration/ask/${plain.id}`)) {
        return jsonResponse({ ...plain, citations: [] });
      }
      throw new Error(`Unhandled fetch in test: ${url}`);
    });

    const user = userEvent.setup();
    render(<AskPanel />);
    await user.click(screen.getByRole("button", { name: "Toggle ask history" }));
    await waitFor(() => screen.getByText(plain.question));
    await user.click(screen.getByText(plain.question));

    await waitFor(() => expect(screen.getByText(PROSE)).toBeInTheDocument());
    expect(screen.queryByTestId("ask-proposal-card")).toBeNull();
    // No proposal means no read-door call either.
    expect(
      fetchMock.mock.calls.some((c) => String(c[0]).includes("/proposal/")),
    ).toBe(false);
  });
});
