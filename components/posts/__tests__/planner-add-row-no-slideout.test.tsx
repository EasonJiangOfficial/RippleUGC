// @vitest-environment jsdom
/**
 * PostPlannerTable — Add row must not open the slideout.
 *
 * Ported from #1284 / origin/main. Owner, 2026-08-10: "when u add a new ropw
 * it shpuldnt trigger the slideout the user should be able to add new roles
 * back to back".
 *
 * On this branch Add row lives in the phase-grouped view (EmptyStatusRow →
 * handleAddToPhase). The row is committed either way; opening the editor on
 * top of it is the regression.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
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

function todayAt(hour: number): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0).toISOString();
}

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

function post(id: string, phase: string) {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: phase,
    description: id === "p-1" ? "Serum routine" : "",
    scheduledAt: todayAt(9),
    campaignId: "camp-1",
    video: id === "p-1" ? { id: "v-1", filename: "a.mp4", thumbnailUrl: null } : null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
  };
}

const draftCalls: Array<Record<string, unknown>> = [];

function stubFetch(draftBody: ReturnType<typeof post>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/posts/ensure-daily")) {
      return { ok: true, json: async () => ({ created: 0 }), text: async () => JSON.stringify({ created: 0 }) } as Response;
    }
    if (url.includes("/api/posts/draft")) {
      draftCalls.push(JSON.parse(String(init?.body ?? "{}")));
      return {
        ok: true,
        status: 201,
        json: async () => draftBody,
        text: async () => JSON.stringify(draftBody),
      } as Response;
    }
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => [post("p-1", "FILMING")], headers: new Headers() } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => "{}" } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  draftCalls.length = 0;
  window.localStorage.clear();
  // Add row is rendered inside the phase-grouped view on this branch.
  window.localStorage.setItem("planner:groupMode", "phase");
});

describe("PostPlannerTable — Add row does not open the slideout", () => {
  it("does NOT open the slideout — adds are meant to be back-to-back", async () => {
    const created = post("real-row-9", "NOT_STARTED");
    stubFetch(created);
    const onRowClick = vi.fn();
    render(<PostPlannerTable onRowClick={onRowClick} />);

    fireEvent.click(await screen.findByTestId("empty-phase-row-NOT_STARTED"));
    await waitFor(() => expect(draftCalls.length).toBe(1));
    await waitFor(() =>
      expect(screen.getAllByTestId("planner-row").length).toBe(2),
    );
    expect(onRowClick).not.toHaveBeenCalled();
  });
});
