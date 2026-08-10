// @vitest-environment jsdom
/**
 * PostPlannerTable — the daily-target ("template") rows still load in.
 *
 * OWNER, 2026-08-09: "I want to make sure template rows still load in when I
 * set the daily posting target on the campaigns right?"
 *
 * The answer is yes, but the MECHANISM changed and nothing pinned the last
 * link in the chain. Setting `Campaign.dailyVideos = N` used to build
 * synthetic client-side rows in this component (`buildPlaceholderRows`); since
 * #441 it does something better — the planner POSTs /api/posts/ensure-daily
 * on load and the server creates N REAL, persisted, empty draft rows for
 * today (see lib/posts/ensure-daily-rows.ts).
 *
 * That server engine is thoroughly tested. The CLIENT CALL that triggers it
 * was not tested at all: delete the fetch in `fetchData` and every existing
 * test stays green while a creator's daily rows silently stop appearing
 * forever. This file is that missing guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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

const TODAY = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();

const CAMPAIGNS = [
  {
    id: "camp-frase",
    name: "Frase",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 3,
    driveWatchFolder: null,
  },
];

/** The three rows ensureDailyRows creates for a dailyVideos = 3 campaign. */
const DAILY_ROWS = [9, 13, 17].map((hour, i) => ({
  id: `daily-${i}`,
  status: "SCHEDULED",
  creativePhase: "NOT_STARTED",
  description: "",
  scheduledAt: todayAt(hour),
  campaignId: "camp-frase",
  video: null,
  targets: [],
  referenceVideoType: null,
  referenceVideoId: null,
  referenceVideoSnapshot: null,
  script: null,
  ultraScriptDroppedAt: null,
  sortOrder: 1000 + i,
  filledFromDriveAt: null,
}));

interface Recorded {
  readonly url: string;
  readonly body: Record<string, unknown> | null;
}

let calls: Recorded[] = [];

function stubFetch(opts: { ensureFails?: boolean } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    });
    if (url.includes("/api/posts/ensure-daily")) {
      if (opts.ensureFails) throw new Error("network down");
      return { ok: true, json: async () => ({ created: 3 }) } as Response;
    }
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => DAILY_ROWS, headers: new Headers() } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  window.localStorage.clear();
});

describe("PostPlannerTable — daily-target rows are still requested on load", () => {
  it("[the whole question] POSTs /api/posts/ensure-daily so the server can fill today's target", async () => {
    stubFetch();
    render(<PostPlannerTable onRowClick={() => {}} />);

    await waitFor(() => {
      expect(calls.some((c) => c.url.includes("/api/posts/ensure-daily"))).toBe(true);
    });
    const ensure = calls.find((c) => c.url.includes("/api/posts/ensure-daily"))!;
    // The server needs BOTH to compute the local-day window; sending only the
    // date would bucket a far-western creator's rows onto the wrong day.
    expect(ensure.body?.today).toBe(TODAY);
    expect(typeof ensure.body?.tzOffsetMinutes).toBe("number");
    expect(ensure.body?.tzOffsetMinutes).toBe(new Date().getTimezoneOffset());
  });

  it("asks BEFORE fetching the posts list, or the new rows would miss this render", async () => {
    stubFetch();
    render(<PostPlannerTable onRowClick={() => {}} />);

    await waitFor(() => {
      expect(calls.some((c) => c.url.includes("/api/campaigns"))).toBe(true);
    });
    const ensureAt = calls.findIndex((c) => c.url.includes("/api/posts/ensure-daily"));
    const postsAt = calls.findIndex(
      (c) => c.url.includes("/api/posts") && !c.url.includes("ensure-daily"),
    );
    expect(ensureAt).toBeGreaterThanOrEqual(0);
    expect(postsAt).toBeGreaterThan(ensureAt);
  });

  it("the three rows a dailyVideos = 3 campaign produces render as normal planner rows", async () => {
    stubFetch();
    render(<PostPlannerTable onRowClick={() => {}} />);

    await waitFor(() => {
      expect(screen.getAllByTestId("planner-row").length).toBe(3);
    });
  });

  it("is asked once per local day, not on every 15s poll", async () => {
    stubFetch();
    render(<PostPlannerTable onRowClick={() => {}} />);

    await waitFor(() => {
      expect(screen.getAllByTestId("planner-row").length).toBe(3);
    });
    // Force a second fetchData through the planner's own refresh event.
    window.dispatchEvent(new Event("ripple:planner-refresh"));
    await waitFor(() => {
      expect(
        calls.filter((c) => c.url.includes("/api/campaigns")).length,
      ).toBeGreaterThan(1);
    });

    expect(
      calls.filter((c) => c.url.includes("/api/posts/ensure-daily")).length,
    ).toBe(1);
  });

  it("[degradation] a failed ensure call never blocks the board from loading", async () => {
    stubFetch({ ensureFails: true });
    render(<PostPlannerTable onRowClick={() => {}} />);

    await waitFor(() => {
      expect(screen.getAllByTestId("planner-row").length).toBe(3);
    });
  });
});
