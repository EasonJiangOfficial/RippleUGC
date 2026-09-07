// @vitest-environment jsdom
/**
 * InspirationCard — POST /api/transcribe error handling.
 *
 * Regression coverage for the bug: a shared daily ASR budget denial (429
 * `code: "asr_budget_exhausted"`) used to be swallowed into the SAME
 * generic "Failed to get transcript: <message>" framing as a genuine
 * transcription failure, and the "Get Transcript" button stayed fully
 * clickable — inviting an immediate re-click that is a guaranteed no-op
 * until the shared daily counter resets (lib/transcribe-budget.ts /
 * app/api/transcribe/route.ts). This file locks in the fix:
 *   - a budget denial shows the route's own honest, distinct message (never
 *     prefixed "Failed to get transcript:", which frames a quota as broken
 *     content);
 *   - the button is disabled (no guaranteed-no-op retry) and its label says
 *     why;
 *   - a genuine failure (502, or any non-budget 4xx/5xx) keeps the existing
 *     "Failed to get transcript: ..." framing AND keeps the button live —
 *     unlike the budget case, retrying a real failure can succeed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { InspirationCard } from "@/components/campaigns/InspirationCard";
import { ToastProvider } from "@/lib/toast-context";
import { __transcriptCacheForTests } from "@/components/posts/useReferenceTranscript";
import { ToastContainer } from "@/components/ui/Toast";
import type { ReactNode } from "react";

// framer-motion passthrough (same as ToastReadability/ToastContextStableActions
// component tests) — AnimatePresence renders synchronously and motion.* props
// land as plain DOM attributes, so both the toast renderer AND InspirationCard's
// own detail-slideout AnimatePresence/motion.div usage behave deterministically
// in jsdom.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        function Motion({ children, ...props }: Record<string, unknown>) {
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileHover: _wh,
            whileTap: _wt,
            layout: _l,
            ...rest
          } = props as Record<string, unknown>;
          return React.createElement(tag, rest, children as never);
        },
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      { get: (_target, key: string) => passthrough(String(key)) },
    ),
  };
});

function withToast(node: ReactNode) {
  return (
    <ToastProvider>
      <ToastContainer />
      {node}
    </ToastProvider>
  );
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const baseProps = {
  id: "pcv-1",
  campaignId: "campaign-1",
  thumbnailUrl: null,
  platform: "INSTAGRAM" as const,
  viewCount: 100,
  likeCount: 10,
  commentCount: 2,
  postedAt: "2026-07-01T00:00:00.000Z",
  caption: "A test caption",
  postUrl: "https://www.instagram.com/reel/ABC123/",
  // onUseTranscript present → clicking the card opens the detail slideout
  // (rather than the add-to-planner slideout), which is where the
  // "Get Transcript" button lives.
  onUseTranscript: vi.fn(),
};

async function openDetail() {
  render(withToast(<InspirationCard {...baseProps} />));
  await act(async () => {
    fireEvent.click(screen.getByText("A test caption"));
  });
}

describe("<InspirationCard /> — transcript budget-denial vs genuine failure", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // The card now shares `useReferenceTranscript`'s module-level transcript
    // cache with every other transcript surface. That cache is deliberately
    // process-wide (re-opening a card must not re-transcribe), so a test that
    // successfully transcribes this id would otherwise hand the NEXT test a
    // transcript it never asked for.
    __transcriptCacheForTests.clear();
    fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("a 429 asr_budget_exhausted denial shows the route's honest message, NOT the generic 'Failed to get transcript' framing", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(429, {
        error: "Transcription is temporarily at capacity. Please try again later.",
        code: "asr_budget_exhausted",
        retryAt: "2026-07-26T00:00:00.000Z",
      }),
    );

    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /get transcript/i }));
    });

    // Honest message rendered as-is — never wrapped in "Failed to get
    // transcript:", which would frame a quota denial as broken content.
    expect(
      screen.getByText("Transcription is temporarily at capacity. Please try again later."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/failed to get transcript/i),
    ).not.toBeInTheDocument();
  });

  it("disables the button (no guaranteed-no-op retry) after a budget-exhausted denial, with a visible reason", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(429, {
        error: "Transcription is temporarily at capacity. Please try again later.",
        code: "asr_budget_exhausted",
      }),
    );

    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /get transcript/i }));
    });

    const btn = screen.getByRole("button", { name: /at capacity/i });
    expect(btn).toBeDisabled();
    // Only the ONE preflight POST happened — clicking again is impossible
    // once disabled, which is the point (no guaranteed-no-op retry).
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("a genuine failure (502) keeps the existing 'Failed to get transcript' framing AND leaves the button enabled for a real retry", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(502, { error: "Transcription failed: no speech detected" }),
    );

    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /get transcript/i }));
    });

    expect(
      screen.getByText(/failed to get transcript.*no speech detected/i),
    ).toBeInTheDocument();

    const btn = screen.getByRole("button", { name: /get transcript/i });
    expect(btn).not.toBeDisabled();

    // A genuine failure CAN be retried — click again fires a second POST.
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, { transcript: "hello" }));
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByText("hello")).toBeInTheDocument();
  });

  it("a 429 rate_limited (per-user) denial is NOT treated as budget-exhausted — button stays enabled", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(429, {
        error: "Transcription rate limit reached. Try again later.",
        code: "rate_limited",
      }),
    );

    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /get transcript/i }));
    });

    expect(
      screen.getByText(/failed to get transcript.*rate limit reached/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /get transcript/i }),
    ).not.toBeDisabled();
  });
});
