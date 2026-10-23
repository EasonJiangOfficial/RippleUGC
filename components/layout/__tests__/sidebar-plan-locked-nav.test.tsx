// @vitest-environment jsdom
/**
 * Sidebar · a PLAN-locked nav row stays in the nav, greyed, and sells.
 *
 * Owner, 2026-09-04: *"pages not accessible to lite plan should still showed up
 * but greyed out in nav bar and when you click or hover it tells you to
 * upgrade"*.
 *
 * The two rows a LITE creator cannot open are Inspiration (owner 2026-09-03,
 * *"limit the inspiration page to pro and max plan no lite"*) and Editing
 * (owner 2026-08-27, editing is a plan-tier feature). Inspiration used to be
 * FILTERED OUT of the list entirely, which is the half this file exists to keep
 * from coming back: a hidden row has nowhere for the sell to live.
 *
 * Four properties:
 *   1. LITE keeps both rows, greyed, aria-disabled, href neutralised, badged.
 *   2. Click opens the upgrade prompt, and its button points at the ONE
 *      existing upgrade destination - never a checkout call.
 *   3. Escape closes the prompt.
 *   4. PRO sees neither the grey, nor the badge, nor the prompt.
 *
 * framer-motion is mocked with a CACHED per-tag proxy, matching every other
 * Sidebar test in this directory (uncached proxies remount subtrees).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { LITE_EDITING_UPGRADE_TOOLTIP } from "@/lib/editor/lite-editing-lock";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => mockUseSession() }));
vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
vi.mock("@/lib/theme-context", () => ({ useTheme: () => ({ theme: "dark", toggle: vi.fn() }) }));
const mockToastInfo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: mockToastInfo,
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false, name: null, image: null }),
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({ impersonating: false, target: null, loading: false }),
}));
/**
 * Onboarding state, mutable per case. It defaults to EVERY STEP DONE, so any
 * lock these cases see can only be the plan lock; the doubly-locked case flips
 * `accounts` off, which is the step Inspiration waits on.
 */
const onboarding = vi.hoisted(() => ({ accountsDone: true }));
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({
    roadmap: {
      steps: [
        { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false },
        { id: "accounts", title: "Connect your accounts", description: "d", href: "/accounts", completed: onboarding.accountsDone, skipped: false },
        { id: "publish", title: "Publish your first video", description: "d", href: "/posts/create", completed: true, skipped: false },
      ],
    },
    loading: false,
    reload: vi.fn(),
  }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

const fetchMock = vi.fn();

/** PRO / MAX / ADMIN hold both entitlements; LITE and FREE hold neither. */
function stubPlan(plan: string) {
  const entitled = plan === "PRO" || plan === "MAX" || plan === "ADMIN";
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan,
            trialUser: false,
            trial: { isTrialing: false, trialExpired: false },
            proFeaturesAvailable: entitled,
            softwareFeaturesAvailable: plan !== "FREE",
            inspirationAvailable: entitled,
          }),
      });
    }
    // No assigned editor and no job in flight, so the honest answer is the
    // pool-eligible-plan arm alone (lib/editor/editing-page-access.ts).
    if (String(url).includes("/api/creator/editing-queue")) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ visible: entitled }) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  onboarding.accountsDone = true;
  vi.stubGlobal("fetch", fetchMock);
  mockUseSession.mockReturnValue({
    data: { user: { id: "creator-1", name: "Max", email: "max@ripple.local", role: "USER" } },
    update: vi.fn(),
  });
});

afterEach(cleanup);

/**
 * The row in its SETTLED state.
 *
 * ⚠️ NEVER HOLD A REFERENCE ACROSS THE PLAN FETCH. A row that becomes
 * plan-locked also becomes tooltip-wrapped, so React replaces the anchor NODE,
 * an element captured before `/api/user/plan` resolves is detached and keeps
 * reporting the pre-lock href forever. The accessible name is the settled
 * state's own signature, so querying by it is the wait.
 */
function lockedRow(name: string) {
  return waitFor(() =>
    screen.getByRole("link", { name: `${name}: Upgrade to Pro or Max` }),
  );
}

describe("Sidebar · plan-locked rows (LITE)", () => {
  it.each([
    ["Inspiration", "/inspiration"],
    ["Editing", "/editing"],
  ])("keeps %s in the nav, greyed, badged and not clickable", async (name, href) => {
    stubPlan("LITE");
    const onNavigate = vi.fn();
    render(<SidebarContent onNavigate={onNavigate} />);

    const link = await lockedRow(name);
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.className).toMatch(/cursor-not-allowed/);
    /* ⛳ THE FADE IS NOT ON THE ANCHOR, AND THAT IS THE ASSERTION (2026-09-04).
       CSS opacity is cumulative and a child cannot undo an ancestor's, so a
       badge inside a 40% row measured 1.73:1 against the sidebar. The row is
       still greyed to exactly the same 40%, one level down, on the two things
       greying is about: the icon and the label. */
    expect(link.className).not.toMatch(/opacity-40/);
    expect(link.querySelector("span.opacity-40")?.textContent).toBe(name);
    expect(link.querySelector("svg.opacity-40")).toBeTruthy();
    // The tier badge, in place of the onboarding padlock.
    const badge = screen.getByTestId(`nav-plan-badge-${href}`);
    expect(badge.textContent).toBe("Pro");
    // …and NOTHING between the badge and the row fades it.
    expect(badge.closest(".opacity-40")).toBeNull();
    expect(link.querySelector("svg.lucide-lock")).toBeNull();
    // No native `title`: the row wears a real tooltip, which also opens on
    // keyboard focus. Two would paint the same sentence twice.
    expect(link.getAttribute("title")).toBeNull();

    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("clicking a plan-locked row opens the upgrade prompt, not a toast", async () => {
    stubPlan("LITE");
    render(<SidebarContent />);

    fireEvent.click(await lockedRow("Inspiration"));

    expect(await screen.findByText("Inspiration is on Pro and Max")).toBeTruthy();
    // A plan lock has somewhere to send them, so it must not fall back to the
    // dead-end toast the onboarding locks use.
    expect(mockToastInfo).not.toHaveBeenCalled();
  });

  it("the prompt's button is the existing upgrade destination and calls no checkout", async () => {
    stubPlan("LITE");
    render(<SidebarContent />);

    fireEvent.click(await lockedRow("Editing"));

    const cta = await screen.findByTestId("plan-upgrade-prompt-cta");
    expect(cta.getAttribute("href")).toBe(PLAN_UPGRADE_ACTION.href);
    expect(cta.textContent).toBe(PLAN_UPGRADE_ACTION.label);

    // ⚠️ THE PROMPT SELLS, IT DOES NOT CHARGE. Opening it must never reach a
    // Stripe or checkout endpoint - that is a page the creator navigates to,
    // and the sidebar has a LIVE Stripe key behind it in every environment.
    fireEvent.click(cta);
    const called = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(called.some((u) => /stripe|checkout/i.test(u))).toBe(false);
  });

  it("Escape closes the prompt", async () => {
    stubPlan("LITE");
    render(<SidebarContent />);

    fireEvent.click(await lockedRow("Inspiration"));
    await screen.findByText("Inspiration is on Pro and Max");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByText("Inspiration is on Pro and Max")).toBeNull(),
    );
  });

  /**
   * THE TOOLTIP DOES NOT SURVIVE THE TAP.
   *
   * The tooltip renders in a portal at the document root, so on a narrow window
   * it is not inside the drawer that the prompt dims: it stayed painted beside
   * the modal, a stray "Upgrade to Pro or Max" pointing at nothing (seen at
   * 390). Radix gives the content role="tooltip", so counting that role is the
   * whole check.
   */
  it("drops the hover tooltip when the prompt opens", async () => {
    stubPlan("LITE");
    render(<SidebarContent />);

    const link = await lockedRow("Inspiration");
    fireEvent.focus(link);
    await waitFor(() => expect(screen.getAllByRole("tooltip").length).toBeGreaterThan(0));

    fireEvent.click(link);
    await screen.findByText("Inspiration is on Pro and Max");
    await waitFor(() => expect(screen.queryAllByRole("tooltip")).toHaveLength(0));
  });

  /**
   * …and it EATS that Escape.
   *
   * On a phone the prompt opens inside the nav drawer, a Radix Sheet, and one
   * Escape used to close both layers. Radix bails on an event that is already
   * defaultPrevented, so `defaultPrevented === true` on the key the prompt just
   * consumed is exactly the signal that the drawer underneath keeps standing.
   */
  it("Escape is consumed by the prompt, so the layer below never sees it", async () => {
    stubPlan("LITE");
    render(<SidebarContent />);

    fireEvent.click(await lockedRow("Inspiration"));
    await screen.findByText("Inspiration is on Pro and Max");

    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
  });
});

describe("Sidebar · a row locked TWICE does not over-promise", () => {
  /**
   * A LITE creator who has not connected an account has BOTH locks on
   * Inspiration. The plan lock wins the row's wording (design rule), which is
   * right, but the prompt then sold an upgrade that would leave the row greyed.
   * The prompt now names the second gate.
   */
  it("names the onboarding step the upgrade will not clear", async () => {
    onboarding.accountsDone = false;
    stubPlan("LITE");
    render(<SidebarContent />);

    fireEvent.click(await lockedRow("Inspiration"));
    await screen.findByText("Inspiration is on Pro and Max");

    expect(
      await screen.findByText(
        /Upgrading is not the only step here\. Connect your accounts to unlock\./,
      ),
    ).toBeTruthy();
  });

  it("says nothing extra when the plan is the only thing in the way", async () => {
    // Editing waits on the CAMPAIGN step, which is done, so its only lock is
    // the plan even while `accounts` is outstanding.
    onboarding.accountsDone = false;
    stubPlan("LITE");
    render(<SidebarContent />);

    fireEvent.click(await lockedRow("Editing"));
    await screen.findByText("Editing is on Pro and Max");

    expect(screen.queryByText(/Upgrading is not the only step here/)).toBeNull();
  });
});

describe("Sidebar · a PRO creator sees no plan lock at all", () => {
  it.each([
    ["Inspiration", "/inspiration"],
    ["Editing", "/editing"],
  ])("%s is a normal link, with no badge and no prompt", async (name, href) => {
    stubPlan("PRO");
    const onNavigate = vi.fn();
    render(<SidebarContent onNavigate={onNavigate} />);

    // The bare name is the SETTLED state: while a fetch is in flight the row
    // carries a reason in its accessible name, so this query is also the wait.
    const link = await waitFor(() => screen.getByRole("link", { name }));
    expect(link.getAttribute("href")).toBe(href);
    expect(link.getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByTestId(`nav-plan-badge-${href}`)).toBeNull();
    expect(link.className).not.toMatch(/opacity-40/);

    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(`${name} is on Pro and Max`)).toBeNull();
  });
});

describe("the plan-lock sentence", () => {
  /**
   * The sidebar restates this sentence because its own constant covers every
   * plan-locked row, not just Editing. If the two ever disagree, one row starts
   * saying something different from the next for the same reason.
   */
  it("is the same one the editing lock already ships, with no em dash", () => {
    expect(LITE_EDITING_UPGRADE_TOOLTIP).toBe("Upgrade to Pro or Max");
    expect(LITE_EDITING_UPGRADE_TOOLTIP).not.toMatch(/[—–]/);
  });
});
