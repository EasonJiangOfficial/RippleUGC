// @vitest-environment jsdom
/**
 * Resolving an alert FROM THE UI — the optimistic overlay and what it refuses
 * to hide.
 *
 * THREE THINGS ARE PINNED HERE, and each one was broken before this file:
 *
 *  1. RESOLVING A ROW INSIDE A GROUP USED TO CHANGE NOTHING ON SCREEN.
 *     `AlertGroupCard` fetches its member rows once, on first expand, and never
 *     refetches them; `handleResolve` reloads the GROUP list, not the members.
 *     So the row an operator had just closed kept its "Resolve" button and no
 *     "resolved" chip until the group was collapsed and reopened. The fix is a
 *     resolve overlay applied where the row renders, so ONE definition covers
 *     the flat feed and the grouped members both.
 *
 *  2. A RESOLVE THAT THE ALERT UNDOES MUST BE VISIBLE. `recordAlert`'s ON
 *     CONFLICT clears `resolvedAt` and bumps `reopenCount` the moment the same
 *     fingerprint fires again (lib/alerts/record.ts:258-270). An operator who
 *     resolves a still-broken condition has to watch it come back — so the
 *     overlay YIELDS to any server row whose `lastSeenAt` is at or after the
 *     click, and the row says so instead of silently flipping.
 *
 *  3. THE MEMBER LIST USED TO IGNORE THE STATE FILTER AFTER FIRST EXPAND.
 *     `if (!expanded || members !== null) return;` pinned the fetch to whatever
 *     `state` was current on first expand, so flipping the feed Open → All left
 *     an open group showing stale open-only rows.
 *
 * Plus one crash guard: `severity` is a plain String column
 * (prisma/schema.prisma), and the row card read `SEVERITY_META[r.severity].icon`
 * with no fallback — an unrecognised severity took the whole tab down. The
 * group card already had the fallback; the row card did not.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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

import {
  AlertGroupCard,
  formatResolvedBy,
  pruneResolveOverlay,
  resolveViewState,
  type AlertGroup,
  type ResolveOverlay,
} from "@/app/admin/components/AdminSystemHealthTab";

const CLICK_AT = Date.parse("2026-09-10T12:00:00.000Z");

function group(over: Partial<AlertGroup> = {}): AlertGroup {
  return {
    key: "worker/scrape-creator/SCRAPE_FAILED",
    source: "worker/scrape-creator",
    code: "SCRAPE_FAILED",
    severity: "ERROR",
    alertCount: 2,
    occurrenceCount: 888,
    openCount: 2,
    firstSeenAt: "2026-09-01T00:00:00.000Z",
    lastSeenAt: "2026-09-10T11:00:00.000Z",
    ...over,
  };
}

function memberRow(over: Record<string, unknown> = {}) {
  return {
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
    // Last fired an hour BEFORE the operator clicked Resolve.
    lastSeenAt: "2026-09-10T11:00:00.000Z",
    recentOccurrences: [],
    resolvedAt: null,
    resolvedBy: null,
    reopenCount: 0,
    entityType: null,
    entityId: null,
    ...over,
  };
}

function renderExpandedGroup(opts: {
  overlay?: ResolveOverlay;
  stateFilter?: "open" | "resolved" | "all";
  rows?: Record<string, unknown>[];
}) {
  return render(
    <AlertGroupCard
      group={group()}
      stateFilter={opts.stateFilter ?? "open"}
      expanded
      onToggle={() => {}}
      // Expand the member row so its resolve action / audit line renders.
      expandedId="a1"
      onToggleExpand={() => {}}
      resolvingId={null}
      onResolve={async () => {}}
      overlay={opts.overlay ?? {}}
    />,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ rows: [memberRow()] }),
    }),
  );
});

describe("resolveViewState — what a row renders as", () => {
  const base = {
    id: "a1",
    resolvedAt: null,
    resolvedBy: null,
    lastSeenAt: "2026-09-10T11:00:00.000Z",
  };

  it("passes the server row straight through when nothing is pending", () => {
    expect(resolveViewState(base, {})).toEqual({
      resolvedAt: null,
      resolvedBy: null,
      pending: false,
      reopenedSinceResolve: false,
    });
  });

  it("flips an open row to resolved the instant the operator clicks", () => {
    const view = resolveViewState(base, { a1: { at: CLICK_AT, by: "admin" } });
    expect(view.resolvedAt).toBe(new Date(CLICK_AT).toISOString());
    expect(view.resolvedBy).toBe("admin");
    expect(view.pending).toBe(true);
    expect(view.reopenedSinceResolve).toBe(false);
  });

  it("hands authority back to the server as soon as it carries its own stamp", () => {
    const view = resolveViewState(
      { ...base, resolvedAt: "2026-09-10T12:00:01.000Z", resolvedBy: "u-admin" },
      { a1: { at: CLICK_AT, by: "admin" } },
    );
    expect(view.resolvedBy).toBe("u-admin");
    expect(view.pending).toBe(false);
  });

  it("REFUSES to keep hiding an alert that fired again after the resolve", () => {
    // recordAlert's ON CONFLICT cleared resolvedAt and bumped reopenCount.
    const view = resolveViewState(
      { ...base, lastSeenAt: "2026-09-10T12:05:00.000Z" },
      { a1: { at: CLICK_AT, by: "admin" } },
    );
    expect(view.resolvedAt).toBeNull();
    expect(view.reopenedSinceResolve).toBe(true);
  });

  it("reads the exact tie as reopened — ambiguity never hides a live alert", () => {
    const view = resolveViewState(
      { ...base, lastSeenAt: new Date(CLICK_AT).toISOString() },
      { a1: { at: CLICK_AT, by: "admin" } },
    );
    expect(view.reopenedSinceResolve).toBe(true);
  });

  it("an unparseable lastSeenAt still shows the pending resolve, not a crash", () => {
    const view = resolveViewState(
      { ...base, lastSeenAt: "not-a-date" },
      { a1: { at: CLICK_AT, by: "admin" } },
    );
    expect(view.pending).toBe(true);
  });
});

describe("pruneResolveOverlay / formatResolvedBy", () => {
  it("drops entries past the TTL and keeps fresh ones", () => {
    const overlay: ResolveOverlay = {
      old: { at: CLICK_AT - 11 * 60_000, by: "admin" },
      fresh: { at: CLICK_AT - 60_000, by: "admin" },
    };
    const pruned = pruneResolveOverlay(overlay, CLICK_AT);
    expect(Object.keys(pruned)).toEqual(["fresh"]);
  });

  it("tells a machine-closed row from a human-closed one", () => {
    // The distinction lib/alerts/auto-resolve.ts stamps resolvedBy for, and
    // that nothing in the feed rendered until now.
    expect(formatResolvedBy("auto/stale")).toBe("auto/stale");
    expect(formatResolvedBy("auto/recovered/worker/scrape-creator")).toBe(
      "auto/recovered/worker/scrape-creator",
    );
    expect(formatResolvedBy("cmf9x0000abcd")).toBe("an admin");
    expect(formatResolvedBy(null)).toBe("unknown");
  });
});

describe("AlertGroupCard — resolving a member row", () => {
  it("shows the member row as resolved from the overlay, with no refetch", async () => {
    renderExpandedGroup({ overlay: { a1: { at: CLICK_AT, by: "admin" } } });

    // The member row reflects the operator's click even though the group's
    // member fetch (which ran once, before the click) still says open.
    expect(await screen.findByText("resolving…")).toBeInTheDocument();
    expect(screen.queryByText("Resolve")).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("leaves the member row OPEN when the alert fired again after the resolve", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          rows: [
            memberRow({ lastSeenAt: "2026-09-10T12:05:00.000Z", reopenCount: 1 }),
          ],
        }),
      }),
    );
    renderExpandedGroup({ overlay: { a1: { at: CLICK_AT, by: "admin" } } });

    expect(
      await screen.findByText("fired again since you resolved it"),
    ).toBeInTheDocument();
    // Still actionable — the board is not pretending it is closed.
    expect(screen.getByText("Resolve")).toBeInTheDocument();
    expect(screen.queryByText("resolving…")).not.toBeInTheDocument();
  });

  it("names WHO closed a resolved row and when", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          rows: [
            memberRow({
              resolvedAt: "2026-09-10T11:30:00.000Z",
              resolvedBy: "auto/stale",
            }),
          ],
        }),
      }),
    );
    renderExpandedGroup({ stateFilter: "all" });

    expect(await screen.findByText("auto/stale")).toBeInTheDocument();
  });

  it("refetches its members when the feed's state filter changes", async () => {
    const { rerender } = renderExpandedGroup({});
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(String((fetch as unknown as { mock: { calls: string[][] } }).mock.calls[0][0])).toContain(
      "state=open",
    );

    rerender(
      <AlertGroupCard
        group={group()}
        stateFilter="all"
        expanded
        onToggle={() => {}}
        expandedId="a1"
        onToggleExpand={() => {}}
        resolvingId={null}
        onResolve={async () => {}}
        overlay={{}}
      />,
    );

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(String((fetch as unknown as { mock: { calls: string[][] } }).mock.calls[1][0])).toContain(
      "state=all",
    );
  });

  it("renders a row whose severity is not one of the four instead of crashing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ rows: [memberRow({ severity: "FATAL" })] }),
      }),
    );
    renderExpandedGroup({});
    // `severity` is a String column, so a value outside the registry reaches
    // the feed unvalidated; SEVERITY_META[...] .icon on it used to throw.
    expect(await screen.findByText("Creator scrape failed")).toBeInTheDocument();
  });
});
