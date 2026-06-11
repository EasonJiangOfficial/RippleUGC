// @vitest-environment jsdom
/**
 * Component tests for the creator-share donut band (CreatorShareSection +
 * CreatorShareCard) on the brand analytics dashboard.
 *
 * Pinned:
 *  - Renders the Videos / Total views / Engagement cards plus ONE
 *    views-by-creator card per platform WITH posts — a platform whose
 *    `postsByPlatform` reads 0 renders NO card (incl. Facebook appearing
 *    when it does have posts).
 *  - Legend: top 10 named rows + a trailing "Others" row whose value sums
 *    ranks 11+; the 11th-ranked creator's name is absent; the donut center
 *    shows the card total (named + Others).
 *  - Stable color mapping: the same creator's legend dot carries the SAME
 *    color on every card, and the global top-viewed creator gets the first
 *    palette hue.
 *  - The whole band hides when the brand has no posts; a failed fetch shows
 *    a retry affordance that refetches.
 *
 * framer-motion and recharts are mocked to plain elements so the real
 * bucketing/legend/center logic renders; fetch is stubbed per test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CreatorShareSection from "@/app/brand/dashboard/CreatorShareSection";
import { CREATOR_SHARE_PALETTE } from "@/app/brand/dashboard/creator-share-model";
import type {
  CreatorShareRollup,
  CreatorSharesData,
} from "@/lib/community/dashboard-types";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

// recharts → inert stubs: jsdom has no layout, so ResponsiveContainer would
// render nothing anyway. The center readout + legend are plain DOM and carry
// every assertion. (TrendsSection's chart exports are stubbed too — it's in
// the import graph for SectionHeading but never rendered here.)
vi.mock("recharts", () => {
  const React = require("react");
  const stub = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const empty = () => null;
  return {
    ResponsiveContainer: stub,
    PieChart: stub,
    Pie: stub,
    Cell: empty,
    Tooltip: empty,
    AreaChart: stub,
    Area: empty,
    BarChart: stub,
    Bar: empty,
    LineChart: stub,
    Line: empty,
    XAxis: empty,
    YAxis: empty,
    CartesianGrid: empty,
    Legend: empty,
  };
});

function rollup(over: Partial<CreatorShareRollup> & { creatorId: string }): CreatorShareRollup {
  return {
    name: over.creatorId,
    videos: 1,
    totalViews: 0,
    engagement: 0,
    viewsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    ...over,
  };
}

function payload(over: Partial<CreatorSharesData> = {}): CreatorSharesData {
  return {
    creators: [
      rollup({
        creatorId: "alice",
        name: "Alice",
        videos: 4,
        totalViews: 900,
        engagement: 50,
        viewsByPlatform: { INSTAGRAM: 600, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 300 },
      }),
      rollup({
        creatorId: "bob",
        name: "Bob",
        videos: 2,
        totalViews: 400,
        engagement: 10,
        viewsByPlatform: { INSTAGRAM: 400, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
      }),
    ],
    postsByPlatform: { INSTAGRAM: 5, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 2 },
    ...over,
  };
}

function stubFetch(data: CreatorSharesData) {
  const fn = vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve(data),
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

/** The card root (`.chart-card`) whose title matches. */
async function findCard(title: string): Promise<HTMLElement> {
  const heading = await screen.findByText(title);
  const card = heading.closest(".chart-card");
  expect(card).not.toBeNull();
  return card as HTMLElement;
}

/** Legend dot color for a named row inside a card. */
function dotColor(card: HTMLElement, label: string): string {
  const row = within(card).getByText(label).closest("li");
  expect(row).not.toBeNull();
  const dot = (row as HTMLElement).querySelector("span[aria-hidden]");
  expect(dot).not.toBeNull();
  return (dot as HTMLElement).style.background;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("CreatorShareSection · cards + platform hiding", () => {
  it("renders Videos/Total views/Engagement + ONLY platforms with posts (FB in, TT/YT out)", async () => {
    stubFetch(payload());
    render(<CreatorShareSection />);

    await screen.findByText("Videos all time");
    expect(screen.getByText("Instagram views all time")).toBeInTheDocument();
    expect(screen.getByText("Facebook views all time")).toBeInTheDocument();
    expect(screen.getByText("Total views all time")).toBeInTheDocument();
    expect(screen.getByText("Engagement all time")).toBeInTheDocument();
    // Zero posts → NO card (not an empty donut).
    expect(screen.queryByText("TikTok views all time")).toBeNull();
    expect(screen.queryByText("YouTube views all time")).toBeNull();
  });

  it("hides the whole band when the brand has no posts at all", async () => {
    stubFetch({
      creators: [],
      postsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    });
    const { container } = render(<CreatorShareSection />);
    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});

describe("CreatorShareSection · legend + center totals", () => {
  it("shows top 10 named rows + an Others row summing ranks 11+; center = full total", async () => {
    // 12 creators with views 1200, 1100, …, 100 — Others = 200 + 100.
    const creators = Array.from({ length: 12 }, (_, i) =>
      rollup({
        creatorId: `c${String(i).padStart(2, "0")}`,
        name: `Creator ${i}`,
        totalViews: (12 - i) * 100,
        viewsByPlatform: {
          INSTAGRAM: (12 - i) * 100,
          TIKTOK: 0,
          YOUTUBE: 0,
          FACEBOOK: 0,
        },
      }),
    );
    stubFetch(
      payload({
        creators,
        postsByPlatform: { INSTAGRAM: 12, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
      }),
    );
    render(<CreatorShareSection />);

    const card = await findCard("Total views all time");
    // Top 10 named, 11th + 12th collapsed.
    expect(within(card).getByText("Creator 0")).toBeInTheDocument();
    expect(within(card).getByText("Creator 9")).toBeInTheDocument();
    expect(within(card).queryByText("Creator 10")).toBeNull();
    expect(within(card).queryByText("Creator 11")).toBeNull();
    const othersRow = within(card).getByText("Others").closest("li");
    expect(othersRow).toHaveTextContent("300"); // 200 + 100, compact "300"
    // Center total = sum 100..1200 = 7800 → "7.8K".
    expect(within(card).getByText("7.8K")).toBeInTheDocument();
  });

  it("Videos card uses exact integer formatting and its own total", async () => {
    stubFetch(payload());
    render(<CreatorShareSection />);
    const card = await findCard("Videos all time");
    expect(within(card).getByText("6")).toBeInTheDocument(); // 4 + 2 center
    const alice = within(card).getByText("Alice").closest("li");
    expect(alice).toHaveTextContent("4");
  });
});

describe("CreatorShareSection · legend readability", () => {
  it("renders full ~16-char names in single-column full-width rows (no 2-col grid)", async () => {
    stubFetch(
      payload({
        creators: [
          rollup({
            creatorId: "long",
            // 16 chars — the old two-column grid clipped names like this to
            // "Alex L..." at half the card width.
            name: "Alexandra Lopezz",
            totalViews: 900,
            viewsByPlatform: {
              INSTAGRAM: 900,
              TIKTOK: 0,
              YOUTUBE: 0,
              FACEBOOK: 0,
            },
          }),
          rollup({
            creatorId: "bob",
            name: "Bob",
            totalViews: 100,
            viewsByPlatform: {
              INSTAGRAM: 100,
              TIKTOK: 0,
              YOUTUBE: 0,
              FACEBOOK: 0,
            },
          }),
        ],
        postsByPlatform: { INSTAGRAM: 5, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
      }),
    );
    render(<CreatorShareSection />);
    const card = await findCard("Total views all time");

    // The full name renders intact in ONE row that also carries its value
    // (right-aligned via the flex spread).
    const row = within(card).getByText("Alexandra Lopezz").closest("li");
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent("900");

    // Single-column legend: full card width per creator, consistent rhythm —
    // the cramped two-column grid is gone.
    const list = (row as HTMLElement).closest("ul");
    expect(list).not.toBeNull();
    expect(list!.className).not.toMatch(/grid-cols-2/);
    expect(list!.className).toMatch(/flex-col/);
  });
});

describe("CreatorShareSection · stable colors across cards", () => {
  it("the same creator keeps the same dot color on every card; top creator = first hue", async () => {
    stubFetch(payload());
    render(<CreatorShareSection />);

    const videosCard = await findCard("Videos all time");
    const igCard = await findCard("Instagram views all time");
    const viewsCard = await findCard("Total views all time");

    const aliceColor = dotColor(videosCard, "Alice");
    expect(dotColor(igCard, "Alice")).toBe(aliceColor);
    expect(dotColor(viewsCard, "Alice")).toBe(aliceColor);
    // Alice leads all-platform views (900) → first palette hue everywhere.
    expect(aliceColor).toBe(CREATOR_SHARE_PALETTE[0]);
    // Bob is rank 2 → a DIFFERENT stable hue.
    expect(dotColor(videosCard, "Bob")).toBe(CREATOR_SHARE_PALETTE[1]);
    expect(dotColor(igCard, "Bob")).toBe(CREATOR_SHARE_PALETTE[1]);
  });
});

describe("CreatorShareSection · error handling", () => {
  it("a failed fetch shows a retry affordance that refetches", async () => {
    const user = userEvent.setup();
    const fn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        json: () => Promise.resolve({ error: "boom" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(payload()),
      });
    vi.stubGlobal("fetch", fn);

    render(<CreatorShareSection />);
    await screen.findByText(/could not load creator shares/i);

    await user.click(screen.getByRole("button", { name: /retry/i }));
    await screen.findByText("Videos all time");
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
