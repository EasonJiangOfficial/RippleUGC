// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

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

const BASE_POST = {
  status: "SCHEDULED",
  creativePhase: "NOT_STARTED",
  scheduledAt: "2026-07-06T09:00:00.000Z",
  campaignId: "camp-1",
  video: null,
  targets: [],
  referenceVideoType: null,
  referenceVideoId: null,
  referenceVideoSnapshot: null,
  sortOrder: 1000,
  filledFromDriveAt: null,
  ultraScriptDroppedAt: null,
};

const fetchMock = vi.fn();

function installFetch(posts: unknown[]) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => posts } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("planner row format context (P3)", () => {
  it("renders the format name + why-this-works tooltip on a row with a joined trendingFormat", async () => {
    installFetch([
      {
        ...BASE_POST,
        id: "p-format",
        description: "Hot hook",
        trendingFormatId: "fmt-1",
        trendingFormat: { name: "POV Hook", description: "Grabs attention fast." },
      },
    ]);
    render(<PostPlannerTable onRowClick={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("format-context-marker")).toBeTruthy();
    });
    const marker = screen.getByTestId("format-context-marker");
    expect(marker.textContent).toContain("POV Hook");
    expect(marker.getAttribute("title")).toBe("Grabs attention fast.");
  });

  it("falls back to the extracted hook when the format's description is empty", async () => {
    installFetch([
      {
        ...BASE_POST,
        id: "p-format-fallback",
        description: "Caption fallback line",
        script: null,
        trendingFormatId: "fmt-2",
        trendingFormat: { name: "Transformation", description: "" },
      },
    ]);
    render(<PostPlannerTable onRowClick={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("format-context-marker")).toBeTruthy();
    });
    const marker = screen.getByTestId("format-context-marker");
    expect(marker.textContent).toContain("Transformation");
    expect(marker.getAttribute("title")).toBe("Caption fallback line");
  });

  it("renders NOTHING (no marker at all) for a row with no trendingFormatId — byte-identical to today", async () => {
    installFetch([
      {
        ...BASE_POST,
        id: "p-no-format",
        description: "Normal post",
        trendingFormatId: null,
        trendingFormat: null,
      },
    ]);
    render(<PostPlannerTable onRowClick={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("planner-row")).toBeTruthy();
    });
    expect(screen.queryByTestId("format-context-marker")).toBeNull();
  });

  it("renders NOTHING when trendingFormatId is set but the server didn't join a format (deleted/unpublished)", async () => {
    installFetch([
      {
        ...BASE_POST,
        id: "p-orphan-format",
        description: "Orphaned format id",
        trendingFormatId: "fmt-deleted",
        trendingFormat: null,
      },
    ]);
    render(<PostPlannerTable onRowClick={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("planner-row")).toBeTruthy();
    });
    expect(screen.queryByTestId("format-context-marker")).toBeNull();
  });
});
