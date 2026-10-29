// @vitest-environment jsdom
/**
 * ═══ THE OWNER'S COMPLAINT, AT THE TAB LEVEL ══════════════════════════════
 *
 * *"The user is switching between different plans, and that shit is still on
 * the old plans."*
 *
 * `admin-plan-control.test.tsx` pins the shared control's rules. THIS file
 * pins that every tab actually renders it — which is the half that failed
 * last time: `app/admin/plan-cycle.ts` existed and was correct, and three of
 * the four badges ignored it anyway.
 *
 * ⛳ EVERY ASSERTION HERE FAILS AGAINST THE PRE-FIX TABS, for the real reason
 * rather than a missing import: the pre-fix Manage tab rendered a `<button>`
 * with a colour ternary and a "Click to cycle" tooltip, the pre-fix Stats tab
 * rendered another, and neither could produce LITE.
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { TRIAL_FREE_EDITS } from "@/lib/trial-gate";
import { PLAN_TIERS } from "@/lib/plan-tiers";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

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
          whileHover: _wh,
          whileTap: _wt,
          ...rest
        } = props;
        return createElement(String(tag), rest, children as ReactNode);
      },
  }),
}));

vi.mock("@/app/admin/components/CreateOrgCard", () => ({
  default: () => createElement("div", { "data-testid": "create-org-card" }),
}));

import AdminManageTab from "@/app/admin/components/AdminManageTab";
import type { AdminStats } from "@/app/admin/components/AdminUI";

const noop = () => {};
const asyncCreate = async () => ({ success: true });

/** A creator row. Defaults describe a LIVE 7-day trial with credits left. */
function row(over: Partial<AdminStats["posts"]["allUsers"][number]> = {}) {
  return {
    id: "u-1",
    email: "creator@example.com",
    name: "Creator One",
    plan: "MAX",
    planDisplay: "Trial",
    adminRole: "USER",
    emailOnOpsAlerts: false,
    onboardingCompleted: true,
    postCount: 2,
    trialUser: true,
    trialEditsRemaining: 3,
    /**
     * ⛳ A DEAD FIELD, KEPT ON PURPOSE. `trialPostsLeft` no longer exists on
     * the row shape. It is here so the pre-fix proof is EXACT rather than
     * accidental: against the old component the prompt prefilled
     * `String(u.trialPostsLeft ?? 1)`, and without this the fixture would fall
     * to the `?? 1` branch and demonstrate a 1-day grant instead of the
     * realistic 3-day one an operator would actually have produced.
     */
    trialPostsLeft: 3,
    // Three days out, so `trialDaysLeft` rounds UP to 3.
    trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000 - 1000).toISOString(),
    hasRealSubscription: false,
    communities: [],
    brands: [],
    staff: [],
    ...over,
  };
}

function statsWith(
  rows: ReturnType<typeof row>[],
): AdminStats {
  return {
    users: {
      total: rows.length,
      byPlan: { FREE: 0, LITE: 0, PRO: 0, MAX: rows.length, ADMIN: 0 },
      paying: 0,
      nonPayingPaidTier: rows.length,
      active7d: 0,
      newToday: 0,
      newThisWeek: 0,
      newThisMonth: 0,
      signupTrend: [],
    },
    posts: {
      total: 0,
      scheduled: 0,
      published: 0,
      failed: 0,
      avgPerUser: 0,
      topUsers: rows,
      allUsers: rows,
    },
    brands: { totalBrands: 0, brandUsers: 0, brandList: [] },
    // Only the branches above are read by the Manage tab.
  } as unknown as AdminStats;
}

function renderManage(
  rows: ReturnType<typeof row>[],
  onSetPlan: (
    userId: string,
    currentPlan: string,
    newPlan: string,
    userLabel: string,
  ) => void = noop,
  onSetTrialDays: (userId: string, days: number) => void = noop,
) {
  const result = render(
    <AdminManageTab
      stats={statsWith(rows)}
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
      onSetPlan={onSetPlan}
      onToggleAdminRole={noop}
      onToggleOpsAlerts={noop}
      onToggleOnboarding={noop}
      onSetTrialDays={onSetTrialDays}
      onCreateBrand={asyncCreate}
      onLoadStats={noop}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Account actions for Creator One" }));
  return result;
}

/**
 * The trial pill, located WITHOUT depending on anything this change altered.
 *
 * ⛳ DELIBERATELY NOT `getByTitle`: the pre-fix pill's title was "Click to set
 * trial days" and the fixed one's is different, so a title locator would make
 * every assertion below fail pre-fix with "element not found" — which proves
 * the locator changed, not that the BEHAVIOUR was wrong. Matching the pill's
 * own text ("3 posts left" before, "3 days left · 18.5 cr" after) finds the
 * same control in both versions, so each failure names the real defect.
 */
function trialPill(container: HTMLElement): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find((b) =>
    /left|Set trial/.test(b.textContent ?? ""),
  );
  if (!found) throw new Error("trial pill not found");
  return found as HTMLButtonElement;
}

describe("AdminManageTab — the plan control is the SHARED one", () => {
  it("shows trial status while preserving MAX as the selected write value", () => {
    renderManage([row()]);
    // Owner 2026-10-29: the plan pill is the app's SelectField now, so the
    // write value is read from the open menu. The checked item reads "Trial"
    // and sits exactly where MAX sits in the canonical tier list (only the
    // current tier's label is swapped for displayPlan), so MAX is the value.
    const select = screen.getByTestId("admin-plan-select-u-1");
    expect(selectedText(select)).toBe("Trial");
    const opts = openOptions(select);
    expect(opts.map((o) => o.textContent)).toEqual(
      PLAN_TIERS.map((t) => (t === "MAX" ? "Trial" : t)),
    );
    const checked = opts.filter((o) => o.getAttribute("data-state") === "checked");
    expect(checked.map((o) => o.textContent)).toEqual(["Trial"]);
    closeOptions();
    expect(screen.getByText(/Trial · User/)).toBeTruthy();
  });
  it("renders the shared selector, not a per-tab badge ternary", () => {
    renderManage([row()]);
    expect(screen.getByTestId("admin-plan-select-u-1")).toBeTruthy();
  });

  it("can put a creator on LITE — the tier no admin control could reach", async () => {
    const onSetPlan = vi.fn();
    renderManage([row({ plan: "MAX" })], onSetPlan);
    await pickOption(screen.getByTestId("admin-plan-select-u-1"), "LITE");
    expect(onSetPlan).toHaveBeenCalledTimes(1);
    expect(onSetPlan).toHaveBeenCalledWith(
      "u-1",
      "MAX",
      "LITE",
      "Creator One",
    );
  });

  it("carries NO 'Click to cycle' tooltip anywhere on the row", () => {
    // The old tooltip promised FREE→PRO, PRO→ADMIN — an order the handler had
    // already stopped running. A selector has no order to promise.
    const { container } = renderManage([row({ plan: "FREE" })]);
    expect(container.innerHTML).not.toContain("Click to cycle");
  });
});

describe("AdminManageTab — the trial pill (owner: 'the trial time is 7 days')", () => {
  it("shows DAYS LEFT, and never a post count", () => {
    const { container } = renderManage([row()]);
    expect(trialPill(container).textContent).toMatch(/3 days left/i);
    expect(container.textContent).not.toMatch(/posts left/i);
  });

  // SPEC CHANGE 2026-10-23: trials hold no credits, so the pill counts edits (pinned interface 4).
  it("shows the free edits used out of the trial's five", () => {
    const { container } = renderManage([row({ trialEditsRemaining: 3 })]);
    const pill = trialPill(container);
    expect(pill.textContent).toContain(`2/${TRIAL_FREE_EDITS} edits`);
    expect(pill.textContent).not.toMatch(/\bcr\b/);
  });

  // SPEC CHANGE 2026-10-23: trialCreditsRemaining is renamed trialEditsRemaining.
  it("renders no edits figure when the count is unavailable", () => {
    const { container } = renderManage([row({ trialEditsRemaining: null })]);
    const pill = trialPill(container);
    expect(pill.textContent).toMatch(/days left/i);
    expect(pill.textContent).not.toContain("edits");
  });

  it("⛔ PREFILLS THE TRIAL PROMPT WITH DAYS, NOT THE POST COUNT", () => {
    /**
     * THE BUG THIS PINS. The prompt's default value was
     * `String(u.trialPostsLeft ?? 1)` and the value is sent to `trialDays`,
     * which stamps `trialEndsAt = now + trialDays days`. Pressing Enter on a
     * row whose pill read "3 posts left" therefore granted a THREE-DAY trial
     * instead of seven — silently, via the DEFAULT action, short-changing the
     * creator by more than half.
     */
    const onSetTrialDays = vi.fn();
    const promptSpy = vi
      .spyOn(window, "prompt")
      // Return the default the component offered, i.e. simulate Enter.
      .mockImplementation((_msg, def) => def ?? null);

    // A row with THREE of whatever the old pill counted, so the pre-fix
    // prefill is "3" and pressing Enter grants a 3-day trial.
    const { container } = renderManage(
      [row({ trialEditsRemaining: 3 })],
      noop,
      onSetTrialDays,
    );
    fireEvent.click(trialPill(container));

    // TRIAL_TOTAL_DAYS is 7 (derived from TRIAL_DURATION_MS).
    expect(onSetTrialDays).toHaveBeenCalledWith("u-1", 7);
    promptSpy.mockRestore();
  });

  it("the prompt describes DAYS and never presents posts as the bound", () => {
    const promptSpy = vi.spyOn(window, "prompt").mockReturnValue(null);
    const { container } = renderManage([row()]);
    fireEvent.click(trialPill(container));
    const message = String(promptSpy.mock.calls[0]?.[0] ?? "");
    expect(message).toMatch(/number of DAYS/);
    // SPEC CHANGE 2026-10-23: no trial credit grant exists to mention.
    // No credit-grant sentence: the trial is edits and days, never credits.
    expect(message).not.toMatch(/credit/i);
    promptSpy.mockRestore();
  });
});
