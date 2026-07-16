// @vitest-environment jsdom
/**
 * AdminManageTab — Create Brand Account / Create Community same-row grid.
 *
 * Owner-reported bug: the two org-creation cards stacked vertically, each
 * width-capped, leaving a huge empty right half on wide viewports. Fix wraps
 * them in a responsive grid row (1 col mobile, 2 cols md+). This pins:
 *   - both cards render inside ONE shared grid container
 *   - the grid container carries the mobile-stacking + md 2-col classes
 *   - card content/behavior (create handlers) is unchanged
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi } from "vitest";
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

const createOrgCardCalls: Array<Record<string, unknown>> = [];
vi.mock("@/app/admin/components/CreateOrgCard", () => ({
  default: (props: Record<string, unknown>) => {
    createOrgCardCalls.push(props);
    return createElement(
      "div",
      { "data-testid": "create-org-card", "data-org-type": props.orgType },
      String(props.orgType),
    );
  },
}));
vi.mock("@/app/admin/components/AdminInHouseStaffCard", () => ({
  AdminInHouseStaffCard: () =>
    createElement("div", { "data-testid": "in-house-staff-card" }),
}));

import AdminManageTab from "@/app/admin/components/AdminManageTab";

const noop = () => {};
const asyncCreate = async () => ({ success: true });

function renderTab() {
  return render(
    <AdminManageTab
      stats={null}
      deletingId={null}
      togglingPlanId={null}
      togglingAdminRoleId={null}
      togglingOpsAlertsId={null}
      togglingOnboardingId={null}
      currentUserId={null}
      loginAsId={null}
      onLoginAs={noop}
      onDeleteBrand={noop}
      onDeleteUser={noop}
      onRestoreTrial={noop}
      onTogglePlan={noop}
      onToggleAdminRole={noop}
      onToggleOpsAlerts={noop}
      onToggleOnboarding={noop}
      onSetTrialDays={noop}
      onCreateBrand={asyncCreate}
      onLoadStats={noop}
    />,
  );
}

describe("AdminManageTab — Create account cards same-row grid", () => {
  it("renders both cards inside a single grid row container", () => {
    renderTab();
    const row = screen.getByTestId("create-account-row");
    const cards = screen.getAllByTestId("create-org-card");
    expect(cards).toHaveLength(2);
    // Both cards must be DIRECT descendants of the grid row, not siblings of it.
    for (const card of cards) {
      expect(row.contains(card)).toBe(true);
    }
  });

  it("grid row carries mobile-stacking (grid-cols-1) + md 2-column classes", () => {
    renderTab();
    const row = screen.getByTestId("create-account-row");
    expect(row.className).toContain("grid");
    expect(row.className).toContain("grid-cols-1");
    expect(row.className).toContain("md:grid-cols-2");
  });

  it("renders the BRAND card before the COMMUNITY card, unchanged props", () => {
    renderTab();
    const cards = screen.getAllByTestId("create-org-card");
    expect(cards[0].getAttribute("data-org-type")).toBe("BRAND");
    expect(cards[1].getAttribute("data-org-type")).toBe("COMMUNITY");
    // onCreateBrand / onLoadStats wired through unchanged (not swapped/omitted).
    expect(createOrgCardCalls[0].onCreateBrand).toBe(asyncCreate);
    expect(createOrgCardCalls[0].onLoadStats).toBe(noop);
    expect(createOrgCardCalls[1].onCreateBrand).toBe(asyncCreate);
    expect(createOrgCardCalls[1].onLoadStats).toBe(noop);
  });

  it("still renders the in-house staff card alongside the grid (unaffected)", () => {
    renderTab();
    expect(screen.getByTestId("in-house-staff-card")).toBeInTheDocument();
  });
});
