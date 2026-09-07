// @vitest-environment jsdom
/**
 * PostPlannerTable — the BOOSTED mark on planner rows.
 *
 * Owner, 2026-08-14: "in the planning and posting flow and even the planner
 * rows, the boosted ones should look different like it should have stars or
 * soemthing". This covers the planner-rows leg (components/posts/BoostedMark.tsx
 * carries the design-spec justification for the treatment chosen); the
 * composer's campaign picker — the planning AND posting flow, since both
 * paths share it — is covered separately in
 * components/posts/composer/__tests__/campaign-step-boosted-mark.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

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

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({
  ReferenceVideoCell: () => null,
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

const CAMPAIGNS = [
  {
    id: "camp-boosted",
    name: "Boosted Deal",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "BOOSTED",
  },
  {
    id: "camp-normal",
    name: "Normal Deal",
    color: "#ff6633",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "NORMAL",
  },
];

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "Planned post",
    scheduledAt: "2026-06-20T15:00:00.000Z",
    campaignId: "camp-boosted",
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
  // ⚠️ ALL FOUR COMBINATIONS, because the bug was that two of them collapsed.
  // The deal only GATES the rail; the ROW chooses it (`stampPremiumRail`), so
  // "boosted deal" and "boosted post" are two different questions and the
  // badge answers the second one.
  makePost({ id: "p-boosted", campaignId: "camp-boosted", description: "On the boosted deal", sortOrder: 6000 }),
  makePost({ id: "p-boosted-true", campaignId: "camp-boosted", premiumRail: true, description: "Boosted deal, rail chosen", sortOrder: 5000 }),
  makePost({ id: "p-boosted-null", campaignId: "camp-boosted", premiumRail: null, description: "Boosted deal, no choice made", sortOrder: 4000 }),
  makePost({ id: "p-boosted-off", campaignId: "camp-boosted", premiumRail: false, description: "Boosted deal, normal post", sortOrder: 3000 }),
  makePost({ id: "p-normal", campaignId: "camp-normal", description: "On the normal deal", sortOrder: 2000 }),
  makePost({ id: "p-normal-true", campaignId: "camp-normal", premiumRail: true, description: "Normal deal, stray rail flag", sortOrder: 1000 }),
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

describe("planner row boosted mark", () => {
  it("renders the boosted mark on a row whose campaign is BOOSTED", async () => {
    await renderTable();
    const row = screen.getByText("On the boosted deal").closest('[data-testid="planner-row"]');
    expect(row).not.toBeNull();
    const mark = row!.querySelector('[data-testid="boosted-mark"]');
    expect(mark).not.toBeNull();
    // NOT colour-only — a label is present, not just a coloured dot.
    expect(mark!.textContent).toMatch(/boosted/i);
  });

  it("does NOT render the boosted mark on a row whose campaign is NORMAL", async () => {
    await renderTable();
    const row = screen.getByText("On the normal deal").closest('[data-testid="planner-row"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector('[data-testid="boosted-mark"]')).toBeNull();
  });
});

describe("the badge follows the ROW's rail, not the deal's fulfilment", () => {
  // ⛳ THE DEFECT THIS PINS: the row passed `campaignBoostedFor(campaignId)`,
  // so every row on a boosted deal wore the pill. A normal post then showed a
  // BOOSTED badge next to a LIVE delete X, which read as the boosted delete
  // freeze being broken. The badge was the thing lying, not the lock.
  const mark = (label: string) =>
    screen
      .getByText(label)
      .closest('[data-testid="planner-row"]')!
      .querySelector('[data-testid="boosted-mark"]');

  it("boosted deal + premiumRail true: badge", async () => {
    await renderTable();
    expect(mark("Boosted deal, rail chosen")).not.toBeNull();
  });

  it("boosted deal + premiumRail null: badge, because absent follows the deal", async () => {
    await renderTable();
    expect(mark("Boosted deal, no choice made")).not.toBeNull();
  });

  it("boosted deal + premiumRail false: NO badge", async () => {
    await renderTable();
    expect(mark("Boosted deal, normal post")).toBeNull();
  });

  it("normal deal: no badge, whatever the row stored", async () => {
    await renderTable();
    expect(mark("On the normal deal")).toBeNull();
    // A stray `true` on a NORMAL deal is never boosted — the same asymmetry
    // `stampPremiumRail` enforces server-side so a bad flag cannot be stamped.
    expect(mark("Normal deal, stray rail flag")).toBeNull();
  });
});
