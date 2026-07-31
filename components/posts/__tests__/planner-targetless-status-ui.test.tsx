// @vitest-environment jsdom
/**
 * PostPlannerTable — task #129: a targetless SCHEDULED row must not silently
 * pretend it can publish. The planner grid never showed the raw `status`
 * text at all (only the creativePhase pill + a bare "-" in the platforms
 * column for zero targets), so a targetless draft that will NEVER reach the
 * publish path (worker/index.ts's `targets.length > 0` precondition; see
 * lib/posts/recover-scheduled.ts) gave the creator no visible reason and no
 * obvious fix. This proves the grid now surfaces an actionable "Incomplete"
 * marker for a genuinely broken row, while a legitimately mid-pipeline row
 * (videoless + an active-production marker — lib/posts/ensure-daily-rows.ts's
 * daily planner-grid slot) is NOT mislabeled.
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

describe("targetless row display (task #129)", () => {
  it("marks a targetless, video-bearing row as Incomplete with a visible reason", async () => {
    await renderTable();
    const markers = screen.getAllByTestId("targetless-incomplete-marker");
    expect(markers).toHaveLength(1);
    expect(markers[0].textContent).toContain(TARGETLESS_INCOMPLETE_LABEL);
    expect(markers[0].getAttribute("title")?.toLowerCase()).toContain("account");
  });

  it("does NOT mark a genuinely mid-pipeline row (videoless + live campaign) as Incomplete", async () => {
    await renderTable();
    const markers = screen.getAllByTestId("targetless-incomplete-marker");
    // Only the one broken row above should be marked, never the mid-pipeline one.
    expect(markers).toHaveLength(1);
  });

  it("shows no Incomplete marker at all once a target is attached", async () => {
    await renderTable();
    const rows = screen.getAllByTestId("planner-row");
    // The healthy row (p-healthy, has a target) renders with no marker.
    const healthyRow = rows.find((r) => r.textContent?.includes("Ready to go"));
    expect(healthyRow).toBeTruthy();
    expect(
      healthyRow!.querySelector('[data-testid="targetless-incomplete-marker"]'),
    ).toBeNull();
  });
});
