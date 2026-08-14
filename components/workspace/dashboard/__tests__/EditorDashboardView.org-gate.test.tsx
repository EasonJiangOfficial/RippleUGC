// @vitest-environment jsdom
/**
 * EditorDashboardView — the "Assigned clients" gate (owner: "why is this on
 * the editor dashboard, this shouldnt show up unless the editor is apart of
 * a community or brand, and it should be rebranded to 'asigned clients'").
 *
 * Proves BOTH halves against the real fetch-driven `load()` path (not
 * `initialData`, which never renders this surface at all):
 *   - an editor WITH an org relationship sees the card AND the overview
 *     tile, both headed "Assigned clients";
 *   - an editor with NO org relationship sees NEITHER — absent, not an
 *     empty card / a zeroed tile;
 *   - no surviving "Your students" / "No students assigned yet" copy;
 *   - the merged-in "Earned" tile renders a currency-formatted figure with a
 *     label that names the actual selected period.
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

// Avoid pulling the recharts trend chart (dynamic import) into the test.
vi.mock("next/dynamic", () => ({
  default: () =>
    function Stub() {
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

// AssignedPersonCard (rendered inside the card when there is >=1 assigned
// client) calls useRouter() to navigate on click — stub it, no app router
// mounted in this test.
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
            earnedCentsForPeriod: 3150,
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
      if (url.startsWith("/api/editor/planner")) {
        return { ok: true, json: async () => ({ campaigns: [], posts: [] }) } as Response;
      }
      throw new Error(`unexpected fetch in test: ${url}`);
    }),
  );
}

describe("EditorDashboardView — assigned-clients gate", () => {
  it("shows the card + overview tile, headed 'Assigned clients', for an editor with an org", async () => {
    stubFetch(true);
    render(<EditorDashboardView />);

    await waitFor(() => expect(screen.getByText("Earned (30d)")).toBeInTheDocument());

    // Card heading + overview tile label — both read "Assigned clients".
    expect(screen.getAllByText("Assigned clients").length).toBeGreaterThanOrEqual(2);
    // All 8 tiles present (7 base + the merged-in Earned tile).
    for (const label of [
      "Videos edited",
      "Avg edit time",
      "Avg revisions",
      "In editing",
      "Queue total",
      "Completed this week",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // $31.50 = 3150 cents, currency-formatted via the shared `formatCredits`.
    expect(screen.getByText("$31.50")).toBeInTheDocument();

    // No surviving old copy anywhere on the surface.
    expect(screen.queryByText("Your students")).toBeNull();
    expect(screen.queryByText("No students assigned yet")).toBeNull();
  });

  it("hides the card and the overview tile entirely for an editor with no org relationship", async () => {
    stubFetch(false);
    render(<EditorDashboardView />);

    await waitFor(() => expect(screen.getByText("Earned (30d)")).toBeInTheDocument());

    // Absent, not an empty card / a zeroed tile.
    expect(screen.queryByText("Assigned clients")).toBeNull();
    expect(screen.queryByText("No clients assigned yet")).toBeNull();

    // No surviving old copy either.
    expect(screen.queryByText("Your students")).toBeNull();
    expect(screen.queryByText("No students assigned yet")).toBeNull();
  });
});
