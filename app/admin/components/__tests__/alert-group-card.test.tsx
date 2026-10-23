// @vitest-environment jsdom
/**
 * AlertGroupCard — the grouped alert feed row.
 *
 * WHY. `SystemAlert`'s fingerprint folds entityType+entityId, so one incident
 * that touches N entities opens N rows sharing a source/code. The 2026-07-26
 * Google Drive auth failure opened 22 CRITICAL rows (one per watch folder) and
 * the ungrouped feed read to the owner as "22 of my users need to reconnect
 * Google Drive". These pin the two properties that fix that misread:
 *
 *   1. one incident renders as ONE row that states how many alerts it folds;
 *   2. a CRITICAL group is visually distinguishable from an ERROR one — the
 *      group list sorts worst-severity-first, so if CRITICAL renders
 *      identically to ERROR (it used to: same icon, same tinted danger
 *      plate) that ranking is invisible. Retargeted for the RIPPLE x LINEAR
 *      redesign: the chips now carry --color-danger via a token, so the
 *      assertions name the token, not a Tailwind palette shade. The property
 *      under test (CRITICAL filled, ERROR tinted, the two never equal) is
 *      unchanged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";

vi.mock("framer-motion", () => ({
  motion: new Proxy({} as Record<string, unknown>, {
    get:
      (_target, tag) =>
      (props: Record<string, unknown>) => {
        const {
          children,
          initial: _i,
          animate: _a,
          exit: _e,
          transition: _t,
          ...rest
        } = props;
        return createElement(String(tag), rest, children as ReactNode);
      },
  }),
}));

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
  type AlertGroup,
} from "@/app/admin/components/AdminSystemHealthTab";

function group(over: Partial<AlertGroup> = {}): AlertGroup {
  return {
    key: "worker/drive-watch/DRIVE_AUTH_FAILED",
    source: "worker/drive-watch",
    code: "DRIVE_AUTH_FAILED",
    severity: "CRITICAL",
    alertCount: 22,
    occurrenceCount: 140,
    openCount: 22,
    firstSeenAt: "2026-07-26T01:00:00.000Z",
    lastSeenAt: "2026-07-26T09:00:00.000Z",
    ...over,
  };
}

function renderCard(g: AlertGroup, stateFilter: "open" | "resolved" | "all" = "open") {
  return render(
    <AlertGroupCard
      group={g}
      stateFilter={stateFilter}
      expanded={false}
      onToggle={() => {}}
      expandedId={null}
      onToggleExpand={() => {}}
      resolvingId={null}
      onResolve={async () => {}}
    />,
  );
}

/** The severity chip is the first element carrying the icon-chip size classes. */
function severityChipClass(container: HTMLElement): string {
  const chip = container.querySelector("span.h-7.w-7");
  expect(chip, "severity chip not found").not.toBeNull();
  return (chip as HTMLElement).className;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ rows: [] }) }),
  );
});

describe("AlertGroupCard", () => {
  it("renders ONE row stating the 22 folded alerts, not 22 rows", () => {
    const { container } = renderCard(group());

    expect(screen.getByText("22 alerts")).toBeInTheDocument();
    expect(screen.getByText("worker/drive-watch")).toBeInTheDocument();
    expect(screen.getByText("DRIVE_AUTH_FAILED")).toBeInTheDocument();
    // Exactly one collapsible group row.
    expect(container.querySelectorAll("button[aria-expanded]")).toHaveLength(1);
  });

  it("shows summed lifetime occurrences separately from the alert count", () => {
    renderCard(group());
    // 22 distinct alerts, 140 total occurrences — two different numbers that
    // must not be conflated.
    expect(screen.getByText("22 alerts")).toBeInTheDocument();
    expect(screen.getByText("×140")).toBeInTheDocument();
  });

  it("singularises a one-alert group", () => {
    renderCard(group({ alertCount: 1, occurrenceCount: 870 }));
    expect(screen.getByText("1 alert")).toBeInTheDocument();
    expect(screen.queryByText("1 alerts")).not.toBeInTheDocument();
  });

  it("distinguishes CRITICAL from ERROR visually", () => {
    const critical = render(
      <AlertGroupCard
        group={group({ severity: "CRITICAL" })}
        stateFilter="open"
        expanded={false}
        onToggle={() => {}}
        expandedId={null}
        onToggleExpand={() => {}}
        resolvingId={null}
        onResolve={async () => {}}
      />,
    );
    const criticalClass = severityChipClass(critical.container);
    critical.unmount();

    const error = render(
      <AlertGroupCard
        group={group({ severity: "ERROR" })}
        stateFilter="open"
        expanded={false}
        onToggle={() => {}}
        expandedId={null}
        onToggleExpand={() => {}}
        resolvingId={null}
        onResolve={async () => {}}
      />,
    );
    const errorClass = severityChipClass(error.container);

    // The regression this guards: the two were byte-identical.
    expect(criticalClass).not.toBe(errorClass);
    // CRITICAL is the only FILLED chip in the scale — a solid background
    // rather than the /10 tint every other severity uses.
    //
    // ⛳ THE SOLID FILL IS `--danger-fill`, NOT `--color-danger`. This asserted
    // the semantic token, and the two are deliberately different values:
    // `--color-danger` flips to a LIGHT hue in Night (#eb5757), so a solid chip
    // painted with it and labelled white measures 3.48:1 there — under AA. The
    // `--danger-fill` / `--danger-fill-label` pair is the Day hue pinned in
    // BOTH themes for exactly this case (app/globals.css, "the three SOLID
    // status fills"). The property under test is unchanged — a SOLID fill, not
    // a tint — only the token that is correct for a solid fill.
    expect(criticalClass).toMatch(/bg-\[var\(--danger-fill\)\]/);
    expect(criticalClass).toMatch(/text-\[var\(--danger-fill-label\)\]/);
    expect(errorClass).toMatch(/bg-\[color-mix\([^\]]*--color-danger/);
  });

  it("marks a fully-resolved group resolved and dims it", () => {
    const { container } = renderCard(group({ openCount: 0 }), "all");
    expect(screen.getByText("resolved")).toBeInTheDocument();
    expect(container.querySelector(".opacity-60")).not.toBeNull();
  });

  it("shows the open/total split only when the feed is showing both states", () => {
    renderCard(group({ alertCount: 6, openCount: 2 }), "all");
    expect(screen.getByText("2 open")).toBeInTheDocument();
  });

  it("does not fetch member rows while collapsed", () => {
    renderCard(group());
    // The collapsed feed must cost nothing per folded row — that is what makes
    // grouping cheap enough to be the default.
    expect(fetch).not.toHaveBeenCalled();
  });
});
