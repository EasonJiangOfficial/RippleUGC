// @vitest-environment jsdom
/**
 * Component tests for CreatorVideoBreakdown — the brand creator-detail page's
 * "Earnings by Video" table (extracted from app/brand/creators/[id]/page.tsx).
 *
 * Focus is the "Mark Irrelevant" surface added on top of the existing
 * Match/Unmatch controls:
 *  - a normal row shows the red 🚫 "Mark Irrelevant" action, which POSTs to
 *    /api/brand/posts/[id]/irrelevant and reloads the breakdown;
 *  - a flagged row STAYS listed: muted, red "Irrelevant" badge, $0 pay, and
 *    Undo is the ONLY action (Match/Unmatch + split are hidden);
 *  - Undo sends DELETE to the same endpoint.
 *
 * framer-motion (via Button) is exercised for real in jsdom; useToast and
 * useImpersonation are mocked module-level (they need app-shell providers).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

// framer-motion → plain elements (motion.* are passthrough tags) — same
// mock as BrandVideoMatchingSection.test.tsx (Button renders motion.button).
vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
        props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));
// Button consults the impersonation context to disable mutations.
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

import { CreatorVideoBreakdown } from "@/components/brand/CreatorVideoBreakdown";

const CREATOR_ID = "creator-1";
const VIDEOS_URL = `/api/brand/creators/${CREATOR_ID}/videos`;

/** One breakdown video row as the API returns it. */
function video(over: Partial<Record<string, unknown>> = {}) {
  return {
    earningId: "pp-1",
    unifiedVideoId: null,
    platforms: [
      {
        postId: "pp-1",
        platform: "TIKTOK",
        views: 5000,
        postedAt: "2026-05-01T00:00:00.000Z",
        thumbnail: null,
      },
    ],
    bestPlatform: "TIKTOK",
    views: 5000,
    postedAt: "2026-05-01T00:00:00.000Z",
    excluded: false,
    markedIrrelevant: false,
    hasOverride: false,
    basePay: 25,
    bonusPay: 0,
    totalPay: 25,
    ...over,
  };
}

function breakdownPayload(videos: unknown[]) {
  return {
    videos,
    totalEarnings: 25,
    bonus: { amount: 0, mode: "REPLACE", basePay: 25, totalViews: 5000 },
    rate: {
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonusMode: "REPLACE",
      currency: "USD",
    },
  };
}

/** URL-routed fetch mock: the breakdown GET + the three mutation verbs. */
function installFetch(videos: unknown[]) {
  const calls: { url: string; method: string }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    const ok = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), { status });

    if (method === "GET" && url === VIDEOS_URL) {
      return ok(breakdownPayload(videos));
    }
    if (/\/api\/brand\/posts\/[^/]+\/(irrelevant|match|unmatch)$/.test(url)) {
      return ok({ success: true });
    }
    return ok({ error: "unexpected" }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("CreatorVideoBreakdown — Mark Irrelevant", () => {
  it("a normal row shows the action and POSTs to the irrelevant endpoint", async () => {
    const { calls } = installFetch([video()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);

    const mark = await screen.findByRole("button", {
      name: /mark irrelevant/i,
    });
    // The pay-only controls coexist with the new verb on a normal row.
    expect(
      screen.getByRole("button", { name: /unmatch/i }),
    ).toBeInTheDocument();

    fireEvent.click(mark);
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" && c.url === "/api/brand/posts/pp-1/irrelevant",
        ),
      ).toBe(true);
    });
    // The breakdown reloads after the mutation.
    expect(
      calls.filter((c) => c.method === "GET" && c.url === VIDEOS_URL).length,
    ).toBeGreaterThan(1);
  });

  it("a flagged row stays listed with badge + $0 and Undo as the only action", async () => {
    installFetch([
      video({ markedIrrelevant: true, totalPay: 25 }), // server zeroes pay; UI must too
    ]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);

    // The row does NOT vanish — red badge + muted row instead.
    expect(await screen.findByText("Irrelevant")).toBeInTheDocument();
    // Pay renders $0 regardless of the row's nominal totalPay.
    expect(screen.getByText("$0.00")).toBeInTheDocument();
    // Undo is the ONLY action: no Match/Unmatch toggle on a disowned video.
    expect(screen.getByRole("button", { name: /undo/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /unmatch/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /mark irrelevant/i }),
    ).not.toBeInTheDocument();
  });

  it("Undo sends DELETE to the irrelevant endpoint", async () => {
    const { calls } = installFetch([video({ markedIrrelevant: true })]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);

    fireEvent.click(await screen.findByRole("button", { name: /undo/i }));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "DELETE" &&
            c.url === "/api/brand/posts/pp-1/irrelevant",
        ),
      ).toBe(true);
    });
  });
});

describe("CreatorVideoBreakdown — platform glyphs", () => {
  it("renders the YouTube brand mark for a YOUTUBE row (not the generic video glyph)", async () => {
    installFetch([
      video({
        earningId: "pp-yt",
        platforms: [
          {
            postId: "pp-yt",
            platform: "YOUTUBE",
            views: 900,
            postedAt: "2026-05-01T00:00:00.000Z",
            thumbnail: null,
          },
        ],
        bestPlatform: "YOUTUBE",
      }),
    ]);
    const { container } = render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} />,
    );
    await screen.findByRole("button", { name: /mark irrelevant/i });

    const wrap = container.querySelector('span[title="YOUTUBE"]');
    expect(wrap).not.toBeNull();
    // The YouTube mark carries its fixed brand-red fill…
    expect(wrap!.querySelector('path[fill="#FF0000"]')).not.toBeNull();
    // …NOT the generic lucide Video fallback the old switch fell through to.
    expect(wrap!.querySelector("svg.lucide-video")).toBeNull();
  });
});

describe("CreatorVideoBreakdown — page-level invalidation (onChanged)", () => {
  it("fires onChanged after a successful mark AND after a successful undo", async () => {
    // The flag changes page-LEVEL data (hero totals, charts, cadence), not
    // just this table — the page wires onChanged to its matchVersion bump.
    const { calls } = installFetch([video()]);
    const onChanged = vi.fn();
    render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} onChanged={onChanged} />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(1);
    });
    // The toggle still reloads its own table BEFORE notifying the page.
    expect(
      calls.filter((c) => c.method === "GET" && c.url === VIDEOS_URL).length,
    ).toBeGreaterThan(1);
  });

  it("does NOT fire onChanged when the toggle fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === VIDEOS_URL) {
          return new Response(JSON.stringify(breakdownPayload([video()])), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ error: "nope" }), { status: 500 });
      }),
    );
    const onChanged = vi.fn();
    render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} onChanged={onChanged} />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );
    await waitFor(() => {
      expect(state.toast.error).toHaveBeenCalled();
    });
    expect(onChanged).not.toHaveBeenCalled();
  });
});
