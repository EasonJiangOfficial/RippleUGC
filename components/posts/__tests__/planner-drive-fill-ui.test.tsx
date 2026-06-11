// @vitest-environment jsdom
/**
 * PostPlannerTable — "Drive fills your plan" row UI.
 *
 *   - Videoless planned rows show the "Awaiting video" chip.
 *   - With an ACTIVE DriveWatchFolder on the row's campaign, the chip's
 *     tooltip reads "Fills automatically from your Drive folder"; without
 *     one it falls back to the manual hint.
 *   - Rows the worker filled (filledFromDriveAt set) show the small
 *     "Filled from Drive" marker.
 *   - The manual "Attach video" action opens the existing slideout flow
 *     for that row (onRowClick with the row's campaign/date/post id).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import {
  AWAITING_VIDEO_LABEL,
  ATTACH_VIDEO_LABEL,
  FILLED_FROM_DRIVE_LABEL,
  DRIVE_FILL_HINT,
  MANUAL_FILL_HINT,
} from "@/lib/planner/drive-fill";

// ─── Mock surface ────────────────────────────────────────────────────────────

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

// framer-motion → plain elements. Passthroughs are CACHED per tag so
// re-renders don't remount the subtree (project memory: uncached Proxy mocks
// remount per render).
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            ...rest
          } = props;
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

// Heavy row cells not under test.
vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({
  ReferenceVideoCell: () => null,
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

const CAMPAIGNS = [
  {
    id: "camp-drive",
    name: "Drive Campaign",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: { isActive: true },
  },
  {
    id: "camp-manual",
    name: "Manual Campaign",
    color: "#ff6633",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "p-await-drive",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "Planned post",
    scheduledAt: "2026-06-20T15:00:00.000Z",
    campaignId: "camp-drive",
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
    ...overrides,
  };
}

const POSTS = [
  makePost({ id: "p-await-drive", campaignId: "camp-drive", sortOrder: 3000 }),
  makePost({
    id: "p-await-manual",
    campaignId: "camp-manual",
    description: "Manual planned post",
    sortOrder: 2000,
  }),
  makePost({
    id: "p-filled",
    campaignId: "camp-drive",
    description: "Filled post",
    video: { id: "vid-1", filename: "clip.mp4", thumbnailUrl: null },
    filledFromDriveAt: "2026-06-14T12:00:00.000Z",
    sortOrder: 1000,
  }),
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

async function renderTable(onRowClick = vi.fn()) {
  render(<PostPlannerTable onRowClick={onRowClick} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
  return onRowClick;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("awaiting-video chip", () => {
  it("renders for every videoless planned row, not for filled rows", async () => {
    await renderTable();
    const chips = screen.getAllByTestId("awaiting-video-chip");
    expect(chips).toHaveLength(2);
    for (const chip of chips) {
      expect(chip.textContent).toContain(AWAITING_VIDEO_LABEL);
    }
  });

  it("uses the Drive auto-fill hint when the campaign has an active watch folder", async () => {
    await renderTable();
    const chips = screen.getAllByTestId("awaiting-video-chip");
    const titles = chips.map((c) => c.getAttribute("title"));
    expect(titles).toContain(DRIVE_FILL_HINT);
    expect(titles).toContain(MANUAL_FILL_HINT);
  });
});

describe("filled-from-Drive marker", () => {
  it("renders only on rows the Drive ingest filled", async () => {
    await renderTable();
    const markers = screen.getAllByTestId("filled-from-drive-marker");
    expect(markers).toHaveLength(1);
    expect(markers[0].textContent).toContain(FILLED_FROM_DRIVE_LABEL);
  });
});

describe("manual attach action", () => {
  it("shows an Attach video action on awaiting rows only", async () => {
    await renderTable();
    expect(screen.getAllByText(ATTACH_VIDEO_LABEL)).toHaveLength(2);
  });

  it("opens the existing slideout flow for the clicked row", async () => {
    const onRowClick = await renderTable();
    const buttons = screen.getAllByText(ATTACH_VIDEO_LABEL);
    fireEvent.click(buttons[0]);
    expect(onRowClick).toHaveBeenCalledTimes(1);
    const [campaignId, date, postId] = onRowClick.mock.calls[0];
    expect(["camp-drive", "camp-manual"]).toContain(campaignId);
    expect(typeof date).toBe("string");
    expect(["p-await-drive", "p-await-manual"]).toContain(postId);
  });
});
