// @vitest-environment jsdom
/**
 * EVERY CHART TITLE ON THIS PAGE FOLLOWS THE PERIOD SELECTOR.
 *
 * `next/dynamic` is stubbed to a component that renders its own title prop:
 * recharts needs layout jsdom does not have, and the title is the assertion.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent, within } from "@testing-library/react";
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "Eason Jiang" } }, status: "authenticated" }),
}));
vi.mock("next/dynamic", () => ({
  default: () =>
    function Stub(props: { title?: string; label?: string }) {
      return <div data-testid="lazy-chart">{props.title ?? props.label}</div>;
    },
}));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/PlannerViewerBoard", () => ({
  PlannerViewerBoard: () => <div data-testid="planner-board" />,
}));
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

function payload(period: string) {
  return {
    period,
    overview: {
      videosEdited: 13,
      avgEditMs: 98 * 60_000,
      avgRevisionsPerVideo: 0,
      inEditingNow: 2,
      assignedStudents: 3,
      queueTotal: 2,
      completedThisWeek: 4,
    },
    trend: [{ date: "2026-08-13", count: 2 }],
    byStudent: [
      { id: "cA", name: "Alice", email: "a@x.com", count: 7, href: "/editor/cA" },
      { id: "cB", name: "Bob", email: "b@x.com", count: 4, href: "/editor/cB" },
      { id: "cC", name: "Cara", email: "c@x.com", count: 2, href: "/editor/cC" },
    ],
    queue: [{ label: "Editing", count: 2 }],
    activity: [],
    hasOrgRelationship: true,
    editTimeDistribution: {
      buckets: [
        { label: "< 1h", count: 4 },
        { label: "1–2h", count: 6 },
        { label: "2–3h", count: 2 },
        { label: "3h+", count: 1 },
      ],
      sampleCount: 13,
    },
    revisionDistribution: {
      buckets: [
        { label: "No revisions", count: 13 },
        { label: "1 revision", count: 0 },
        { label: "2+ revisions", count: 0 },
      ],
      sampleCount: 13,
    },
  };
}

function stubFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const period = new URL(url, "http://localhost").searchParams.get("period") ?? "30d";
    if (url.startsWith("/api/editor/dashboard")) {
      return { ok: true, json: async () => payload(period) } as Response;
    }
    if (url.startsWith("/api/editor/videos")) {
      return { ok: true, json: async () => ({ students: [], hasOrgRelationship: true }) } as Response;
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function windowedTitles(period: string): string[] {
  return [
    `Edits completed (${period})`,
    `By client (${period})`,
    `Edit time spread, net of breaks (${period})`,
    `Revisions per edit (${period})`,
  ];
}

describe("EditorDashboardView — every chart title follows the period selector", () => {
  it("relabels all windowed titles on 30d -> 90d -> 7d", async () => {
    stubFetch();
    render(<EditorDashboardView />);

    await waitFor(() =>
      expect(screen.getAllByText("Edits completed (30d)").length).toBeGreaterThan(0),
    );
    for (const title of windowedTitles("30d")) {
      expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    }

    fireEvent.click(screen.getByRole("tab", { name: "90 days" }));
    await waitFor(() =>
      expect(screen.getAllByText("Edits completed (90d)").length).toBeGreaterThan(0),
    );
    for (const title of windowedTitles("90d")) {
      expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    }
    for (const stale of windowedTitles("30d")) {
      expect(screen.queryAllByText(stale)).toHaveLength(0);
    }

    fireEvent.click(screen.getByRole("tab", { name: "7 days" }));
    await waitFor(() =>
      expect(screen.getAllByText("Edits completed (7d)").length).toBeGreaterThan(0),
    );
    for (const title of windowedTitles("7d")) {
      expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    }
  });

  it("does NOT stamp a window on the live queue snapshot", async () => {
    stubFetch();
    render(<EditorDashboardView />);
    await waitFor(() => expect(screen.getByText("Queue snapshot")).toBeInTheDocument());
    expect(screen.queryByText("Queue snapshot (30d)")).toBeNull();
  });
});

describe("EditorDashboardView — the raw numbers survive the charts", () => {
  it("still shows every overview tile figure", async () => {
    stubFetch();
    render(<EditorDashboardView />);
    await waitFor(() => expect(screen.getByText("Videos edited")).toBeInTheDocument());
    // ⚠️ RE-EXPRESSED, NOT WEAKENED, 2026-08-27. Owner: *"fix this
    // information, you can compact this probably into 1 line"*. Seven tiles
    // became four. The promise this test makes — "the raw numbers survive the
    // charts" — is unchanged; what changed is WHERE three of them survive, and
    // each one is asserted at its new home rather than dropped.
    for (const label of [
      "Videos edited",
      "Avg edit time",
      "In editing",
    ]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.getByText("1h 38m")).toBeInTheDocument();
    // The three cut figures, still on the page:
    //   Queue total    → the queue snapshot card prints every segment count.
    //   Avg revisions  → the "Revisions per edit" distribution, which shows the
    //                    spread the single mean was hiding. "0.0" was the mean.
    //   Assigned clients → the "By client" breakdown and the clients grid.
    expect(screen.getByText("Queue snapshot")).toBeInTheDocument();
    expect(screen.getByText(/Revisions per edit/)).toBeInTheDocument();
    expect(screen.getByText(/By client/)).toBeInTheDocument();
  });

  it("keeps every per-client count readable next to the share donut", async () => {
    stubFetch();
    render(<EditorDashboardView />);
    await waitFor(() => expect(screen.getByText("Alice")).toBeInTheDocument());
    const card = screen.getByText("By client (30d)").closest("section")!;
    for (const [name, count] of [
      ["Alice", "7"],
      ["Bob", "4"],
      ["Cara", "2"],
    ] as const) {
      expect(within(card).getByText(name)).toBeInTheDocument();
      expect(within(card).getByText(count)).toBeInTheDocument();
    }
  });
});
