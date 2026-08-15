// @vitest-environment jsdom
/**
 * THE UNDO HAS TO BE REACHABLE BY A HUMAN.
 *
 * `POST /api/posts/[id]/review-link/cancel` shipped, works, is IDOR-guarded and
 * is unit-tested — and nothing in `components/`, `app/**\/*.tsx`, `hooks/` or
 * `e2e/` ever called it. So the 30-minute `LINK_APPROVAL_PUBLISH_BUFFER_MS`
 * window existed only in the backend, every link approval was in practice
 * irreversible, and the notification copy that said "Open the post to cancel"
 * pointed at nothing.
 *
 * These tests pin the affordance itself: it appears exactly when a cancel could
 * plausibly win, it never appears as a dead button, and each of the three real
 * outcomes gets its own honest sentence — including TOO_LATE, which is not a
 * failure and must not be reported as one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  ReviewOutcomePanel,
  type ReviewOutcomePanelPost,
} from "@/components/posts/ReviewOutcomePanel";

/** A post an anonymous link-holder approved, still inside the hold. */
function linkApproved(
  over: Partial<ReviewOutcomePanelPost> = {},
): ReviewOutcomePanelPost {
  return {
    id: "post-1",
    status: "SCHEDULED",
    reviewDecidedVia: "PUBLIC_LINK",
    reviewDecidedAt: "2026-08-14T10:00:00.000Z",
    ...over,
  };
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({ ok: true, outcome: "CANCELLED" }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const undoButton = () => screen.queryByTestId("review-outcome-undo");

describe("a creator whose post was approved via the public link can cancel it within the window, from the UI", () => {
  it("offers the undo and POSTs it to the creator-scoped cancel endpoint", async () => {
    render(<ReviewOutcomePanel post={linkApproved()} />);

    const btn = undoButton();
    expect(btn).toBeTruthy();
    expect(btn!.textContent).toMatch(/Undo approval/i);

    fireEvent.click(btn!);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/posts/post-1/review-link/cancel");
    expect((init as RequestInit).method).toBe("POST");
  });
});

describe("the UI renders each of the three outcomes distinctly", () => {
  async function clickUndoWith(outcome: string, ok: boolean) {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok, outcome }) });
    render(<ReviewOutcomePanel post={linkApproved()} />);
    fireEvent.click(undoButton()!);
    return await screen.findByTestId("review-outcome-undo-result");
  }

  it("CANCELLED says the video is back in review and will not publish", async () => {
    const el = await clickUndoWith("CANCELLED", true);
    expect(el.textContent).toMatch(/won't publish|will not publish/i);
    expect(el.textContent).toMatch(/pending approval/i);
    // The button is gone: there is nothing left to undo.
    expect(undoButton()).toBeNull();
    // ...and the panel must not go on contradicting itself. The `post` prop is
    // now stale (still SCHEDULED), so the standing "It publishes at its
    // scheduled time" line would sit directly above "it won't publish".
    expect(
      screen.getByTestId("review-outcome-accepted").textContent,
    ).not.toMatch(/publishes at its scheduled time/i);
  });

  it("ALREADY_CANCELLED says it was already undone, not that anything failed", async () => {
    const el = await clickUndoWith("ALREADY_CANCELLED", false);
    expect(el.textContent).toMatch(/already/i);
    expect(el.textContent).not.toMatch(/could not|failed|error/i);
    expect(
      screen.getByTestId("review-outcome-accepted").textContent,
    ).not.toMatch(/publishes at its scheduled time/i);
  });

  it("TOO_LATE says the publisher already has it, honestly", async () => {
    const el = await clickUndoWith("TOO_LATE", false);
    expect(el.textContent).toMatch(/too late/i);
    // NOT a generic failure — the approval did what it said it would.
    expect(el.textContent).not.toMatch(/could not|failed|try again/i);
  });

  it("gives the three outcomes three different sentences", async () => {
    const seen: string[] = [];
    for (const [outcome, ok] of [
      ["CANCELLED", true],
      ["ALREADY_CANCELLED", false],
      ["TOO_LATE", false],
    ] as const) {
      const { unmount } = render(<ReviewOutcomePanel post={linkApproved()} />);
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok, outcome }) });
      fireEvent.click(undoButton()!);
      seen.push((await screen.findByTestId("review-outcome-undo-result")).textContent ?? "");
      unmount();
    }
    expect(new Set(seen).size).toBe(3);
  });
});

describe("the affordance is NOT shown when a cancel cannot succeed", () => {
  it("hides it once the post has left SCHEDULED", () => {
    render(<ReviewOutcomePanel post={linkApproved({ status: "PUBLISHED" })} />);
    expect(undoButton()).toBeNull();
  });

  it("hides it for an approval that did not come from the public link", () => {
    render(
      <ReviewOutcomePanel
        post={{
          id: "post-1",
          status: "SCHEDULED",
          reviewDecidedVia: null,
          approvalDecision: {
            status: "APPROVED",
            decidedByName: "A Brand",
            decidedAt: "2026-08-14T10:00:00.000Z",
          },
        }}
      />,
    );
    // The ACCEPTED tag still renders — only the undo is withheld, because
    // `cancelLinkApproval` would answer NOT_LINK_APPROVED.
    expect(screen.getByTestId("review-outcome-accepted")).toBeTruthy();
    expect(undoButton()).toBeNull();
  });

  it("hides it on a denied post", () => {
    render(
      <ReviewOutcomePanel
        post={{ status: "REJECTED", reviewDecidedVia: "PUBLIC_LINK", reviewDecidedAt: "2026-08-14T10:00:00.000Z" }}
      />,
    );
    expect(undoButton()).toBeNull();
  });

  it("hides it when there is no post id to address the request to", () => {
    render(<ReviewOutcomePanel post={linkApproved({ id: null })} />);
    expect(undoButton()).toBeNull();
  });
});

describe("the undo copy does not promise the creator's credits back", () => {
  it("says plainly that credits are not refunded", () => {
    render(<ReviewOutcomePanel post={linkApproved()} />);
    const panel = screen.getByTestId("review-outcome-accepted");
    expect(panel.textContent).toMatch(/not refund|no refund|are not returned/i);
  });
});
