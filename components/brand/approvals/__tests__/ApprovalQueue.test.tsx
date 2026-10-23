// @vitest-environment jsdom
/**
 * Component tests for the on-site approval queue (Auto Feedback UI).
 *
 * Covers:
 *   - renders held posts (creator, campaign, caption, signed video preview)
 *   - Approve POSTs /api/posts/[id]/approve and OPTIMISTICALLY drops the card
 *   - Reject reveals a reason input, POSTs /api/posts/[id]/reject with { reason }
 *     and the post id, and drops the card
 *   - empty state when no posts are held
 *   - dark-mode classes are themed (no raw white panels)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { ApprovalQueue } from "@/components/brand/approvals/ApprovalQueue";
import { ToastProvider } from "@/lib/toast-context";
import type { ApprovalQueuePost } from "@/lib/approval/queue-types";

// framer-motion passthrough so real component logic runs.
vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
        props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

function makePost(over: Partial<ApprovalQueuePost> = {}): ApprovalQueuePost {
  return {
    id: "post-1",
    description: "Check out our new drop!",
    scheduledAt: "2026-07-01T12:00:00.000Z",
    rejectionReason: null,
    createdAt: "2026-06-01T12:00:00.000Z",
    user: { id: "creator-1", name: "Alice Creator", email: "alice@example.com" },
    campaign: { id: "camp-1", name: "Summer Push" },
    video: { id: "vid-1", filename: "drop.mp4", videoUrl: "https://signed.example/drop.mp4" },
    targets: [
      {
        id: "t-1",
        connectedAccount: { id: "acc-1", platform: "tiktok", username: "@alice" },
      },
    ],
    ...over,
  };
}

function renderQueue() {
  return render(
    <ToastProvider>
      <ApprovalQueue />
    </ToastProvider>,
  );
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ApprovalQueue", () => {
  it("renders held posts with creator, campaign, caption, and signed video preview", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [makePost()],
    });

    renderQueue();

    await waitFor(() =>
      expect(screen.getByTestId("approval-card")).toBeInTheDocument(),
    );
    expect(screen.getByText("Alice Creator")).toBeInTheDocument();
    expect(screen.getByText("Summer Push")).toBeInTheDocument();
    expect(screen.getByText("Check out our new drop!")).toBeInTheDocument();
    const video = screen.getByTestId("approval-video") as HTMLVideoElement;
    expect(video).toHaveAttribute("src", "https://signed.example/drop.mp4");
  });

  it("Approve POSTs the approve endpoint with the post id and optimistically drops the card", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => [makePost()] }) // initial load
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) }) // approve
      .mockResolvedValueOnce({ ok: true, json: async () => [] }); // refetch

    renderQueue();

    await waitFor(() =>
      expect(screen.getByTestId("approval-card")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: /approve/i }));

    await waitFor(() => {
      const approveCall = fetchMock.mock.calls.find(
        ([url]) => url === "/api/posts/post-1/approve",
      );
      expect(approveCall).toBeTruthy();
      expect(approveCall?.[1]?.method).toBe("POST");
    });

    // Optimistic + reconciled drop → empty state.
    await waitFor(() =>
      expect(screen.getByTestId("approval-empty")).toBeInTheDocument(),
    );
  });

  it("Reject sends the reason and the post id to the reject endpoint", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => [makePost()] })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => [] });

    renderQueue();

    await waitFor(() =>
      expect(screen.getByTestId("approval-card")).toBeInTheDocument(),
    );

    const card = screen.getByTestId("approval-card");
    fireEvent.click(within(card).getByRole("button", { name: /^reject$/i }));

    const reason = screen.getByTestId("reject-reason");
    fireEvent.change(reason, { target: { value: "Re-shoot in landscape" } });

    fireEvent.click(
      screen.getByRole("button", { name: /confirm rejection/i }),
    );

    await waitFor(() => {
      const rejectCall = fetchMock.mock.calls.find(
        ([url]) => url === "/api/posts/post-1/reject",
      );
      expect(rejectCall).toBeTruthy();
      expect(rejectCall?.[1]?.method).toBe("POST");
      expect(JSON.parse(rejectCall?.[1]?.body as string)).toEqual({
        reason: "Re-shoot in landscape",
      });
    });
  });

  it("shows the empty state when no posts are held", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => [] });
    renderQueue();
    await waitFor(() =>
      expect(screen.getByTestId("approval-empty")).toBeInTheDocument(),
    );
    expect(screen.getByText(/all caught up/i)).toBeInTheDocument();
  });

  it("uses themed classes (no raw white panels) on the cards and empty state", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => [makePost()] });
    renderQueue();
    const card = await screen.findByTestId("approval-card");
    // surface-card + border-themed are the dark-mode-correct tokens. A raw
    // `bg-white` panel (without a dark: variant) would be the bug we guard against.
    expect(card.className).toContain("surface-card");
    expect(card.className).toContain("border-themed");
    expect(card.className).not.toMatch(/(^|\s)bg-white($|\s)/);
  });

  // Spec change 2026-10-21: credits are for editing only, so approving an old
  // boosted post no longer says it spends the creator's credits.
  it("an old boosted post says nothing about credits on Approve", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [makePost({ premiumRail: true })],
    });
    renderQueue();
    await screen.findAllByRole("button", { name: /approve/i });
    expect(screen.queryByTestId("approve-spends-credits")).toBeNull();
    expect(document.body.textContent).not.toMatch(/spends/i);
  });
});
