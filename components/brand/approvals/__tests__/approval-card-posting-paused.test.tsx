// @vitest-environment jsdom
/**
 * Brand Approve is a PUBLISH action, not a review action.
 *
 * handleApprovalDecision (lib/messaging/index.ts) flips PENDING_APPROVAL to
 * SCHEDULED and mints the publish job, and it refuses while POSTING_PAUSED is
 * on. So the button has to close with the rest of posting. Reject must NOT:
 * a brand still needs to clear its queue during the outage.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import React from "react";
import { ApprovalCard } from "@/components/brand/approvals/ApprovalCard";
import { PostingPausedProvider } from "@/components/PostingPausedGate";
import { POSTING_PAUSED_MESSAGE } from "@/lib/posting/maintenance";
import type { ApprovalQueuePost } from "@/lib/approval/queue-types";

vi.mock("framer-motion", () => {
  const R = require("react");
  const passthrough = (tag: string) =>
    R.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
        props;
      return R.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const POST: ApprovalQueuePost = {
  id: "post-1",
  description: "Check out our new drop!",
  scheduledAt: "2026-07-01T12:00:00.000Z",
  rejectionReason: null,
  createdAt: "2026-06-01T12:00:00.000Z",
  user: { id: "creator-1", name: "Alice Creator", email: "alice@example.com" },
  campaign: { id: "camp-1", name: "Summer Push" },
  video: { id: "vid-1", filename: "drop.mp4", videoUrl: "https://s/drop.mp4" },
  targets: [
    {
      id: "t-1",
      connectedAccount: { id: "acc-1", platform: "tiktok", username: "@alice" },
    },
  ],
};

function renderCard(paused: boolean, onApprove = vi.fn()) {
  render(
    <PostingPausedProvider paused={paused}>
      <ApprovalCard post={POST} onApprove={onApprove} onReject={vi.fn()} />
    </PostingPausedProvider>,
  );
  return onApprove;
}

describe("brand approval card while posting is paused", () => {
  it("disables Approve and says why", () => {
    const onApprove = renderCard(true);
    const approve = screen.getByRole("button", { name: /approve/i });
    expect(approve).toBeDisabled();
    expect(approve).toHaveAttribute("aria-disabled", "true");
    expect(approve).toHaveAttribute("title", POSTING_PAUSED_MESSAGE);
    approve.click();
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("shows the visible reason, not only a tooltip", () => {
    renderCard(true);
    expect(screen.getByTestId("posting-paused-note")).toHaveTextContent(
      POSTING_PAUSED_MESSAGE,
    );
  });

  it("leaves Reject usable so the queue can still be cleared", () => {
    renderCard(true);
    expect(screen.getByRole("button", { name: /reject/i })).not.toBeDisabled();
  });

  it("leaves Approve fully usable when posting is live", () => {
    renderCard(false);
    expect(screen.getByRole("button", { name: /approve/i })).not.toBeDisabled();
    expect(screen.queryByTestId("posting-paused-note")).toBeNull();
  });
});

describe("brand approval card price (Snapchat billed, owner 2026-10-19)", () => {
  it("a Boosted Instagram + Snapchat post prices both platforms", () => {
    render(
      <PostingPausedProvider paused={false}>
        <ApprovalCard post={{ ...POST, premiumRail: true, targets: [
          { id: "t-1", connectedAccount: { id: "acc-1", platform: "INSTAGRAM", username: "@a" } },
          { id: "t-2", connectedAccount: { id: "acc-2", platform: "SNAPCHAT", username: "@b" } },
        ] } as ApprovalQueuePost} onApprove={vi.fn()} onReject={vi.fn()} />
      </PostingPausedProvider>,
    );
    expect(screen.getByText(/Approving spends 1 credit\b/)).toBeInTheDocument();
  });
  it("M2: an Instagram -> Facebook crosspost adds its unit, as the debit charges it", () => {
    render(
      <PostingPausedProvider paused={false}>
        <ApprovalCard post={{ ...POST, premiumRail: true, facebookCrosspostUnits: 1, targets: [
          { id: "t-1", connectedAccount: { id: "acc-1", platform: "INSTAGRAM", username: "@a" } },
          { id: "t-2", connectedAccount: { id: "acc-2", platform: "SNAPCHAT", username: "@b" } },
        ] } as ApprovalQueuePost} onApprove={vi.fn()} onReject={vi.fn()} />
      </PostingPausedProvider>,
    );
    expect(screen.getByText(/Approving spends 1\.5 credits\b/)).toBeInTheDocument();
  });
});
