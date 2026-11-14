// @vitest-environment jsdom
/**
 * PlannerStatusStrip — the compact "videos in each status" row above the
 * planner toolbar (owner, 2026-11-14: *"there should be stuff about like
 * videos in each status, some graphical representation of that"*).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";
import { PlannerStatusStrip } from "@/components/posts/PlannerStatusStrip";
import { PHASE_ORDER } from "@/lib/planner/creative-phase";
import { notifyPlannerPhaseChanged } from "@/lib/planner/refresh";

const COUNTS = { NOT_STARTED: 5, FILMING: 3, EDITING: 0, FEEDBACK: 2, ERROR: 1, POSTED: 4 };

let response: { ok: boolean; body: unknown } = { ok: true, body: { counts: COUNTS, total: 15 } };
const fetchMock = vi.fn(async (_url: RequestInfo | URL) => ({
  ok: response.ok,
  status: response.ok ? 200 : 500,
  json: async () => response.body,
}));

beforeEach(() => {
  fetchMock.mockClear();
  response = { ok: true, body: { counts: COUNTS, total: 15 } };
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function renderStrip(props: Partial<Parameters<typeof PlannerStatusStrip>[0]> = {}) {
  const onPhaseClick = vi.fn();
  const utils = render(
    <PlannerStatusStrip focusPhase={null} onPhaseClick={onPhaseClick} {...props} />,
  );
  return { ...utils, onPhaseClick };
}

describe("PlannerStatusStrip", () => {
  it("reads GET /api/dashboard/pipeline", async () => {
    renderStrip();
    await screen.findByTestId("planner-status-strip");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/dashboard/pipeline");
  });

  it("shows a skeleton while loading", () => {
    fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    renderStrip();
    expect(screen.getByTestId("planner-status-strip-loading")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByTestId("planner-status-strip")).toBeNull();
  });

  it("renders one button per status, in phase order, with label and count", async () => {
    renderStrip();
    await screen.findByTestId("planner-status-strip");
    const buttons = PHASE_ORDER.map((p) => screen.getByTestId(`planner-status-${p}`));
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Not started5",
      "Filming3",
      "Editing0",
      "Feedback2",
      "Publish error1",
      "Posted4",
    ]);
  });

  it("draws one bar segment per non-empty status, each with a title and an aria label carrying its count", async () => {
    renderStrip();
    await screen.findByTestId("planner-status-strip");
    const segments = screen.getAllByRole("img");
    expect(segments.map((s) => s.getAttribute("data-phase"))).toEqual([
      "NOT_STARTED",
      "FILMING",
      "FEEDBACK",
      "ERROR",
      "POSTED",
    ]);
    expect(screen.getByRole("img", { name: "Filming: 3" })).toHaveAttribute("title", "Filming: 3");
  });

  it("mutes a zero-count status and makes it unclickable", async () => {
    const { onPhaseClick } = renderStrip();
    await screen.findByTestId("planner-status-strip");
    const editing = screen.getByTestId("planner-status-EDITING");
    expect(editing).toBeDisabled();
    fireEvent.click(editing);
    expect(onPhaseClick).not.toHaveBeenCalled();
  });

  it("a click reports the phase to the page", async () => {
    const { onPhaseClick } = renderStrip();
    await screen.findByTestId("planner-status-strip");
    fireEvent.click(screen.getByTestId("planner-status-FILMING"));
    expect(onPhaseClick).toHaveBeenCalledWith("FILMING");
  });

  it("marks the focused status as pressed, and dims the other bar segments", async () => {
    renderStrip({ focusPhase: "FEEDBACK" });
    await screen.findByTestId("planner-status-strip");
    expect(screen.getByTestId("planner-status-FEEDBACK")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("planner-status-FILMING")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("img", { name: "Feedback: 2" }).className).not.toContain("opacity-20");
    expect(screen.getByRole("img", { name: "Filming: 3" }).className).toContain("opacity-20");
  });

  it("keeps a focused status clickable even at zero, so it can be cleared", async () => {
    const { onPhaseClick } = renderStrip({ focusPhase: "EDITING" });
    await screen.findByTestId("planner-status-strip");
    const editing = screen.getByTestId("planner-status-EDITING");
    expect(editing).not.toBeDisabled();
    fireEvent.click(editing);
    expect(onPhaseClick).toHaveBeenCalledWith("EDITING");
  });

  it("hides on error — a summary, never a blocker", async () => {
    response = { ok: false, body: { error: "boom" } };
    const { container } = renderStrip();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("hides on a malformed payload", async () => {
    response = { ok: true, body: { nope: true } };
    const { container } = renderStrip();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("hides when there are no videos", async () => {
    response = { ok: true, body: { counts: { ...COUNTS, NOT_STARTED: 0, FILMING: 0, FEEDBACK: 0, ERROR: 0, POSTED: 0 }, total: 0 } };
    const { container } = renderStrip();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("refetches when the page's refresh key moves, without dropping back to the skeleton", async () => {
    const { rerender, onPhaseClick } = renderStrip({ refreshKey: 0 });
    await screen.findByTestId("planner-status-strip");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    response = { ok: true, body: { counts: { ...COUNTS, FILMING: 7 }, total: 19 } };
    rerender(<PlannerStatusStrip refreshKey={1} focusPhase={null} onPhaseClick={onPhaseClick} />);
    expect(screen.queryByTestId("planner-status-strip-loading")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("planner-status-FILMING").textContent).toBe("Filming7"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("PlannerStatusStrip · a phase change on the page (M2)", () => {
  it("re-reads the counts after a phase-changed event, debounced: three quick moves make ONE request", async () => {
    renderStrip({ refreshKey: 0 });
    await screen.findByTestId("planner-status-strip");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    try {
      response = { ok: true, body: { counts: { ...COUNTS, FILMING: 0, EDITING: 3 }, total: 15 } };
      act(() => {
        notifyPlannerPhaseChanged();
        notifyPlannerPhaseChanged();
      });
      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      act(() => notifyPlannerPhaseChanged());
      await act(async () => {
        vi.advanceTimersByTime(299);
      });
      // Still inside the window of the LAST move: nothing yet.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(screen.getByTestId("planner-status-EDITING").textContent).toBe("Editing3"));
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/dashboard/pipeline");
  });

  it("stops listening when unmounted", async () => {
    const { unmount } = renderStrip();
    await screen.findByTestId("planner-status-strip");
    unmount();
    vi.useFakeTimers();
    try {
      notifyPlannerPhaseChanged();
      vi.advanceTimersByTime(1000);
    } finally {
      vi.useRealTimers();
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
