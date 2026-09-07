// @vitest-environment jsdom
/**
 * Two admin-surface audit fixes, pinned.
 *
 * H8 — `components/editor/EscalationInbox.tsx` was 321 lines mounted NOWHERE
 *      while worker/edit-deadline-sweep.ts wrote `EditorEscalation` rows every
 *      ten minutes. It now sits on the Editors tab's existing "Escalations"
 *      section, beside the (different) EditRequestIssue queue. Both read
 *      routes are already gated on `page:editors`, the grant that shows the
 *      tab, so no new route and no new grant were needed.
 *
 * H3 — the Manage tab's two Create cards POST to `/api/admin/brands`, gated on
 *      `manage.destructive`, and every list on the screen comes from the
 *      `page:stats`-gated `GET /api/admin`. A scoped admin holding only
 *      `page:manage` (the built-in Support preset) therefore saw two buttons
 *      that could only 403 and nothing else at all.
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { configure, render, screen, fireEvent } from "@testing-library/react";

// Same patience as admin-editors-tab.test.tsx — this box runs the suite with
// many workers and the default 1000ms budget reports load as a missing element.
configure({ asyncUtilTimeout: 5000 });

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children?: ReactNode }) => children,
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
          layoutId: _l,
          ...rest
        } = props;
        return createElement(String(tag), rest, children as ReactNode);
      },
  }),
}));

vi.mock("@/app/admin/components/CreateOrgCard", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("div", { "data-testid": "create-org-card" }, String(props.orgType)),
}));

import AdminEditorsTab from "@/app/admin/components/AdminEditorsTab";
import AdminManageTab from "@/app/admin/components/AdminManageTab";

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes("/api/admin/edit-escalations")
          ? { escalations: [], counts: null }
          : String(url).includes("/api/admin/edit-request-escalations")
            ? { escalations: [], openCount: 0 }
            : { editors: [], earnings: [], payoutsEnabled: false },
    })),
  );
});

describe("H8 — the overdue-hold queue has a human surface", () => {
  it("mounts EscalationInbox on the Editors tab's Escalations section", async () => {
    render(<AdminEditorsTab />);
    fireEvent.click(screen.getByRole("tab", { name: /Escalations/i }));

    // The worker-written EditorEscalation lane...
    expect(await screen.findByTestId("escalation-inbox")).toBeTruthy();
    // ...beside the EditRequestIssue lane that was already here. Two tables,
    // one section — mounting one must not have replaced the other.
    expect(await screen.findByTestId("admin-edit-escalations-empty")).toBeTruthy();
  });

  it("reads the ADMIN lane, not the org one", async () => {
    render(<AdminEditorsTab />);
    fireEvent.click(screen.getByRole("tab", { name: /Escalations/i }));
    await screen.findByTestId("escalation-inbox");

    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.startsWith("/api/admin/edit-escalations"))).toBe(true);
    expect(urls.some((u) => u.includes("/api/org/escalations"))).toBe(false);
  });
});

describe("H3 — the Manage tab stops offering what it cannot do", () => {
  const noop = () => {};
  const asyncCreate = async () => ({ success: true });

  function renderManage(extra: Record<string, unknown> = {}) {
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
        {...extra}
      />,
    );
  }

  it("hides the Create cards for an admin without manage.destructive", () => {
    renderManage({ canCreateOrg: false });
    expect(screen.queryByTestId("create-account-row")).toBeNull();
  });

  // The "explain the empty directory" card this lane added was deleted at
  // integration: GET /api/admin is now `requireAdminAny(["page:stats",
  // "page:manage"])`, so a `page:manage` admin really does get the brand and
  // creator lists and there is no empty directory left to explain. Keeping the
  // card would have shown a permission apology to an admin who has the data.
  // The money fields in that response are gated on `page:stats` instead.

  it("is unchanged for a full admin (the create cards default open)", () => {
    renderManage();
    expect(screen.getByTestId("create-account-row")).toBeTruthy();
  });
});
