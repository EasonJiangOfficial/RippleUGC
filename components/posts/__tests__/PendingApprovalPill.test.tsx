// @vitest-environment jsdom
/**
 * Component tests for the "Pending approval" held-status pill (Auto Feedback UI).
 *
 * The planner row (PostPlannerTable) and the standalone PostCard both surface a
 * held post (PostStatus.PENDING_APPROVAL) with a distinct, dark-mode-correct
 * "Pending approval" pill — NOT the raw status string. These tests cover the
 * shared helper + the PostCard rendering (the planner row uses the same helper +
 * classes via lib/approval/held-status).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  isPendingApproval,
  pendingApprovalPillClasses,
  PENDING_APPROVAL_LABEL,
} from "@/lib/approval/held-status";
import { PostCard } from "@/components/posts/PostCard";

// next/navigation router stub (PostCard calls useRouter()).
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

describe("held-status helper", () => {
  it("flags only PENDING_APPROVAL as held", () => {
    expect(isPendingApproval("PENDING_APPROVAL")).toBe(true);
    expect(isPendingApproval("SCHEDULED")).toBe(false);
    expect(isPendingApproval(null)).toBe(false);
    expect(isPendingApproval(undefined)).toBe(false);
  });

  it("emits dark-mode-correct amber pill classes (explicit dark: variants, no raw hex/opacity bug)", () => {
    const cls = pendingApprovalPillClasses("sm");
    expect(cls).toContain("text-amber-700");
    expect(cls).toContain("dark:text-amber-300");
    // Never an opacity-on-hex (bg-[#fff]/NN) bug.
    expect(cls).not.toMatch(/bg-\[#/);
  });
});

describe("PostCard pending-approval pill", () => {
  it("shows the 'Pending approval' pill for a held post (not the raw status)", () => {
    render(
      <PostCard
        id="p1"
        description="A held post"
        status="PENDING_APPROVAL"
        video={null}
        targets={[]}
      />,
    );
    expect(screen.getByText(PENDING_APPROVAL_LABEL)).toBeInTheDocument();
    // The raw enum string must NOT leak into the UI.
    expect(screen.queryByText("PENDING_APPROVAL")).toBeNull();
  });

  it("shows the normal status badge for a non-held post", () => {
    render(
      <PostCard
        id="p2"
        description="A scheduled post"
        status="SCHEDULED"
        video={null}
        // A real target, so this exercises isPendingApproval's "not held"
        // branch specifically — not task #129's separate targetless-incomplete
        // display (see PostCardTargetlessStatus.test.tsx for that).
        targets={[
          {
            id: "t1",
            connectedAccount: { platform: "tiktok", username: "creator" },
            viewCount: null,
          },
        ]}
      />,
    );
    expect(screen.getByText("SCHEDULED")).toBeInTheDocument();
    expect(screen.queryByText(PENDING_APPROVAL_LABEL)).toBeNull();
  });
});


describe("PostCard staff-handoff in-progress", () => {
  it("shows In progress when the sheet has the post, not raw SCHEDULED", () => {
    render(
      <PostCard
        id="p-handoff"
        description="Staff is posting this"
        status="SCHEDULED"
        video={null}
        targets={[
          {
            id: "t1",
            connectedAccount: { platform: "tiktok", username: "creator" },
            viewCount: null,
          },
        ]}
        publishHandoff="SHEET_WRITTEN"
      />,
    );
    expect(screen.getByText("In progress")).toBeInTheDocument();
    expect(screen.queryByText("SCHEDULED")).toBeNull();
  });
});
