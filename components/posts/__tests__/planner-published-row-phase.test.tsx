// @vitest-environment jsdom
/**
 * PostPlannerTable — a PUBLISHED row in Posted can be moved out.
 *
 * Owner, 2026-10-17: "Once a post has gone up move the post to posted status
 * but dont force to be there, if the user tries to move it out that should be
 * allowed".
 *
 * The row's phase pill is live on a published row and sends a phase-only
 * PATCH. The drag path is pinned by source (this table has no dnd-kit render
 * harness, see __tests__/components/planner-flat-rebalance-wiring.test.ts):
 * the drop handler never refuses a move because a post is published.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
        const { initial, animate, exit, transition, whileTap, whileHover, ...rest } = props;
        return React.createElement(tag, { ...rest, ref });
      }));
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

const CAMPAIGNS = [{ id: "camp-1", name: "Main Program", color: "#3366ff", brandId: null, brand: null, dailyVideos: 0, driveWatchFolder: null }];
const POSTS = [{
  id: "p-live", status: "PUBLISHED", creativePhase: "POSTED", publishTransport: "SWELLO", description: "No more hunting",
  scheduledAt: new Date(Date.now() - 24 * 3_600_000).toISOString(), campaignId: "camp-1", video: { id: "v-1", filename: "a.mp4", thumbnailUrl: null },
  targets: [{ id: "t-1", status: "PUBLISHED", connectedAccount: { id: "a-1", platform: "INSTAGRAM", username: "creator1" } }],
  referenceVideoType: null, referenceVideoId: null, referenceVideoSnapshot: null, sortOrder: 1000, filledFromDriveAt: null,
}];

const fetchMock = vi.fn();
const patches: Array<{ url: string; body: unknown }> = [];
beforeEach(() => {
  vi.clearAllMocks();
  patches.length = 0;
  window.localStorage.clear();
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
      patches.push({ url, body: JSON.parse(String(init?.body)) });
      return { ok: true, json: async () => ({}) } as Response;
    }
    if (url.includes("/api/campaigns")) return { ok: true, json: async () => CAMPAIGNS } as Response;
    if (url.includes("/api/posts")) return { ok: true, json: async () => POSTS } as Response;
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe("a published row in Posted", () => {
  it("offers a live phase pill and moves to Feedback with a phase-only PATCH", async () => {
    const user = userEvent.setup();
    render(<PostPlannerTable onRowClick={vi.fn()} />);
    // Posted is collapsed by default ("POSTED (n) ▾ expand"): open it.
    await user.click(await screen.findByRole("button", { name: /posted/i, expanded: false }));
    await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBe(1));

    const trigger = screen.getByTestId("phase-pill").closest("button")!;
    expect(trigger).toHaveAttribute("aria-label", "Change creative phase, currently Posted");
    expect(trigger).not.toBeDisabled();

    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: /Feedback/ }));
    await waitFor(() => expect(patches).toEqual([{ url: "/api/posts/p-live", body: { creativePhase: "FEEDBACK" } }]));
    expect(toast.error).not.toHaveBeenCalled();

    // "dont force to be there": the row LEAVES the Posted section for its date
    // section (yesterday -> Up next), it does not sit under POSTED with a
    // Feedback pill.
    await waitFor(() => expect(document.getElementById("date-section-posted")).toBeNull());
    const upNext = document.getElementById("date-section-content-upNext")!;
    expect(upNext).not.toBeNull();
    expect(upNext.querySelectorAll('[data-testid="planner-row"]').length).toBe(1);
  });
});

describe("the drop handler never locks a published row (source)", () => {
  const src = readFileSync(path.join(process.cwd(), "components", "posts", "PostPlannerTable.tsx"), "utf8");
  const start = src.indexOf("const handleDragEnd = useCallback(");
  // Code only: the handler's comments explain the (absent) lock in words.
  const body = src.slice(start, src.indexOf("const handleRowClick = useCallback(", start)).replace(/^\s*\/\/.*$/gm, "");

  it("reads no publish status or transport while deciding a drop", () => {
    expect(start).toBeGreaterThan(-1);
    expect(body.length).toBeGreaterThan(1000);
    expect(body).not.toMatch(/\.status\b/);
    expect(body).not.toMatch(/PUBLISHED|publishTransport/);
  });

  it("sends the cross-phase move as sortOrder + creativePhase (a label, nothing else)", () => {
    expect(body).toContain("patchSortOrder(draggedId, sortOrder, toPhase)");
  });
});
