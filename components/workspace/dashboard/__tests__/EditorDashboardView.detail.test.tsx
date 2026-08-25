// @vitest-environment jsdom
/**
 * EditorDashboardView — ADVERSARIAL integration (Ultra Inc 8, req H → B).
 *
 * Clicking an enriched activity row must open the SHARED read-only detail for
 * the RIGHT post — end-to-end through the real dashboard (activity feed →
 * onSelect → ReadOnlyPostDetail). Money-safety holds: a poisoned post payload
 * carrying hashtags / a connected-account @handle / a payout number must NOT
 * surface anywhere in the opened detail.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";
import type {
  EditorDashboardResponse,
  WorkspaceActivityItem,
} from "@/components/workspace/dashboard/types";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "Eason Jiang" } }, status: "authenticated" }),
}));

// Avoid pulling the recharts trend chart (dynamic import) into the test.
vi.mock("next/dynamic", () => ({
  default: () => function Stub() {
    return null;
  },
}));

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

function cleanPost(id: string, script: string): ViewerPlannerPost {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "FEEDBACK",
    description: `Caption ${id}`,
    script,
    scheduledAt: "2026-07-03T09:00:00.000Z",
    campaignId: "camp-1",
    sortOrder: 1,
    editorState: "DONE",
    video: { id: `vid-${id}`, filename: null, durationSec: null, thumbnailUrl: null, url: null },
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
  };
}

/** A money-free post the backend enriched — but poisoned to prove nothing leaks. */
function poisonedPost(id: string, script: string): ViewerPlannerPost {
  return {
    ...cleanPost(id, script),
    // Fields the read-only viewer must never read/render:
    ...( {
      hashtags: "#leaktag #secret",
      firstComment: "buy now",
      targets: [{ connectedAccount: { username: "secret_handle", platform: "instagram" } }],
      payoutCents: 12345,
    } as unknown as Partial<ViewerPlannerPost>),
  };
}

function dashboard(activity: WorkspaceActivityItem[]): EditorDashboardResponse {
  return {
    period: "30d",
    overview: {
      videosEdited: 3,
      avgEditMs: 2_520_000,
      avgRevisionsPerVideo: 1.5,
      inEditingNow: 2,
      assignedStudents: 4,
      queueTotal: 2,
      completedThisWeek: 1,
    },
    trend: [],
    byStudent: [],
    queue: [],
    activity,
  };
}

describe("EditorDashboardView — activity click opens read-only detail (req H → B)", () => {
  it("opens the detail for the RIGHT post and never leaks a poisoned money/account field", () => {
    const itemA: WorkspaceActivityItem = {
      id: "a1",
      message: "Eason finished ALPHA post",
      timestamp: "2026-07-08T14:00:00.000Z",
      post: cleanPost("p-A", "ALPHA SCRIPT"),
    };
    const itemB: WorkspaceActivityItem = {
      id: "a2",
      message: "Eason finished BRAVO post",
      timestamp: "2026-07-08T13:00:00.000Z",
      post: poisonedPost("p-B", "BRAVO SCRIPT"),
    };
    render(<EditorDashboardView initialData={dashboard([itemA, itemB])} />);

    // Detail is closed initially.
    expect(screen.queryByRole("dialog")).toBeNull();

    // Click the BRAVO activity row.
    fireEvent.click(screen.getByText("Eason finished BRAVO post"));

    // The shared read-only detail opens with the RIGHT post's script.
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(dialog.className).toContain("right-0");
    expect(dialog.className).toContain("inset-y-0");
    expect(dialog.className).not.toContain("left-[50%]");
    expect(screen.getByText("BRAVO SCRIPT")).toBeInTheDocument();
    expect(screen.queryByText("ALPHA SCRIPT")).toBeNull();

    // Money-safety: poisoned hashtags / account handle / payout never render.
    const text = dialog.textContent ?? "";
    expect(text).not.toMatch(/leaktag/i);
    expect(text).not.toMatch(/secret_handle/);
    expect(text).not.toMatch(/12345/);
    expect(text).not.toMatch(/\$\d/);

    // And NO posting/mutation control is reachable in the read-only detail.
    expect(
      screen.queryByRole("button", { name: /publish|schedule|post now|save|submit for/i }),
    ).toBeNull();
  });
});
