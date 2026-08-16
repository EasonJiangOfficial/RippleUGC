// @vitest-environment jsdom
/**
 * Staff-handoff posts stay `status: SCHEDULED` until writeback. The card
 * must read `publishHandoff`, not status alone, or the creator sees a
 * queued post as still scheduled. Spec Q10: never name the human.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  PostCard,
  STAFF_HANDOFF_IN_PROGRESS_LABEL,
  isStaffHandoffInProgress,
} from "@/components/posts/PostCard";
import { TARGETLESS_INCOMPLETE_LABEL } from "@/lib/posts/targetless-status";
import { PENDING_APPROVAL_LABEL } from "@/lib/approval/held-status";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

const scheduledWithTarget = {
  id: "p1",
  description: "A handed-off post",
  status: "SCHEDULED" as const,
  video: { id: "v1", filename: "clip.mp4" },
  targets: [
    {
      id: "t1",
      connectedAccount: { platform: "instagram", username: "creator" },
      viewCount: null,
    },
  ],
};

describe("isStaffHandoffInProgress", () => {
  it("flags only the in-flight sheet states", () => {
    expect(isStaffHandoffInProgress("SHEET_PENDING")).toBe(true);
    expect(isStaffHandoffInProgress("SHEET_WRITTEN")).toBe(true);
    expect(isStaffHandoffInProgress("SHEET_PUBLISHED")).toBe(false);
    expect(isStaffHandoffInProgress(null)).toBe(false);
    expect(isStaffHandoffInProgress(undefined)).toBe(false);
    expect(isStaffHandoffInProgress("SCHEDULED")).toBe(false);
  });
});

describe("PostCard staff-handoff in-progress", () => {
  it("shows In progress for SHEET_PENDING, not the raw SCHEDULED status", () => {
    render(<PostCard {...scheduledWithTarget} publishHandoff="SHEET_PENDING" />);
    expect(screen.getByText(STAFF_HANDOFF_IN_PROGRESS_LABEL)).toBeInTheDocument();
    expect(screen.queryByText("SCHEDULED")).toBeNull();
    expect(screen.queryByText("SHEET_PENDING")).toBeNull();
  });

  it("shows In progress for SHEET_WRITTEN", () => {
    render(<PostCard {...scheduledWithTarget} publishHandoff="SHEET_WRITTEN" />);
    expect(screen.getByText(STAFF_HANDOFF_IN_PROGRESS_LABEL)).toBeInTheDocument();
    expect(screen.queryByText("SCHEDULED")).toBeNull();
    expect(screen.queryByText("SHEET_WRITTEN")).toBeNull();
  });

  it("does not mention staff or a human in the visible label", () => {
    render(<PostCard {...scheduledWithTarget} publishHandoff="SHEET_WRITTEN" />);
    expect(screen.getByText(STAFF_HANDOFF_IN_PROGRESS_LABEL).textContent).toBe(
      "In progress",
    );
    expect(screen.queryByText(/staff|human|sheet/i)).toBeNull();
  });

  it("keeps the normal SCHEDULED badge when publishHandoff is absent", () => {
    render(<PostCard {...scheduledWithTarget} />);
    expect(screen.getByText("SCHEDULED")).toBeInTheDocument();
    expect(screen.queryByText(STAFF_HANDOFF_IN_PROGRESS_LABEL)).toBeNull();
  });

  it("does not override a settled SHEET_PUBLISHED row", () => {
    render(
      <PostCard
        {...scheduledWithTarget}
        status="PUBLISHED"
        publishHandoff="SHEET_PUBLISHED"
      />,
    );
    expect(screen.getByText("PUBLISHED")).toBeInTheDocument();
    expect(screen.queryByText(STAFF_HANDOFF_IN_PROGRESS_LABEL)).toBeNull();
  });

  it("does not steal the pending-approval pill", () => {
    render(
      <PostCard
        {...scheduledWithTarget}
        status="PENDING_APPROVAL"
        publishHandoff="SHEET_PENDING"
      />,
    );
    expect(screen.getByText(PENDING_APPROVAL_LABEL)).toBeInTheDocument();
    expect(screen.queryByText(STAFF_HANDOFF_IN_PROGRESS_LABEL)).toBeNull();
  });

  it("wins over the targetless-incomplete pill — staff already own the row", () => {
    render(
      <PostCard
        id="p2"
        description="Handed off without a target"
        status="SCHEDULED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[]}
        publishHandoff="SHEET_WRITTEN"
      />,
    );
    expect(screen.getByText(STAFF_HANDOFF_IN_PROGRESS_LABEL)).toBeInTheDocument();
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
  });
});
