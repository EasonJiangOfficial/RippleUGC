// @vitest-environment jsdom
/**
 * The operator's resolve, end to end through the System Health feed.
 *
 * THE FAILURE THIS EXISTS FOR: a resolve that the server REFUSES must put the
 * row back. `handleResolve` writes the optimistic overlay before the POST so
 * the row flips on click even inside an expanded group (whose member rows
 * `load()` never touches); if the POST comes back non-2xx — a 403 for a scoped
 * admin whose `page:system-health` grant was revoked, a 404, a 500 — the entry
 * is removed again and the row is actionable once more. An error board that
 * shows a close which never happened is worse than one that shows nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";

// ⚠️ MEMOISED PER TAG, ON PURPOSE. A Proxy that builds a fresh component
// function on every `motion.div` access hands React a NEW element type on each
// render, which unmounts and remounts the whole subtree — the group card would
// lose its member rows and refetch them several times per interaction, and the
// counts asserted below would be measuring the mock, not the component.
vi.mock("framer-motion", () => {
  const cache = new Map<string, (props: Record<string, unknown>) => ReactNode>();
  return {
    motion: new Proxy({} as Record<string, unknown>, {
      get: (_target, tag) => {
        const key = String(tag);
        if (!cache.has(key)) {
          cache.set(key, (props: Record<string, unknown>) => {
            const {
              children,
              initial: _i,
              animate: _a,
              exit: _e,
              transition: _t,
              layoutId: _l,
              ...rest
            } = props;
            return createElement(key, rest, children as ReactNode);
          });
        }
        return cache.get(key);
      },
    }),
  };
});

vi.mock("recharts", () => {
  const Box = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  const Nothing = () => null;
  return {
    ResponsiveContainer: Box,
    AreaChart: Box,
    BarChart: Box,
    Area: Nothing,
    Bar: Nothing,
    XAxis: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    Tooltip: Nothing,
  };
});

// Sibling admin surfaces mounted by this tab — out of scope here.
vi.mock("../AdminFeedbackTab", () => ({ default: () => null }));
vi.mock("../AdminDebugArchive", () => ({ default: () => null }));

import AdminSystemHealthTab from "@/app/admin/components/AdminSystemHealthTab";

const GROUP = {
  key: "worker/scrape-creator/SCRAPE_FAILED",
  source: "worker/scrape-creator",
  code: "SCRAPE_FAILED",
  severity: "ERROR",
  alertCount: 1,
  occurrenceCount: 888,
  openCount: 1,
  firstSeenAt: "2026-09-01T00:00:00.000Z",
  lastSeenAt: "2026-09-10T11:00:00.000Z",
};

const MEMBER = {
  id: "a1",
  severity: "ERROR",
  source: "worker/scrape-creator",
  code: "SCRAPE_FAILED",
  message: "Creator scrape failed",
  context: {},
  contextTruncated: false,
  fingerprint: "fp-1",
  occurrenceCount: 12,
  firstSeenAt: "2026-09-01T00:00:00.000Z",
  lastSeenAt: "2026-09-10T11:00:00.000Z",
  recentOccurrences: [],
  resolvedAt: null,
  resolvedBy: null,
  reopenCount: 0,
  entityType: null,
  entityId: null,
};

/** Records what the resolve POST answered so each test can steer it. */
let resolveResponse: { ok: boolean; status: number };

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
      if (url.includes("/resolve")) {
        return { ...resolveResponse, json: async () => ({ alreadyResolved: false }) };
      }
      if (url.includes("/summary")) {
        return json({
          open: { info: 0, warn: 0, error: 1, critical: 0 },
          new24h: 1,
          resolved24h: 0,
          openCritical: 0,
          openError: 1,
          openWarn: 0,
          anomalies: [],
          activeAnomalyCount: 0,
          activeOutageCount: 0,
        });
      }
      if (url.includes("/aggregate")) {
        return json({ window: "24h", since: "", bySource: [], byType: [] });
      }
      if (url.includes("/rates")) {
        return json({ window: "24h", hours: [], series: [], byFingerprint: {} });
      }
      if (url.includes("group=1")) {
        return json({ groups: [GROUP], total: 1, limit: 50, offset: 0 });
      }
      // Ungrouped member fetch for the expanded group.
      return json({ rows: [MEMBER], total: 1, limit: 200, offset: 0 });
    }),
  );
}

/** Drive the feed down to the member row's expanded body, where Resolve lives. */
async function openTheAlert(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  // Let the Overview settle first — its loading state swaps out the subtree,
  // and a tab node captured before that is stale by the time it is clicked.
  await screen.findByText(/Windowed error observability/);
  await user.click(screen.getByRole("tab", { name: /Feed/i }));
  await user.click(await screen.findByText("SCRAPE_FAILED"));
  await user.click(await screen.findByText("Creator scrape failed"));
}

beforeEach(() => {
  vi.restoreAllMocks();
  resolveResponse = { ok: true, status: 200 };
  installFetch();
});

describe("System Health feed — resolving an alert", () => {
  it("flips the row to resolved on click, without waiting for a refetch", async () => {
    const user = userEvent.setup();
    render(<AdminSystemHealthTab />);
    await openTheAlert(user);

    await user.click(await screen.findByRole("button", { name: /Resolve/i }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Resolve/i })).not.toBeInTheDocument(),
    );
    // The member list was fetched ONCE — before the click — and its row still
    // says open. The overlay is the only reason the click is visible at all.
    const memberFetches = (
      fetch as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls.filter((c) => String(c[0]).includes("code=SCRAPE_FAILED"));
    expect(memberFetches).toHaveLength(1);
    // …and the audit line names who closed it, from the overlay.
    await waitFor(() => expect(screen.getByText("resolving…")).toBeInTheDocument());
    expect(screen.getByText("an admin")).toBeInTheDocument();
  });

  it("PUTS THE ROW BACK when the server refuses the resolve", async () => {
    resolveResponse = { ok: false, status: 403 };
    const user = userEvent.setup();
    render(<AdminSystemHealthTab />);
    await openTheAlert(user);

    await user.click(await screen.findByRole("button", { name: /Resolve/i }));

    // Rolled back: still open, still actionable, and the operator is told.
    await waitFor(() =>
      expect(
        screen.getByText("Not allowed to resolve alerts (page:system-health)"),
      ).toBeInTheDocument(),
    );
    // The rest of the board is STILL THERE — a failed action must not blank it.
    expect(screen.getAllByText("SCRAPE_FAILED").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Resolve/i })).toBeInTheDocument();
    expect(screen.queryByText("resolving…")).not.toBeInTheDocument();
    expect(screen.queryByText("an admin")).not.toBeInTheDocument();
  });
});
