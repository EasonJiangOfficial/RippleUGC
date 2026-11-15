// @vitest-environment jsdom
/**
 * PostCalendar, owner 2026-11-14: *"for weekly view why is it showing the day
 * today at the end, also for draggin blocks to different days there should be
 * an animation where the block is being dragged"*.
 *
 *  - The Week is ROLLING: today plus the next six; ‹ › move by seven days;
 *    the agenda below 640px follows it.
 *  - Drag runs on dnd-kit with a DragOverlay (the Board's library and motion,
 *    lib/planner/drag-motion.ts). A drop in Week / Day / Month still PATCHes
 *    `{scheduledAt}` under the same rules; a refused drop sends nothing;
 *    read-only View-as cannot start a drag; reduced motion drops the tilt.
 *
 * jsdom has no layout, so a pointer cannot land ON a day: drops fire the real
 * onDragEnd with a day target (as planner-board.test.tsx does). A pointer DOES
 * start a drag (dnd-kit's MouseSensor needs only coordinates), which is how
 * the lift and the read-only lock are checked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DragEndEvent } from "@dnd-kit/core";
import { PostCalendar } from "@/components/posts/PostCalendar";

const { dnd, imp, toast } = vi.hoisted(() => ({
  dnd: { onDragEnd: null as null | ((e: DragEndEvent) => void) },
  imp: { readOnly: false },
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: imp.readOnly, viewingName: null }),
}));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  const React = await import("react");
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      dnd.onDragEnd = props.onDragEnd ?? null;
      return React.createElement(actual.DndContext, props);
    },
  };
});

// Wednesday 2026-09-16, local time.
const NOW = new Date(2026, 8, 16, 9, 0, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 8, day, hour, minute, 0).toISOString();
const POSTS = [
  { id: "p-film", description: "Filming day", status: "SCHEDULED", scheduledAt: at(17, 12, 30), campaignId: null, creativePhase: "FILMING", targets: [] },
  { id: "p-live", description: "Already live", status: "PUBLISHED", scheduledAt: at(16, 8), campaignId: null, creativePhase: "POSTED", targets: [] },
];

let fetcher: ReturnType<typeof vi.fn>;
let media: Record<string, boolean>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  imp.readOnly = false;
  dnd.onDragEnd = null;
  Object.values(toast).forEach((f) => f.mockClear());
  media = {};
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: media[q] ?? false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body, text: async () => JSON.stringify(body) }) as Response;
    if (init?.method === "PATCH") return json({ id: "p-film" });
    if (url.endsWith("/api/posts")) return json(POSTS);
    if (url.endsWith("/api/campaigns")) return json([]);
    return json({}, false);
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const patches = () => fetcher.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "PATCH");
const patchedAt = (i = 0) => JSON.parse(String((patches()[i][1] as RequestInit).body));
function drop(postId: string, target: { day: Date; hour?: number } | null) {
  act(() => {
    dnd.onDragEnd?.({
      active: { id: postId },
      over: target ? { id: "x", data: { current: target } } : null,
    } as unknown as DragEndEvent);
  });
}
function pickUp(el: HTMLElement) {
  fireEvent.mouseDown(el, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.mouseMove(document, { clientX: 60, clientY: 60 });
}

describe("rolling Week", () => {
  it("starts today, labels the seven days, and moves by seven", async () => {
    render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Sep 16 – 22, 2026");
    const days = screen.getAllByRole("button", { name: /^Open / });
    expect(days[0]).toHaveAccessibleName("Open Wednesday, September 16");
    expect(days[6]).toHaveAccessibleName("Open Tuesday, September 22");

    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Sep 23 – 29, 2026");
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Sep 9 – 15, 2026");
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Sep 16 – 22, 2026");
  });

  it("the agenda below 640px starts today too", async () => {
    media["(max-width: 639px)"] = true;
    render(<PostCalendar />);
    const agenda = await screen.findByTestId("calendar-agenda");
    const heads = agenda.querySelectorAll("header");
    expect(heads).toHaveLength(7);
    expect(heads[0]).toHaveTextContent(/^Wed Sep 16\s*Today/);
    expect(heads[6]).toHaveTextContent("Tue Sep 22");
  });
});

describe("drag to reschedule", () => {
  it("Week: a drop on a day PATCHes the same time on that day", async () => {
    render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");
    drop("p-film", { day: new Date(2026, 8, 20) });
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0][0]).toBe("/api/posts/p-film");
    expect(patchedAt()).toEqual({ scheduledAt: at(20, 12, 30) });
  });

  it("Day: a drop on an hour PATCHes that hour, keeping the minutes", async () => {
    render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");
    fireEvent.click(screen.getByRole("button", { name: "day" }));
    drop("p-film", { day: new Date(2026, 8, 16), hour: 15 });
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patchedAt()).toEqual({ scheduledAt: at(16, 15, 30) });
  });

  it("Month: a drop on a day cell PATCHes, and the card moves there at once", async () => {
    render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");
    fireEvent.click(screen.getByRole("button", { name: "month" }));
    drop("p-film", { day: new Date(2026, 8, 25) });
    // Optimistic: it is already in the new cell (the overlay settles there).
    expect(within(screen.getByTestId("calendar-day-cell-2026-09-25")).getByTestId("calendar-post-p-film")).toBeTruthy();
    await waitFor(() => expect(patchedAt()).toEqual({ scheduledAt: at(25, 12, 30) }));
  });

  it("a refused drop sends nothing: a past day, a non-SCHEDULED post, no target, the same slot", async () => {
    render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");
    drop("p-film", { day: new Date(2026, 8, 10) });
    expect(toast.warning).toHaveBeenCalledWith("Can't reschedule to a past time.");
    // Refused: the card stays home, so the overlay returns to it.
    expect(within(screen.getByTestId("calendar-day-head-2026-09-17").parentElement!).getByTestId("calendar-post-p-film")).toBeTruthy();
    drop("p-live", { day: new Date(2026, 8, 20) });
    drop("p-film", null);
    drop("p-film", { day: new Date(2026, 8, 17) });
    await new Promise((r) => setTimeout(r, 10));
    expect(patches()).toHaveLength(0);
  });

  it("a pointer lifts a SCHEDULED card into the overlay and dims the source; a published one does not lift", async () => {
    render(<PostCalendar />);
    const card = await screen.findByTestId("calendar-post-p-film");
    pickUp(card);
    const lifted = await screen.findByTestId("calendar-drag-overlay-p-film");
    expect(lifted.className).toContain("shadow-lg");
    expect(lifted.className).toContain("rotate-[1.5deg]");
    expect(screen.getByTestId("calendar-post-p-film").className).toContain("opacity-40");
    fireEvent.mouseUp(document);
    await waitFor(() => expect(screen.queryByTestId("calendar-drag-overlay-p-film")).toBeNull());

    pickUp(screen.getByTestId("calendar-post-p-live"));
    expect(screen.queryByTestId("calendar-drag-overlay-p-live")).toBeNull();
    fireEvent.mouseUp(document);
  });

  it("read-only View-as cannot start a drag, and a drop that arrives anyway sends nothing", async () => {
    imp.readOnly = true;
    render(<PostCalendar />);
    const card = await screen.findByTestId("calendar-post-p-film");
    expect(card).toHaveAttribute("data-draggable", "false");
    pickUp(card);
    expect(screen.queryByTestId("calendar-drag-overlay-p-film")).toBeNull();
    fireEvent.mouseUp(document);
    drop("p-film", { day: new Date(2026, 8, 20) });
    await new Promise((r) => setTimeout(r, 10));
    expect(patches()).toHaveLength(0);
  });

  it("prefers-reduced-motion: the lifted card has no tilt or scale", async () => {
    media["(prefers-reduced-motion: reduce)"] = true;
    render(<PostCalendar />);
    pickUp(await screen.findByTestId("calendar-post-p-film"));
    const lifted = await screen.findByTestId("calendar-drag-overlay-p-film");
    expect(lifted.className).toContain("shadow-lg");
    expect(lifted.className).not.toMatch(/rotate-|scale-/);
    fireEvent.mouseUp(document);
  });
});
