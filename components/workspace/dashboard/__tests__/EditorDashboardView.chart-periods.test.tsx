// @vitest-environment jsdom
/**
 * EVERY CHART TITLE ON THIS PAGE FOLLOWS THE PERIOD SELECTOR.
 *
 * The page has already shipped the inverse bug once: an "Earned (30d)" heading
 * over a value that correctly followed the 7d/30d/90d selector. Charts are the
 * easy place to reintroduce it, because a chart title is written once and the
 * data arrives from somewhere else. So this drives the selector for real and
 * asserts every windowed title moves with it — and that the two titles which
 * must NOT move (the live queue snapshot, whose data is not period-scoped at
 * all) stay put.
 *
 * `next/dynamic` is stubbed to a component that renders its own title prop:
 * recharts needs layout jsdom does not have, and the title is the whole
 * assertion here anyway.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent, within } from "@testing-library/react";
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "Eason Jiang" } }, status: "authenticated" }),
}));
vi.mock("next/dynamic", () => ({
  default: () =>
    function Stub(props: { title?: string; label?: string; subtitle?: string }) {
      return (
        <div data-testid="lazy-chart">
          {props.title ?? props.label}
          {props.subtitle ? <span>{props.subtitle}</span> : null}
        </div>
      );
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

// Per-period money so a stale label is provably wrong, never accidentally right.
const EARNED_BY_PERIOD: Record<string, number> = { "7d": 700, "30d": 3150, "90d": 9000 };

function payload(period: string) {
  const totalCents = EARNED_BY_PERIOD[period];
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
    earnedCentsForPeriod: totalCents,
    // The series sums to the tile — that is the invariant the route guarantees.
    earningsSeries: [{ date: "2026-08-13", cents: totalCents }],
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
    if (url.startsWith("/api/editor/planner")) {
      return { ok: true, json: async () => ({ campaigns: [], posts: [] }) } as Response;
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Every title that must name the window it covers. */
function windowedTitles(period: string): string[] {
  return [
    `Edits completed (${period})`,
    `By client (${period})`,
    `Edit time spread — net of breaks (${period})`,
    `Revisions per edit (${period})`,
    `Earned (${period})`,
  ];
}

describe("EditorDashboardView — every chart title follows the period selector", () => {
  it("relabels all five windowed titles on 30d -> 90d -> 7d", async () => {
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
    // The old window must be GONE, not merely joined by the new one.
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

  it("does NOT stamp a window on the live queue snapshot, whose data is not period-scoped", async () => {
    stubFetch();
    render(<EditorDashboardView />);
    await waitFor(() => expect(screen.getByText("Queue snapshot")).toBeInTheDocument());
    expect(screen.queryByText("Queue snapshot (30d)")).toBeNull();
  });

  it("keeps the earnings chart's total and the Earned tile on the same number", async () => {
    stubFetch();
    render(<EditorDashboardView />);
    // The tile figure …
    await waitFor(() => expect(screen.getByText("$31.50")).toBeInTheDocument());
    // … and the chart's own subtitle, from the same `earnedCentsForPeriod`.
    expect(screen.getByText("$31.50 total")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "7 days" }));
    await waitFor(() => expect(screen.getByText("$7.00")).toBeInTheDocument());
    expect(screen.getByText("$7.00 total")).toBeInTheDocument();
  });
});

describe("EditorDashboardView — the raw numbers survive the charts", () => {
  it("still shows every overview tile figure", async () => {
    stubFetch();
    render(<EditorDashboardView />);
    await waitFor(() => expect(screen.getByText("Videos edited")).toBeInTheDocument());
    for (const label of [
      "Videos edited",
      "Avg edit time",
      "Avg revisions",
      "In editing",
      // getAllByText: "Assigned clients" is BOTH a tile label and the heading
      // of the roster card further down the page. One match would be the bug.
      "Assigned clients",
      "Queue total",
      "Completed this week",
    ]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    // The mean is NOT replaced by its distribution — it stays on its tile.
    expect(screen.getByText("1h 38m")).toBeInTheDocument();
    expect(screen.getByText("0.0")).toBeInTheDocument();
  });

  it("keeps every per-client count readable next to the share donut", async () => {
    stubFetch();
    render(<EditorDashboardView />);
    await waitFor(() => expect(screen.getByText("Alice")).toBeInTheDocument());
    // Scoped to the card: bare figures like "4" also appear on the tile band,
    // and a page-wide query would pass on the wrong element.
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
