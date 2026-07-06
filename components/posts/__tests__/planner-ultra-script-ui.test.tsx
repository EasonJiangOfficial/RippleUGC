// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { SCRIPT_TO_FILM_LABEL } from "@/lib/planner/ultra-script";

const { toastMock } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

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
  { id: "camp-1", name: "Ultra Campaign", color: "#4f46e5", brandId: null, brand: null, dailyVideos: 2, driveWatchFolder: null },
];

const POSTS = [
  {
    id: "p-ultra",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "Hot hook from inspiration",
    scheduledAt: "2026-07-06T09:00:00.000Z",
    campaignId: "camp-1",
    video: null,
    targets: [],
    referenceVideoType: "PUBLIC_CREATOR_VIDEO",
    referenceVideoId: "vid-ref",
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
    ultraScriptDroppedAt: "2026-07-06T07:00:00.000Z",
  },
];

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => POSTS } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe("ultra script-drop marker", () => {
  it("renders Script to film on ultraScriptDroppedAt rows", async () => {
    render(<PostPlannerTable onRowClick={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByTestId("ultra-script-marker")).toBeTruthy();
    });
    expect(screen.getByTestId("ultra-script-marker").textContent).toContain(
      SCRIPT_TO_FILM_LABEL,
    );
  });
});
