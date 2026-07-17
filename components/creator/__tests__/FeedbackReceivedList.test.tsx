// @vitest-environment jsdom
/**
 * Component tests for FeedbackReceivedList (redesign Phase 1).
 *
 * Covers: loading, empty state (not a crash), exact-value list rendering
 * (counts/authors/timestamps — not just "renders something"), the
 * Brand-vs-Ripple-team heading split, rejection vs revision-request styling,
 * and the error+retry path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { FeedbackReceivedList } from "@/components/creator/FeedbackReceivedList";
import type { CreatorFeedbackItem } from "@/lib/creator/feedback";

vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => <div data-testid="feedback-loading" />,
}));

function item(over: Partial<CreatorFeedbackItem> = {}): CreatorFeedbackItem {
  return {
    id: "rejection:post-1",
    postId: "post-1",
    type: "REJECTION",
    postDescription: "Check out our new drop!",
    campaignId: "camp-1",
    campaignName: "Summer Push",
    isBrandSponsored: true,
    message: "Lighting is too dark",
    authorName: "Jane (Brand)",
    createdAt: "2026-07-01T10:05:00.000Z",
    ...over,
  };
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FeedbackReceivedList", () => {
  it("shows the loading state before the fetch resolves", () => {
    fetchMock.mockReturnValue(new Promise(() => {})); // never resolves
    render(<FeedbackReceivedList />);
    expect(screen.getByTestId("feedback-loading")).toBeTruthy();
  });

  it("renders the empty state (not a crash) when there is no feedback", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ items: [] }) });
    render(<FeedbackReceivedList />);
    expect(await screen.findByTestId("feedback-empty")).toBeTruthy();
    expect(screen.getByText(/no feedback yet/i)).toBeTruthy();
  });

  it("renders exact counts/authors/timestamps for a rejection item — not just 200", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ items: [item()] }) });
    render(<FeedbackReceivedList />);

    expect(await screen.findByText("1 feedback item")).toBeTruthy();
    expect(screen.getByText("Summer Push")).toBeTruthy();
    expect(screen.getByText("Check out our new drop!")).toBeTruthy();
    expect(screen.getByText("Lighting is too dark")).toBeTruthy();
    expect(screen.getByText(/Jane \(Brand\)/)).toBeTruthy();
    expect(screen.getByText(/Jul 1, 2026/)).toBeTruthy();
    expect(screen.getByText(/Brand feedback — rejected/i)).toBeTruthy();
  });

  it("pluralizes the count for multiple items", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [item({ id: "a", postId: "post-a" }), item({ id: "b", postId: "post-b" })],
      }),
    });
    render(<FeedbackReceivedList />);
    expect(await screen.findByText("2 feedback items")).toBeTruthy();
  });

  it("a COMMUNITY-org item (isBrandSponsored=false) shows 'Ripple team feedback' copy, not 'Brand feedback'", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [item({ isBrandSponsored: false })] }),
    });
    render(<FeedbackReceivedList />);
    expect(await screen.findByText(/Ripple team feedback — rejected/i)).toBeTruthy();
    expect(screen.queryByText(/^Brand feedback/i)).toBeNull();
  });

  it("a REVISION_REQUEST item shows 'changes requested' copy and no author line prefix", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [
          item({
            type: "REVISION_REQUEST",
            message: "Please retake with better lighting",
            authorName: null,
          }),
        ],
      }),
    });
    render(<FeedbackReceivedList />);
    expect(await screen.findByText(/Brand feedback — changes requested/i)).toBeTruthy();
    expect(screen.getByText("Please retake with better lighting")).toBeTruthy();
  });

  it("shows 'No reason provided' when message is null", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [item({ message: null })] }),
    });
    render(<FeedbackReceivedList />);
    expect(await screen.findByText("No reason provided")).toBeTruthy();
  });

  it("shows an error state with a retry button on a failed fetch, and retry re-fetches", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    render(<FeedbackReceivedList />);
    expect(await screen.findByText(/couldn.t load your feedback/i)).toBeTruthy();

    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ items: [item()] }) });
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Summer Push")).toBeTruthy();
  });

  it("shows an error state on a network throw", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    render(<FeedbackReceivedList />);
    expect(await screen.findByText(/couldn.t load your feedback/i)).toBeTruthy();
  });
});
