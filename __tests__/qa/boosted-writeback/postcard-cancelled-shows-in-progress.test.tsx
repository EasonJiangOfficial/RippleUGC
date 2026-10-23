/**
 * @vitest-environment jsdom
 *
 * boosted-writeback-04 — A CANCELLED BOOSTED POST RENDERS AS "In progress".
 *
 * Nothing ever clears `publishHandoff` (lib/sheets/handoff-recovery.ts:119-136
 * says so in as many words), so a boosted post the creator cancels keeps
 * SHEET_WRITTEN forever. `PostCard` decides the badge from `publishHandoff`
 * ALONE (components/posts/PostCard.tsx:159, :301-311) — status is never
 * consulted once the marker is in flight — so the cancelled post wears the
 * "In progress" badge, the same one a live handoff wears.
 *
 * Reproduced on the lane: PATCH /api/posts/<id> {status:"CANCELLED"} on a
 * SHEET_WRITTEN post -> GET returns {status:"CANCELLED",
 * publishHandoff:"SHEET_WRITTEN"} (scratchpad/qa-hunt/boosted-writeback/
 * out-04.txt, post cmtob93u80019s5wlz6da5xbc).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { PostCard, STAFF_HANDOFF_IN_PROGRESS_LABEL } from "@/components/posts/PostCard";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

const cancelledBoostedPost = {
  id: "p7",
  description: "cancelled boosted post",
  status: "CANCELLED" as const,
  video: { id: "v1", filename: "clip.mp4" },
  targets: [
    { id: "t1", connectedAccount: { platform: "tiktok", username: "bw_tiktok" }, viewCount: null },
  ],
};

describe("boosted-writeback-04: a cancelled boosted post keeps SHEET_WRITTEN", () => {
  it("does NOT show the creator 'In progress' for a post they cancelled", () => {
    render(<PostCard {...cancelledBoostedPost} publishHandoff="SHEET_WRITTEN" />);
    // INVARIANT (rubric SERIOUS: wrong status shown): the cancelled post reads
    // as cancelled. It does not — the in-flight badge wins on the marker alone.
    expect(screen.queryByText(STAFF_HANDOFF_IN_PROGRESS_LABEL)).toBeNull();
    expect(screen.getByText("CANCELLED")).toBeInTheDocument();
  });
});
