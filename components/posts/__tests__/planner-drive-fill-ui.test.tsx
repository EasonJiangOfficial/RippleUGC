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
 *   - The manual "Attach video" action is NO LONGER on the row (owner
 *     2026-08-02) — it moved into the slide-out, which the row click opens.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import {
  ATTACH_VIDEO_LABEL,
  FILLED_FROM_DRIVE_LABEL,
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
  it("is no longer rendered — the status column was removed from creator rows", async () => {
    // Owner decision (2026-07-07): creators don't need the internal status
    // chip ("Awaiting video" / "Pending approval") or the Views column; the
    // planner shows Name/Phase/Platforms/Reference/Date only. As of
    // 2026-08-02 the row carries no attach affordance either — the slide-out
    // owns it (see the "manual attach action" block below).
    await renderTable();
    expect(screen.queryAllByTestId("awaiting-video-chip")).toHaveLength(0);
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
  // Owner 2026-08-02: "attach video shouldn't be on the row". The affordance
  // did not disappear — it MOVED into the slide-out (the "No video attached
  // yet" card, covered by planner-slideout-attach-video.test.tsx). This is the
  // old assertion inverted, deliberately kept rather than deleted so the
  // removal is a stated behaviour rather than a silent gap.
  it("no longer renders an Attach video link on the row", async () => {
    await renderTable();
    expect(screen.queryAllByText(ATTACH_VIDEO_LABEL)).toHaveLength(0);
  });

  it("still opens the slideout for an awaiting row — the row itself is the target", async () => {
    const onRowClick = await renderTable();
    // The row's title button is the surviving entry point (D8: the row is one
    // click-target), and it is what the slide-out's attach card hangs off.
    fireEvent.click(screen.getByText("Planned post"));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    const [campaignId, date, postId] = onRowClick.mock.calls[0];
    expect(campaignId).toBe("camp-drive");
    expect(typeof date).toBe("string");
    expect(postId).toBe("p-await-drive");
  });
});
