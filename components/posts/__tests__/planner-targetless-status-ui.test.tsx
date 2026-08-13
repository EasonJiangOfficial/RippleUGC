// @vitest-environment jsdom
/**
 * PostPlannerTable — owner 2026-08-03 (raised twice): "there shouldn't be
 * this incomplete thing... on the rows". Task #129 originally added an
 * "Incomplete" pill here for a targetless SCHEDULED row (one that can never
 * reach the publish path — worker/index.ts's `targets.length > 0`
 * precondition; see lib/posts/recover-scheduled.ts). That row-level marker
 * is now REMOVED per the owner's explicit ask. This pins that removal: no
 * row — broken, mid-pipeline, or healthy — ever renders the marker again.
 * The underlying predicate (lib/posts/targetless-status.ts) is untouched and
 * still backs the server-side alert sweep; only the visual marker is gone.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { TARGETLESS_INCOMPLETE_LABEL } from "@/lib/posts/targetless-status";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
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

const CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Main Program",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "p-base",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "A caption",
    scheduledAt: "2026-06-20T15:00:00.000Z",
    campaignId: null,
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    script: null,
    ultraScriptDroppedAt: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
    ...overrides,
  };
}

const POSTS = [
  // Production-incident shape: a FINISHED video, zero targets, no marker —
  // genuinely broken, will never publish on its own.
  makePost({
    id: "p-broken",
    description: "Finished video, no destination account",
    video: { id: "vid-1", filename: "clip.mp4", thumbnailUrl: null },
    targets: [],
    sortOrder: 3000,
  }),
  // Genuinely mid-pipeline: videoless AND targetless, but campaignId set —
  // exactly lib/posts/ensure-daily-rows.ts's daily planner-grid slot shape.
  makePost({
    id: "p-midpipeline",
    description: "",
    campaignId: "camp-1",
    video: null,
    targets: [],
    sortOrder: 2000,
  }),
  // Healthy: a target is attached.
  makePost({
    id: "p-healthy",
    description: "Ready to go",
    video: { id: "vid-2", filename: "clip2.mp4", thumbnailUrl: null },
    targets: [{ viewCount: null, connectedAccount: { platform: "TIKTOK" } }],
    sortOrder: 1000,
  }),
];

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) return { ok: true, json: async () => CAMPAIGNS } as Response;
    if (url.includes("/api/posts")) return { ok: true, json: async () => POSTS } as Response;
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function renderTable() {
  render(<PostPlannerTable onRowClick={() => {}} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
}

describe("targetless row display — Incomplete pill removed from rows (owner 2026-08-03)", () => {
  it("never renders an Incomplete marker on the broken (targetless, video-bearing) row", async () => {
    await renderTable();
    expect(screen.queryAllByTestId("targetless-incomplete-marker")).toHaveLength(0);
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
  });

  it("never renders it on a genuinely mid-pipeline row (videoless + live campaign) either", async () => {
    await renderTable();
    const rows = screen.getAllByTestId("planner-row");
    // No row at all — broken or mid-pipeline — carries the marker anymore.
    expect(rows.every((r) => r.querySelector('[data-testid="targetless-incomplete-marker"]') === null)).toBe(true);
  });

  it("shows no Incomplete marker on the healthy row either", async () => {
    await renderTable();
    const rows = screen.getAllByTestId("planner-row");
    const healthyRow = rows.find((r) => r.textContent?.includes("Ready to go"));
    expect(healthyRow).toBeTruthy();
    expect(
      healthyRow!.querySelector('[data-testid="targetless-incomplete-marker"]'),
    ).toBeNull();
  });
});
