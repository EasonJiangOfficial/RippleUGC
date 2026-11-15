// @vitest-environment jsdom
/**
 * PostCalendar, Metricool-style (owner, 2026-11-14): *"the different blocks or
 * rows for the deals should show up with different information and different
 * tags like the campaign, the status"*, and the earnings calendar folded in.
 *
 * Pins the contract the planner page uses: the deal + phase tags on a card,
 * `onPostClick` args, earnings only when `showEarnings`, a finances failure
 * that hides earnings and nothing else, and `focusPhase` dimming.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PostCalendar } from "@/components/posts/PostCalendar";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn() }) }));

// Tuesday 2026-09-15, local time. The Week is ROLLING (today + 6, owner
// 2026-11-14), so Sep 15-21: both posts are in it, all in September.
const NOW = new Date(2026, 8, 15, 9, 0, 0);
const at = (day: number, hour: number) => new Date(2026, 8, day, hour, 0, 0).toISOString();

const POSTS = [
  { id: "p-film", description: "Filming day", status: "SCHEDULED", scheduledAt: at(16, 12), campaignId: "c-1", creativePhase: "FILMING", targets: [] },
  { id: "p-posted", description: "Already live", status: "PUBLISHED", scheduledAt: at(15, 10), campaignId: null, creativePhase: "POSTED", targets: [] },
];
const CAMPAIGNS = [{ id: "c-1", name: "Glow Serum", color: "#e4572e", logoUrl: null }];
const FINANCES = {
  earnings: [{ postedAt: at(15, 10), totalEarned: 12.4, totalViews: 1000, campaignId: "c-1" }],
  campaignEarnings: [],
  summary: { totalEarned: 12.4 },
};

let financesOk = true;
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  financesOk = true;
  push.mockClear();
  fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;
    if (url.endsWith("/api/posts")) return json(POSTS);
    if (url.endsWith("/api/campaigns")) return json(CAMPAIGNS);
    if (url.startsWith("/api/finances")) return financesOk ? json(FINANCES) : json({ error: "boom" }, false);
    return json({}, false);
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("PostCalendar cards", () => {
  it("defaults to Week and shows the deal tag and the phase tag on a card", async () => {
    render(<PostCalendar />);
    const card = await screen.findByTestId("calendar-post-p-film");
    expect(screen.getByRole("button", { name: "week" })).toHaveAttribute("aria-pressed", "true");
    expect(within(card).getByTestId("deal-tag-c-1")).toHaveTextContent("Glow Serum");
    expect(within(card).getByTestId("phase-tag-FILMING")).toHaveTextContent("Filming");
    // A post with no deal says so instead of borrowing another deal's tag.
    const posted = screen.getByTestId("calendar-post-p-posted");
    expect(within(posted).getByTestId("deal-tag-none")).toBeTruthy();
    expect(within(posted).getByTestId("phase-tag-POSTED")).toBeTruthy();
    expect(within(posted).getByRole("img", { name: "Published" })).toBeTruthy();
    expect(within(card).queryByRole("img", { name: "Published" })).toBeNull();
  });

  it("month chips carry the deal tile and open the post", async () => {
    render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");
    fireEvent.click(screen.getByRole("button", { name: "month" }));
    const chip = screen.getByTestId("calendar-post-p-film");
    expect(within(chip).getByTestId("deal-tag-c-1")).toBeTruthy();
    fireEvent.click(chip);
    expect(push).toHaveBeenCalledWith("/posts/p-film");
  });

  it("calls onPostClick with the table's slide-out args instead of navigating", async () => {
    const onPostClick = vi.fn();
    render(<PostCalendar onPostClick={onPostClick} />);
    fireEvent.click(await screen.findByTestId("calendar-post-p-film"));
    expect(onPostClick).toHaveBeenCalledWith("c-1", "2026-09-16", "p-film");
    fireEvent.click(screen.getByTestId("calendar-post-p-posted"));
    expect(onPostClick).toHaveBeenLastCalledWith("", "2026-09-15", "p-posted");
    expect(push).not.toHaveBeenCalled();
  });

  it("shows day earnings and the period total only when showEarnings", async () => {
    const { rerender } = render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");
    expect(screen.queryByTestId("calendar-day-earned-2026-09-15")).toBeNull();
    expect(screen.queryByTestId("calendar-period-earned")).toBeNull();
    expect(fetcher.mock.calls.some((c) => String(c[0]).startsWith("/api/finances"))).toBe(false);

    rerender(<PostCalendar showEarnings />);
    expect(await screen.findByTestId("calendar-day-earned-2026-09-15")).toHaveTextContent("$12.40");
    expect(screen.getByTestId("calendar-period-earned")).toHaveTextContent("Earned $12.40");
    // Nothing on a $0 day.
    expect(screen.queryByTestId("calendar-day-earned-2026-09-16")).toBeNull();
  });

  it("a finances error hides the earnings and nothing else", async () => {
    financesOk = false;
    render(<PostCalendar showEarnings />);
    await screen.findByTestId("calendar-post-p-film");
    await waitFor(() =>
      expect(fetcher.mock.calls.some((c) => String(c[0]).startsWith("/api/finances"))).toBe(true),
    );
    // Let the rejected read settle before asserting its absence.
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("calendar-period-earned")).toBeNull();
    expect(screen.queryByTestId(/calendar-day-earned-/)).toBeNull();
    expect(screen.getByTestId("calendar-post-p-posted")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Today" })).toBeTruthy();
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
  });

  it("focusPhase dims cards of other phases without hiding them", async () => {
    render(<PostCalendar focusPhase="FILMING" />);
    const film = await screen.findByTestId("calendar-post-p-film");
    const posted = screen.getByTestId("calendar-post-p-posted");
    expect(film).not.toHaveAttribute("data-dimmed");
    expect(film).not.toHaveClass("opacity-40");
    expect(posted).toHaveAttribute("data-dimmed", "true");
    expect(posted).toHaveClass("opacity-40");
  });

  it("refetches posts when refreshKey is bumped", async () => {
    const { rerender } = render(<PostCalendar refreshKey={0} />);
    await screen.findByTestId("calendar-post-p-film");
    const reads = () => fetcher.mock.calls.filter((c) => String(c[0]).endsWith("/api/posts")).length;
    expect(reads()).toBe(1);
    rerender(<PostCalendar refreshKey={1} />);
    await waitFor(() => expect(reads()).toBe(2));
  });

  // Owner, 2026-11-14, on generated gradient thumbnails: "don't have like
  // these weird gradient AI squares". A card's thumbnail is the post's real
  // video frame through the List's own VideoThumbnail path, and a videoless
  // post has no thumbnail slot at all.
  it("shows the stored video frame through VideoThumbnail, and no thumbnail slot without a video", async () => {
    const withVideo = [
      { ...POSTS[0], video: { id: "v-1", filename: "clip.mp4", thumbnailUrl: "/thumbs/real-frame.jpg" } },
      POSTS[1],
    ];
    fetcher.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (url.endsWith("/api/posts")) return json(withVideo);
      if (url.endsWith("/api/campaigns")) return json(CAMPAIGNS);
      return json({});
    });
    render(<PostCalendar />);
    const card = await screen.findByTestId("calendar-post-p-film");
    const img = card.querySelector("img[src='/thumbs/real-frame.jpg']");
    expect(img).not.toBeNull();
    const bare = await screen.findByTestId("calendar-post-p-posted");
    expect(bare.querySelector("img")).toBeNull();
  });

  it("renders toolbarEnd in the toolbar", async () => {
    render(<PostCalendar toolbarEnd={<button type="button">View</button>} />);
    await screen.findByTestId("calendar-post-p-film");
    expect(screen.getByRole("button", { name: "View" })).toBeTruthy();
  });
});
