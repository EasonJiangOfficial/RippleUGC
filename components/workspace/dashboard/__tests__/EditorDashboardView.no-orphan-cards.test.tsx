// @vitest-environment jsdom
/**
 * EditorDashboardView — the two layout rules the owner's "weird gaps" report
 * turned into requirements. Both are about what the page MOUNTS, so both have
 * to be asserted against the composed view rather than a single card.
 *
 * 1. THE THREE-ACROSS QUALITY ROW NEVER ORPHANS A CARD. The two distribution
 *    cards used to be omitted entirely when the payload carried no
 *    distribution, which left "By client" alone in a `lg:grid-cols-3` grid
 *    with two thirds of the row dead. They now always render and draw their
 *    own empty strip — the same rule the creator analytics page already
 *    follows ("It still renders: the creator needs to know the panel exists
 *    and why it has nothing", chart-kit.tsx).
 *
 * 2. THE ASSIGNED-CLIENTS EMPTY IS NOT THE DISPLAY SURFACE. `AssignedPersonGrid`
 *    renders the shared `EmptyState` — the near-black instrument panel — when
 *    its list is empty. Stacked under six quiet light data cards that is the
 *    wrong instrument, and it is what made this page read as a different
 *    product from /dashboard. The shared component is deliberately NOT edited;
 *    this view simply does not mount it in that state.
 */
import { Suspense, lazy, type ComponentType } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { name: "Eason Jiang" } },
    status: "authenticated",
  }),
}));

// A PASSTHROUGH, not the usual null stub: rule 1 is about cards that reach the
// DOM, and `WorkspaceDistributionChart` is a `next/dynamic` import — stubbing
// it to null would make the assertion vacuous.
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<ComponentType<Record<string, unknown>>>) => {
    const Lazy = lazy(async () => ({ default: await loader() }));
    return function DynamicPassthrough(props: Record<string, unknown>) {
      return (
        <Suspense fallback={null}>
          <Lazy {...props} />
        </Suspense>
      );
    };
  },
}));

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));

// The planner board self-fetches and owns its own empty state; it is not what
// either rule here is about.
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

/** A payload with NO distributions and NO assigned people — the shape that
 *  produced both defects. */
function stubFetch({ students }: { students: unknown[] }) {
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
              videosEdited: 0,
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
            hasOrgRelationship: true,
            // Deliberately absent: editTimeDistribution, revisionDistribution.
          }),
        } as Response;
      }
      if (url.startsWith("/api/editor/videos")) {
        return {
          ok: true,
          json: async () => ({ students, hasOrgRelationship: true }),
        } as Response;
      }
      throw new Error(`unexpected fetch in test: ${url}`);
    }),
  );
}

describe("EditorDashboardView — no orphaned or over-loud cards", () => {
  it("renders all three quality-row cards even when the payload carries no distributions", async () => {
    stubFetch({ students: [] });
    render(<EditorDashboardView />);

    await waitFor(() =>
      expect(screen.getByText(/By client/)).toBeInTheDocument(),
    );

    // All three cells present ⇒ "By client" is never alone in a 3-column row.
    //
    // ⚠️ ALL FOUR ASSERTIONS ARE INSIDE ONE `waitFor` (2026-09-06). The
    // `/Revisions per edit/` line was a BARE `getByText` after an awaited
    // sibling, and the three cards do not mount in one tick — so under load the
    // assertion fired before the last card existed. It failed twice in the full
    // suite at load 18-20 and passed alone every time, which reads as a flake
    // and is not one: it is an un-awaited assertion against an async render,
    // and the machine being busy is what exposed it. The two `waitFor`s above
    // it were already the right shape; this just finishes the job.
    //
    // Nothing is weakened — every assertion is the same one, and `waitFor`
    // still fails on timeout if a card genuinely never renders.
    await waitFor(() => {
      expect(screen.getByText(/Edit time spread/)).toBeInTheDocument();
      expect(screen.getByText(/Revisions per edit/)).toBeInTheDocument();
      // And each says why it is blank rather than just being blank.
      expect(
        screen.getAllByText("No data for this period").length,
      ).toBeGreaterThanOrEqual(2);
      expect(screen.getByText("No client activity yet")).toBeInTheDocument();
    });
  });

  it("does NOT mount the near-black display surface for an empty assigned-clients list", async () => {
    stubFetch({ students: [] });
    const { container } = render(<EditorDashboardView />);

    await waitFor(() =>
      expect(screen.getByText("No clients assigned yet")).toBeInTheDocument(),
    );

    // `.surface-display` + `.graticule` are EmptyState's display-surface
    // markers (components/ui/EmptyState.tsx). The spec spends that poster
    // moment on a WHOLE-PAGE empty state, never on one card among six.
    expect(container.querySelector(".surface-display")).toBeNull();
    expect(container.querySelector(".graticule")).toBeNull();

    // The copy still reaches the editor — this is a change of instrument, not
    // a deletion of the message.
    expect(
      screen.getByText(/Once your brand or community assigns a client to you/),
    ).toBeInTheDocument();
  });
});
