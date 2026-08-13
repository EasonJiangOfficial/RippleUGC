// @vitest-environment jsdom
/**
 * PostPlannerTable — the board must SAY when the server's row window truncated
 * it, instead of printing a bare "N posts" that reads as a total.
 *
 * That silence is the deep cause of the 2026-08-02 report: the planner showed
 * "500 posts" (exactly the cap) while the campaign card said 67 scheduled, and
 * the numbers looked like a counting bug rather than a display limit. The route
 * now returns `X-Ripple-Planner-Hidden`; this proves the client renders it, and
 * that a response WITHOUT the header (any older/cached deploy, or a hand-rolled
 * fetch stub) degrades to silence rather than throwing inside the 15s poll.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PLANNER_HIDDEN_HEADER } from "@/lib/planner/window";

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

const POSTS = [
  {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "A caption",
    scheduledAt: "2026-06-20T15:00:00.000Z",
    campaignId: "camp-1",
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    script: null,
    ultraScriptDroppedAt: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
  },
];

const fetchMock = vi.fn();

/** @param hidden header value, or `null` to omit the header entirely. */
function stubFetch(hidden: string | null) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (url.includes("/api/posts")) {
      return {
        ok: true,
        json: async () => POSTS,
        ...(hidden === null
          ? {}
          : { headers: new Headers({ [PLANNER_HIDDEN_HEADER]: hidden }) }),
      } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

async function renderTable() {
  render(<PostPlannerTable onRowClick={() => {}} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("PostPlannerTable — truncated-window notice", () => {
  it("[happy] tells the user how many rows the window could not return", async () => {
    stubFetch("109");
    await renderTable();

    const note = await screen.findByText(/109 older hidden/);
    expect(note).toBeTruthy();
    // Sits alongside the existing count rather than replacing it.
    expect(note.parentElement?.textContent).toContain("1 posts");
  });

  it("[negative] says nothing when the window returned everything", async () => {
    stubFetch("0");
    await renderTable();

    expect(screen.queryByText(/older hidden/)).toBeNull();
  });

  it("[negative] a response with no truncation header renders (and stays silent), never throws", async () => {
    stubFetch(null);
    await renderTable();

    expect(screen.getAllByTestId("planner-row").length).toBe(1);
    expect(screen.queryByText(/older hidden/)).toBeNull();
  });
});
