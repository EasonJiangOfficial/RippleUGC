// @vitest-environment jsdom
/**
 * EditorDashboardView — the "Assigned clients" gate.
 *
 * An editor WITH an org relationship sees the card AND the overview tile;
 * an editor with NO org relationship sees NEITHER.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { name: "Eason Jiang" } },
    status: "authenticated",
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () =>
    function Stub() {
      return null;
    },
}));

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));

vi.mock("@/components/posts/PlannerViewerBoard", () => ({
  PlannerViewerBoard: () => null,
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubFetch(hasOrgRelationship: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/editor/dashboard")) {
        return {
          ok: true,
          json: async () => ({
            period: "30d",
            overview: {
              videosEdited: 9,
              avgEditMs: 1_200_000,
              avgRevisionsPerVideo: 1.2,
              inEditingNow: 2,
              assignedStudents: 3,
              queueTotal: 2,
              completedThisWeek: 1,
            },
            trend: [],
            byStudent: [],
            queue: [],
            activity: [],
            hasOrgRelationship,
          }),
        } as Response;
      }
      if (url.startsWith("/api/editor/videos")) {
        return {
          ok: true,
          json: async () => ({
            students: [
              { id: "s1", name: "Sam", email: "sam@x.com", image: null, videos: [] },
            ],
            hasOrgRelationship,
          }),
        } as Response;
      }
      throw new Error(`unexpected fetch in test: ${url}`);
    }),
  );
}

describe("EditorDashboardView — assigned-clients gate", () => {
  it("shows the assigned-clients card, headed 'Assigned clients', for an editor with an org", async () => {
    stubFetch(true);
    render(<EditorDashboardView />);

    await waitFor(() => expect(screen.getByText("Videos edited")).toBeInTheDocument());

    // ⚠️ RE-EXPRESSED, NOT WEAKENED, 2026-08-27. Owner, about the seven stat
    // tiles: *"fix this information, you can compact this probably into 1
    // line"*. The tile band is now FOUR, and the "Assigned clients" TILE is
    // one of the three cut — because it said the same thing twice, next to a
    // "By client" breakdown and an AssignedPersonGrid that both already list
    // the clients by name.
    //
    // What this test guards is unchanged and is the stronger claim: the fact
    // still reaches the editor. It reaches them ONCE, as the grid's own
    // heading (which now carries the count the tile used to), not zero times.
    expect(screen.getAllByText(/Assigned clients/).length).toBeGreaterThanOrEqual(1);
    for (const label of ["Videos edited", "Avg edit time", "In editing"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // The three cut tiles, each asserted where the figure MOVED to rather than
    // simply asserted absent — "we deleted it" is not the same promise as "you
    // can still see it".
    //   Queue total         → the WorkspaceQueueBars card, which prints every
    //                         segment's own count.
    //   Avg revisions       → the "Revisions per edit" distribution. NOT
    //                         asserted here: this fixture sends no
    //                         `revisionDistribution`, so the card correctly
    //                         declines to draw. It IS asserted in
    //                         EditorDashboardView.chart-periods.test.tsx,
    //                         whose fixture supplies one.
    //   Completed this week → "Videos edited", which at 7d IS that figure and
    //                         unlike it follows the 7d/30d/90d selector.
    expect(screen.getByText("Queue snapshot")).toBeInTheDocument();
    expect(screen.getByText(/By client/)).toBeInTheDocument();

    expect(screen.queryByText("Your students")).toBeNull();
    expect(screen.queryByText("No students assigned yet")).toBeNull();
  });

  it("hides the card and the overview tile entirely for an editor with no org relationship", async () => {
    stubFetch(false);
    render(<EditorDashboardView />);

    await waitFor(() => expect(screen.getByText("Videos edited")).toBeInTheDocument());

    expect(screen.queryByText("Assigned clients")).toBeNull();
    expect(screen.queryByText("No clients assigned yet")).toBeNull();
    expect(screen.queryByText("Your students")).toBeNull();
    expect(screen.queryByText("No students assigned yet")).toBeNull();
  });
});
