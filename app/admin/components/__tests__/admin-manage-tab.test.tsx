// @vitest-environment jsdom
/**
 * AdminManageTab — the In-house staff card now mounts HERE.
 *
 * Per owner directive, staff creation moved OFF the managed-creators tab to the
 * neutral admin Manage surface (where org creation lives): create staff
 * centrally, then assign them to campaigns/brands or to managed creators.
 * This pins the mount
 * point; the card's own behavior is covered by admin-in-house-staff-card.test.tsx.
 * Children are mocked to inert sentinels so this file asserts ONLY placement.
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

vi.mock("@/app/admin/components/CreateOrgCard", () => ({
  default: () => createElement("div", { "data-testid": "create-org-card" }),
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

describe("AdminManageTab — in-house staff card placement", () => {
  it("renders the in-house staff card (staff creation lives on Manage)", () => {
    renderTab();
    expect(screen.getByTestId("in-house-staff-card")).toBeInTheDocument();
  });

  it("still renders the org-creation cards alongside it", () => {
    renderTab();
    // Both Create Brand + Create Community cards remain.
    expect(screen.getAllByTestId("create-org-card")).toHaveLength(2);
  });
});
