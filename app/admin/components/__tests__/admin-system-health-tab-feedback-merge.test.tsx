// @vitest-environment jsdom
/**
 * AdminSystemHealthTab — Feedback merged in beneath System Health.
 *
 * Owner directive: combine the standalone Feedback tab into System Health.
 * This pins:
 *   - the merged tab renders BOTH the System Health content (sub-view tabs
 *     drive the health feed) AND a "Feedback" section beneath it
 *   - System Health content precedes the Feedback section in DOM order
 *   - AdminFeedbackTab is reused unmodified (mounted, not reimplemented)
 *   - the retired Feedback tab id is gone from the admin tab bar (see
 *     __tests__/lib/admin-tabs.test.ts for the URL-fallback contract)
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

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

vi.mock("@/app/admin/components/AdminFeedbackTab", () => ({
  default: () =>
    createElement(
      "div",
      { "data-testid": "admin-feedback-tab" },
      "feedback content sentinel",
    ),
}));

import AdminSystemHealthTab from "@/app/admin/components/AdminSystemHealthTab";

beforeEach(() => {
  vi.restoreAllMocks();
  // Broad, permissive fetch stub — AlertsOverview (default sub-view) fires
  // three concurrent GETs on mount; this test only cares about placement,
  // not the health feed's own data rendering (covered elsewhere).
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    }),
  );
});

describe("AdminSystemHealthTab — Feedback merge", () => {
  it("renders the System Health sub-view tabs AND the Feedback section", async () => {
    render(<AdminSystemHealthTab />);

    // System Health content: the sub-view tab strip is always present
    // regardless of which sub-view is active.
    expect(screen.getByRole("tablist", { name: "System health view" })).toBeInTheDocument();

    // Feedback section: heading + the reused AdminFeedbackTab component.
    expect(screen.getByRole("heading", { name: "Feedback" })).toBeInTheDocument();
    expect(screen.getByTestId("admin-feedback-tab")).toBeInTheDocument();
    expect(screen.getByText("feedback content sentinel")).toBeInTheDocument();
  });

  it("System Health content precedes the Feedback section in DOM order", () => {
    const { container } = render(<AdminSystemHealthTab />);

    const subViewTabs = screen.getByRole("tablist", { name: "System health view" });
    const feedbackHeading = screen.getByRole("heading", { name: "Feedback" });

    // DOCUMENT_POSITION_FOLLOWING (4) means feedbackHeading comes AFTER
    // subViewTabs in the DOM — i.e. System Health renders first.
    const position = subViewTabs.compareDocumentPosition(feedbackHeading);
    // eslint-disable-next-line no-bitwise
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container).toBeTruthy();
  });

  it("mounts exactly one AdminFeedbackTab instance (no duplicate render)", () => {
    render(<AdminSystemHealthTab />);
    expect(screen.getAllByTestId("admin-feedback-tab")).toHaveLength(1);
  });
});
