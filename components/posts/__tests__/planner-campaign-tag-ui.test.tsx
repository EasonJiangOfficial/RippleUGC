// @vitest-environment jsdom
/**
 * PostPlannerTable — campaign name tag on planner rows.
 *
 * Owner, 2026-08-12: "for the planner rows on prod rn put back the tag of
 * what campaign the vid belongs to". Before this, the ONLY thing on a row
 * identifying its campaign was a 3px coloured left border — a board with
 * several campaigns showed nothing but coloured stripes. This renders the
 * campaign NAME on the row, resolved from the same `campaigns` lookup
 * `campaignColorFor` already uses (no second source of truth, no new fetch).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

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

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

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
    id: "camp-alpha",
    name: "Summer Launch",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "Planned post",
    scheduledAt: "2026-06-20T15:00:00.000Z",
    campaignId: "camp-alpha",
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
  makePost({ id: "p-with-campaign", campaignId: "camp-alpha", description: "Has a campaign", sortOrder: 2000 }),
  makePost({ id: "p-no-campaign", campaignId: null, description: "No campaign", sortOrder: 1000 }),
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

async function renderTable() {
  render(<PostPlannerTable onRowClick={vi.fn()} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("planner row campaign tag", () => {
  it("renders the campaign name on a row that has a campaign", async () => {
    await renderTable();
    const tags = screen.getAllByTestId("planner-row-campaign-tag");
    expect(tags.length).toBeGreaterThan(0);
    expect(tags.some((el) => el.textContent?.includes("Summer Launch"))).toBe(true);
  });

  it("renders nothing — no empty or 'undefined' chip — for a row with no campaign", async () => {
    await renderTable();
    const row = screen.getByText("No campaign").closest('[data-testid="planner-row"]');
    expect(row).not.toBeNull();
    // No campaign tag chip on this specific row.
    expect(row!.querySelector('[data-testid="planner-row-campaign-tag"]')).toBeNull();
    // And never a literal "undefined" leaking into the row's text anywhere.
    expect(row!.textContent).not.toContain("undefined");
  });
});
