// @vitest-environment jsdom
/**
 * Component tests for CreatorCadenceSection (the brand creator-detail cadence
 * block): the Bars ↔ Calendar toggle and the date-filtered video list.
 *
 *   - defaults to the Calendar view (heatmap cells render)
 *   - toggling to Bars swaps the visual (recharts BarChart is stubbed)
 *   - the date-range presets refetch with the right ?preset / ?day query
 *   - the filtered video list renders views + engagement + platforms
 *   - empty range shows the "no videos" message
 *
 * recharts + framer-motion are stubbed; `fetch` is mocked. Real component logic
 * (toggle state, fetch wiring, list rendering) runs.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";

vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "recharts" }, children);
  const names = [
    "ResponsiveContainer",
    "BarChart",
    "Bar",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({ children, ...props }: Record<string, unknown>) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileHover,
            whileTap,
            ...rest
          } = props;
          return React.createElement(tag as string, rest, children as React.ReactNode);
        },
    },
  ),
  AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
}));

import { CreatorCadenceSection } from "@/components/charts/CreatorCadenceSection";

vi.mock("@/components/ui/DateField", async () =>
  await import("@/__tests__/helpers/date-field-mock"),
);

const CREATOR_ID = "creator-1";

function cadenceBody(over: Partial<Record<string, unknown>> = {}) {
  return {
    cadence: {
      rangeStart: "2026-06-01",
      rangeEnd: "2026-06-10",
      days: [
        { date: "2026-06-08", count: 2 },
        { date: "2026-06-09", count: 0 },
        { date: "2026-06-10", count: 1 },
      ],
      weeks: [{ weekStart: "2026-06-08", count: 3 }],
      months: [{ month: "2026-06", count: 3 }],
      summary: {
        totalPosts: 3,
        activeDays: 2,
        busiestDay: { date: "2026-06-08", count: 2 },
        avgPerWeek: 3,
        avgPerMonth: 3,
      },
    },
    videos: [
      {
        videoId: "v1",
        platform: "TIKTOK",
        platforms: ["TIKTOK", "INSTAGRAM"],
        views: 12000,
        engagement: 450,
        thumbnail: null,
        postedAt: "2026-06-10T08:00:00Z",
      },
    ],
    filter: {
      preset: "month",
      day: null,
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-30T23:59:59.999Z",
    },
    ...over,
  };
}

function mockFetch(body: unknown) {
  return vi.fn().mockResolvedValue({
    ok: true,
    json: async () => body,
  } as Response);
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("CreatorCadenceSection — toggle", () => {
  it("defaults to the Calendar view and renders heatmap cells", async () => {
    vi.stubGlobal("fetch", mockFetch(cadenceBody()));
    render(<CreatorCadenceSection creatorId={CREATOR_ID} />);
    await waitFor(() =>
      expect(screen.getByText("Posting Cadence")).toBeTruthy(),
    );
    // Calendar default → heatmap gridcells present.
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(0),
    );
    // Calendar toggle is pressed by default.
    const calBtn = screen.getByRole("button", { name: /Calendar/i });
    expect(calBtn.getAttribute("aria-pressed")).toBe("true");
  });

  it("switches to the Bars view when the Bars toggle is clicked", async () => {
    vi.stubGlobal("fetch", mockFetch(cadenceBody()));
    render(<CreatorCadenceSection creatorId={CREATOR_ID} />);
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(0),
    );
    fireEvent.click(screen.getByRole("button", { name: /Bars/i }));
    // Heatmap cells gone; recharts (stubbed) rendered instead.
    expect(screen.queryAllByRole("gridcell")).toHaveLength(0);
    expect(screen.getByRole("button", { name: /Bars/i }).getAttribute(
      "aria-pressed",
    )).toBe("true");
  });
});

describe("CreatorCadenceSection — date filter", () => {
  it("renders the filtered video list with views + engagement", async () => {
    vi.stubGlobal("fetch", mockFetch(cadenceBody()));
    render(<CreatorCadenceSection creatorId={CREATOR_ID} />);
    await waitFor(() => expect(screen.getByText("Videos in range")).toBeTruthy());
    // 12000 → "12.0K", engagement 450.
    expect(screen.getByText("12.0K")).toBeTruthy();
    expect(screen.getByText("450")).toBeTruthy();
  });

  it("refetches with ?preset=today when the Today preset is chosen", async () => {
    const fetchMock = mockFetch(cadenceBody());
    vi.stubGlobal("fetch", fetchMock);
    render(<CreatorCadenceSection creatorId={CREATOR_ID} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // Default load uses preset=month.
    expect(fetchMock.mock.calls[0][0]).toContain("preset=month");

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some((c) => String(c[0]).includes("preset=today")),
      ).toBe(true),
    );
  });

  it("shows the day picker and sends ?day=... when 'Pick a day' is selected", async () => {
    const fetchMock = mockFetch(cadenceBody());
    vi.stubGlobal("fetch", fetchMock);
    render(<CreatorCadenceSection creatorId={CREATOR_ID} />);
    await waitFor(() => expect(screen.getByText("Videos in range")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Pick a day" }));
    // Selecting "Pick a day" triggers a refetch (preset → day); wait for the
    // section to re-render before the native date input appears.
    const picker = (await screen.findByLabelText(
      "Pick a day (UTC)",
    )) as HTMLInputElement;
    expect(picker).toBeTruthy();
    fireEvent.change(picker, { target: { value: "2026-06-08" } });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          (c) =>
            String(c[0]).includes("preset=day") &&
            String(c[0]).includes("day=2026-06-08"),
        ),
      ).toBe(true),
    );
  });

  it("shows an empty message when the range has no videos", async () => {
    vi.stubGlobal("fetch", mockFetch(cadenceBody({ videos: [] })));
    render(<CreatorCadenceSection creatorId={CREATOR_ID} />);
    await waitFor(() =>
      expect(screen.getByText(/No videos posted in this range/i)).toBeTruthy(),
    );
  });
});

describe("CreatorCadenceSection — platform glyphs", () => {
  it("renders YouTube and Facebook glyphs in the video list (no TikTok fallback)", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(
        cadenceBody({
          videos: [
            {
              videoId: "v-yt",
              platform: "YOUTUBE",
              platforms: ["YOUTUBE", "FACEBOOK"],
              views: 100,
              engagement: 5,
              thumbnail: null,
              postedAt: "2026-06-10T08:00:00Z",
            },
          ],
        }),
      ),
    );
    const { container } = render(
      <CreatorCadenceSection creatorId={CREATOR_ID} />,
    );
    await waitFor(() =>
      expect(screen.getByText("Videos in range")).toBeTruthy(),
    );
    // YouTube: the fixed brand-red play mark.
    expect(container.querySelector('path[fill="#FF0000"]')).not.toBeNull();
    // Facebook: the brand-blue tinted glyph. Retargeted 2026-08-23 from the
    // raw `#1877F2` literal onto `--chart-facebook`, which is the same blue
    // in light and a lifted `#5e9bf7` in dark — the literal held 3.1:1 on
    // the near-black substrate and could not flip. Equally strict: the class
    // must still name the Facebook colour, just via its token.
    expect(
      container.querySelector('svg[class*="--chart-facebook"]'),
    ).not.toBeNull();
    // The old binary IG-else-TikTok branch rendered BOTH of these as the
    // TikTok icon — no TikTok mark may appear for this payload.
    expect(container.querySelector('svg[viewBox="0 0 448 512"]')).toBeNull();
  });
});
