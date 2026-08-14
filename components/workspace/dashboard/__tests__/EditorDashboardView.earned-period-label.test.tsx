// @vitest-environment jsdom
/**
 * EditorDashboardView — the "Earned" tile label must follow the period
 * selector (independent review: "mislabels 7-day and 90-day values as
 * 30-day earnings" — the VALUE already followed `period`, only the label
 * was a hardcoded "Earned (30d)"). This is the guard that would have caught
 * it: assert the label AND the value both change when the selector changes,
 * and that the fetch itself carries the new period.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "Eason Jiang" } }, status: "authenticated" }),
}));
vi.mock("next/dynamic", () => ({
  default: () =>
    function Stub() {
      return null;
    },
}));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Per-period figures so a stale label would be provably wrong, not
// accidentally right.
const EARNED_BY_PERIOD: Record<string, number> = { "7d": 700, "30d": 3150, "90d": 9000 };

function stubFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const period = new URL(url, "http://localhost").searchParams.get("period") ?? "30d";
    if (url.startsWith("/api/editor/dashboard")) {
      return {
        ok: true,
        json: async () => ({
          period,
          overview: {
            videosEdited: 1,
            avgEditMs: null,
            avgRevisionsPerVideo: null,
            inEditingNow: 0,
            assignedStudents: 0,
            queueTotal: 0,
            completedThisWeek: 0,
          },
          trend: [],
          byStudent: [],
          queue: [],
          activity: [],
          hasOrgRelationship: false,
          earnedCentsForPeriod: EARNED_BY_PERIOD[period],
        }),
      } as Response;
    }
    if (url.startsWith("/api/editor/videos")) {
      return { ok: true, json: async () => ({ students: [], hasOrgRelationship: false }) } as Response;
    }
    if (url.startsWith("/api/editor/planner")) {
      return { ok: true, json: async () => ({ campaigns: [], posts: [] }) } as Response;
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("EditorDashboardView — Earned tile label follows the period selector", () => {
  it("relabels AND revalues when the viewer picks 90 days, then 7 days", async () => {
    const fetchMock = stubFetch();
    render(<EditorDashboardView />);

    // Default (30d): label and value both say 30d.
    await waitFor(() => expect(screen.getByText("Earned (30d)")).toBeInTheDocument());
    expect(screen.getByText("$31.50")).toBeInTheDocument();

    // Switch to 90 days.
    fireEvent.click(screen.getByRole("tab", { name: "90 days" }));
    await waitFor(() => expect(screen.getByText("Earned (90d)")).toBeInTheDocument());
    expect(screen.getByText("$90.00")).toBeInTheDocument();
    expect(screen.queryByText("Earned (30d)")).toBeNull();
    expect(
      fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/editor/dashboard?period=90d")),
    ).toBe(true);

    // Switch to 7 days.
    fireEvent.click(screen.getByRole("tab", { name: "7 days" }));
    await waitFor(() => expect(screen.getByText("Earned (7d)")).toBeInTheDocument());
    expect(screen.getByText("$7.00")).toBeInTheDocument();
    expect(screen.queryByText("Earned (90d)")).toBeNull();
  });
});
