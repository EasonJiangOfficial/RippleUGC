// @vitest-environment jsdom
/**
 * PlannerViewerBoard (VA / editor) — the same deal-group reorder + collapse
 * the creator planner has, persisted per viewer. No session provider here, so
 * the scope is `anon`: the hook must not crash the board without one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";

vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));

const camp = (id: string, name: string) => ({ id, name, color: "#3366ff", brandId: null, brand: null });
const post = (id: string, campaignId: string, creativePhase: string) => ({
  id,
  status: "SCHEDULED",
  creativePhase,
  description: `${campaignId} ${creativePhase}`,
  scheduledAt: "2026-11-03T09:00:00.000Z",
  campaignId,
  sortOrder: 1,
  editorState: "NOT_STARTED",
  video: null,
  referenceVideoType: null,
  referenceVideoId: null,
  referenceVideoSnapshot: null,
  targets: [],
});
const PAYLOAD = {
  campaigns: [camp("c-alpha", "Alpha"), camp("c-bravo", "Bravo")],
  posts: [
    post("p1", "c-alpha", "EDITING"),
    post("p2", "c-bravo", "EDITING"),
    post("p3", "c-alpha", "FEEDBACK"),
    post("p4", "c-bravo", "FEEDBACK"),
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => PAYLOAD }) as Response);
  vi.stubGlobal("fetch", fetchMock);
});

const groups = () => screen.getAllByTestId("viewer-deal-group");
const labels = (els: HTMLElement[]) =>
  els.map((el) => (el.textContent ?? "").match(/alpha|bravo/i)?.[0]?.toLowerCase());

async function renderBoard() {
  const utils = render(<PlannerViewerBoard dataEndpoint="/api/va/planner" viewerRole="VA" />);
  await waitFor(() => expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(4));
  return utils;
}

describe("PlannerViewerBoard deal groups", () => {
  it("keyboard reorder applies in every phase, persists, and sends nothing", async () => {
    const first = await renderBoard();
    expect(labels(groups())).toEqual(["alpha", "bravo", "alpha", "bravo"]);
    const calls = fetchMock.mock.calls.length;
    fireEvent.keyDown(within(groups()[1]).getByTestId("deal-group-grip"), { key: "ArrowUp" });
    expect(labels(groups())).toEqual(["bravo", "alpha", "bravo", "alpha"]);
    expect(fetchMock.mock.calls.length).toBe(calls);
    expect(JSON.parse(window.localStorage.getItem("planner-deal-order-v1:anon")!)).toEqual([
      "c-bravo",
      "c-alpha",
    ]);
    first.unmount();
    await renderBoard();
    expect(labels(groups())).toEqual(["bravo", "alpha", "bravo", "alpha"]);
  });

  it("collapsing a deal group and a phase persists across a remount", async () => {
    const first = await renderBoard();
    fireEvent.click(within(groups()[0]).getByRole("button", { expanded: true }));
    expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(3);
    fireEvent.click(document.getElementById("viewer-phase-FEEDBACK")!);
    expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(1);
    first.unmount();

    render(<PlannerViewerBoard dataEndpoint="/api/va/planner" viewerRole="VA" />);
    await waitFor(() => expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(1));
    expect(document.getElementById("viewer-phase-FEEDBACK")!.getAttribute("aria-expanded")).toBe("false");
    expect(new Set(JSON.parse(window.localStorage.getItem("planner-viewer-collapsed-v1:anon")!))).toEqual(
      new Set(["brand:EDITING:c-alpha", "phase:FEEDBACK"]),
    );
  });
});
