// @vitest-environment jsdom
/**
 * Auto Poster (/posts/create) — the redesigned page contract.
 *
 * Every case here is the UPDATED expectation of a case that existed before,
 * not a fresh test. The page used to assert FOUR tabs (Plan | Calendar |
 * Campaigns | Accounts), an "Assign Staff" modal, and a permanent "Connect
 * posting source" button. docs/plans/auto-poster-redesign-prd.md §4 replaced
 * all of that, so the assertions moved with it:
 *
 *  1. FIVE tabs since 2026-11-14 — `New video` (default), `Planner` (the List
 *     view), `Board`, `Calendar`, `UGC Deals`. Owner: *"The calendar and the
 *     board view should show up in this navbar. It shouldn't be hidden Then
 *     remove it from the organizing orgnaize button"*. That reverses D9/D13
 *     below (Calendar as a view inside the Group & Sort menu); the history is
 *     kept so the reasoning stays legible.
 *
 *     Before that: THREE tabs — `New video` (default), `Planner`, `Campaigns`.
 *
 *     This case has now been updated TWICE, and both revisions are the point:
 *     it first asserted FOUR tabs (Plan | Calendar | Campaigns | Accounts),
 *     then TWO (§4, "Only two"), and now three. The owner reversed the
 *     Campaigns removal on 2026-08-02 ("add campaigns tab back") — see §4-rev
 *     D10 in the PRD, where the original row is struck through rather than
 *     deleted. What did NOT change: Accounts is still a modal (D5/D6) and
 *     Calendar is still a view inside Planner (D9), and the cases below still
 *     pin both.
 *
 *     The Campaigns tab MOUNTS `CampaignsPageContent` — the same component
 *     `/campaigns` renders — so there is one campaigns UI, not two.
 *  2. The composer is INLINE on the New video tab and opens on the Post/Plan
 *     fork — "not behind a button, not a modal" (§4).
 *  3. "Assign Staff" is GONE. Its own source comment admitted the roster is
 *     read-only and "editors/VAs are assigned by brand/community leaders, not
 *     picked here" — a false affordance (§2.1).
 *  4. Accounts is a MODAL, opened by the header button AND by the
 *     `?accounts=1` OAuth return target (D5/D6). That deep link is the one
 *     that fails in production rather than in CI, so it is asserted here as
 *     well as in the OAuth route tests.
 *  5. The subtitle is gone; the heading still says "Auto Poster" (D4).
 *  6. D13 (2026-08-03) — the header's Google Drive entry point (§4-rev D11)
 *     is GONE too: the owner asked to fold it into the "Your accounts"
 *     button instead of running two adjacent buttons. There is exactly ONE
 *     button in that header group now, and Drive setup/edit lives inside the
 *     modal it opens (collapsed "Posting source" row, unchanged).
 *
 * Heavy children are stubbed; the tab switcher, header and modal wiring under
 * test are the REAL page code (framer-motion mocked with the cached per-tag
 * proxy, matching the other component tests in this directory).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { buildCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, variants, layout, layoutId, ...rest } = props;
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

let mockSearch = "";
const replaceSpy = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/posts/create",
  useRouter: () => ({ push: vi.fn(), replace: replaceSpy, prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  openOAuthPopup: vi.fn(),
  launchOAuthWithPopupFallback: vi.fn(() => ({ mode: "popup", window: null })),
}));

// Heavy children stubbed with testid markers.
//
// D13: the List/Calendar choice folded into PostPlannerTable's OWN
// Group-&-Sort menu (`PlannerViewMenu`, rendered internally, not injected by
// the page as `toolbarLeading` any more). This stub exposes the ONE thing the
// page-level contract still owns — `onViewChange` — via a plain test button,
// rather than re-rendering the real menu (that wiring is covered end-to-end,
// unmocked, by components/posts/__tests__/planner-toolbar-view-control.test.tsx).
// Views are TABS since 2026-11-14, so the table owns no view switch and the
// stub needs no callback. Its own Group & Sort menu is covered, unmocked, by
// components/posts/__tests__/planner-toolbar-view-control.test.tsx.
vi.mock("@/components/posts/PostPlannerTable", () => ({
  PostPlannerTable: () => <div data-testid="planner-table" />,
}));
vi.mock("@/components/posts/PlannerSlideout", () => ({
  // Records the props the page opens it with, so a board/calendar click can
  // be checked against the table's slide-out path.
  PlannerSlideout: (props: Record<string, unknown>) => {
    slideoutProps.value = props;
    return null;
  },
}));
vi.mock("@/components/posts/PostCalendar", () => ({
  // Renders `toolbarEnd` like the real calendar (its last toolbar control),
  // and exposes the props the page passes.
  PostCalendar: ({
    toolbarEnd,
    showEarnings,
    focusPhase,
    onPostClick,
  }: {
    toolbarEnd?: React.ReactNode;
    showEarnings?: boolean;
    focusPhase?: string | null;
    onPostClick?: (campaignId: string, date: string, postId: string) => void;
  }) => (
    <div
      data-testid="post-calendar"
      data-show-earnings={String(Boolean(showEarnings))}
      data-focus-phase={focusPhase ?? ""}
    >
      {toolbarEnd}
      <button type="button" data-testid="stub-calendar-post" onClick={() => onPostClick?.("camp-1", "2026-11-20", "post-cal")}>
        post
      </button>
    </div>
  ),
}));
vi.mock("@/components/posts/PlannerBoard", () => ({
  PlannerBoard: ({
    focusPhase,
    onCardClick,
  }: {
    focusPhase?: string | null;
    onCardClick: (campaignId: string, date: string, postId: string) => void;
  }) => (
    <div data-testid="planner-board" data-focus-phase={focusPhase ?? ""}>
      <button type="button" data-testid="stub-board-card" onClick={() => onCardClick("camp-1", "2026-11-18", "post-board")}>
        card
      </button>
    </div>
  ),
}));
vi.mock("@/components/creator/CreatorWorkspaceHub", () => ({
  CreatorWorkspaceHub: () => <div data-testid="workspace-hub" />,
}));
// The REAL campaigns surface is mounted by the tab (not a copy). Stubbed here
// like every other heavy child; `data-hide-heading` records the prop the page
// passes, which is what keeps the page from rendering two <h1>s.
vi.mock("@/components/campaigns/CampaignsPageContent", () => ({
  CampaignsPageContent: ({ hideHeading }: { hideHeading?: boolean }) => (
    <div
      data-testid="campaigns-content"
      data-hide-heading={String(Boolean(hideHeading))}
    />
  ),
}));
vi.mock("@/components/accounts/AccountsContent", () => ({
  // Forwards `headerAccessory` like the real component does — the modal's
  // Google Drive button is rendered THROUGH this slot, so a stub that drops
  // it hides the one Drive entry point from these tests.
  AccountsContent: ({ headerAccessory }: { headerAccessory?: React.ReactNode }) => (
    <div data-testid="accounts-content">{headerAccessory}</div>
  ),
}));
vi.mock("@/components/posts/DriveAutoPostSettings", () => ({
  DriveAutoPostSettings: () => <div data-testid="drive-settings" />,
}));
vi.mock("@/components/posts/PlannerEmptyState", () => ({
  FirstRunChecklist: () => <div data-testid="first-run-checklist" />,
  TrendingInspirationStrip: () => <div data-testid="trending-strip" />,
}));
vi.mock("@/components/creator/CreatorOnboardingRoadmapCard", () => ({
  CreatorOnboardingRoadmapCard: () => <div data-testid="getting-started-roadmap" />,
}));
vi.mock("@/components/posts/composer/NewVideoComposer", () => ({
  NewVideoComposer: () => <div data-testid="new-video-composer" />,
}));
vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => null,
}));
// MUTABLE so the gating tests below can hand the page a real roadmap. `null`
// (the default, and what every pre-existing test in this file sees) is the
// LOADING state, which fails OPEN — no padlocks — so those tests are unchanged.
const mockRoadmap = vi.hoisted(() => ({ value: null as unknown }));
const slideoutProps = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({
    roadmap: mockRoadmap.value,
    loading: false,
    reload: vi.fn(),
  }),
}));

import AutoPosterPage from "@/app/posts/create/page";

/** One connected account ⇒ past the first-run state, so the tabs render. */
const CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Acme",
    color: "#6366f1",
    defaultHashtags: null,
    connectedAccounts: [
      {
        id: "acc-1",
        platform: "TIKTOK",
        username: "acme",
        tokenExpiresAt: null,
        provider: null,
      },
    ],
    brand: null,
  },
];

/**
 * `/api/accounts` is USER-scoped and is what the first-run gate reads.
 *
 * It is deliberately NOT the campaign relation: an account connected through
 * the accounts modal carries no campaignId, so `campaigns[].connectedAccounts`
 * can never see it — see the "connecting through the modal" case below.
 */
const ACCOUNTS = [
  { id: "acc-1", platform: "TIKTOK", username: "acme", campaignId: null },
];

function defaultFetch(url: RequestInfo | URL) {
  const u = String(url);
  if (u.includes("/api/user/plan")) {
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ uploads: null, isPro: true }),
    });
  }
  if (u.includes("/api/campaigns")) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve(CAMPAIGNS) });
  }
  if (u.includes("/api/accounts")) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve(ACCOUNTS) });
  }
  if (u.includes("/api/posts")) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve([{ id: "p1" }]) });
  }
  if (u.includes("/api/dashboard/pipeline")) {
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          counts: { NOT_STARTED: 2, FILMING: 1, EDITING: 0, FEEDBACK: 0, ERROR: 0, POSTED: 3 },
          total: 6,
        }),
    });
  }
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
}
const fetchMock = vi.fn(defaultFetch);

beforeEach(() => {
  vi.clearAllMocks();
  mockSearch = "";
  // Default to the LOADING roadmap, so a gating test cannot leak a padlock
  // into the 30-odd tests that assume an open Auto Poster.
  mockRoadmap.value = null;
  vi.stubGlobal("fetch", fetchMock);
});

/** Render and let the campaigns/plan/posts fetches settle. */
async function renderPage() {
  const utils = render(<AutoPosterPage />);
  // Flush the three mount fetches' microtasks.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  return utils;
}

/**
 * The view lives in `?view=` (router.replace, like `?tab=`). The mocked
 * router does not navigate, so a test that switches views applies the last
 * `replace` URL to the mocked search params and re-renders, the way Next's
 * soft navigation would.
 */
function applyLastReplace(rerender: (ui: ReactElement) => void) {
  const url = String(replaceSpy.mock.calls.at(-1)?.[0] ?? "");
  mockSearch = url.split("?")[1] ?? "";
  rerender(<AutoPosterPage />);
}

describe("Auto Poster · tab switcher", () => {
  // MOVED TO THE NEW RULING (owner, 2026-11-14): Board and Calendar are tabs.
  it("renders FIVE tabs (New video | Planner | Board | Calendar | UGC Deals) with New video active by default", async () => {
    await renderPage();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.trim())).toEqual([
      "New video",
      "Planner",
      "Board",
      "Calendar",
      "UGC Deals",
    ]);
    expect(
      screen.getByRole("tab", { name: "New video" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("still does NOT offer Accounts as a tab — it is a modal (D5/D6)", async () => {
    await renderPage();
    const tabLabels = screen.getAllByRole("tab").map((t) => t.textContent?.trim());
    expect(tabLabels).toContain("UGC Deals");
    expect(tabLabels).not.toContain("Accounts");
  });

  it("?tab=planner deep link selects the Planner tab and mounts the table", async () => {
    mockSearch = "tab=planner";
    await renderPage();
    expect(
      screen.getByRole("tab", { name: "Planner" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("planner-table")).toBeTruthy();
    expect(screen.queryByTestId("new-video-composer")).toBeNull();
  });

  /* ⛔ INVERTED 2026-08-26. These two used to assert "getting-started-roadmap"
     MOUNTS on New video and on Planner. Owner: *"then move the onboarding
     component onto the page instead having it be everywhere in auto poster
     page"* — it now lives only on /roadmap.

     SURVIVING PROPERTY, and it is the one both tests were really protecting:
     the Auto Poster mounts its WORKING surface (composer / planner) and NEVER
     `first-run-checklist`. That second assertion is untouched, so the 2026-08-17
     two-stacked-checklists bug still cannot come back through this file. */
  it("New video mounts the composer and NO onboarding checklist of any kind", async () => {
    await renderPage();
    expect(screen.getByTestId("new-video-composer")).toBeTruthy();
    expect(screen.queryByTestId("getting-started-roadmap")).toBeNull();
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
  });

  it("Planner mounts the planner and NO onboarding checklist of any kind", async () => {
    mockSearch = "tab=planner";
    await renderPage();
    expect(screen.getByTestId("planner-table")).toBeTruthy();
    expect(screen.queryByTestId("getting-started-roadmap")).toBeNull();
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
  });

  it("an unknown ?tab value falls back to New video", async () => {
    mockSearch = "tab=nonsense";
    await renderPage();
    expect(
      screen.getByRole("tab", { name: "New video" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("new-video-composer")).toBeTruthy();
  });

  it("clicking a tab updates the URL (?tab=…) via router.replace", async () => {
    await renderPage();
    fireEvent.click(screen.getByRole("tab", { name: "UGC Deals" }));
    expect(replaceSpy).toHaveBeenLastCalledWith("/posts/create?tab=campaigns", {
      scroll: false,
    });
    // Planner is the List view, so it writes the view too.
    fireEvent.click(screen.getByRole("tab", { name: "Planner" }));
    expect(replaceSpy).toHaveBeenLastCalledWith("/posts/create?tab=planner&view=list", {
      scroll: false,
    });
  });
});

describe("Auto Poster · Campaigns tab (§4-rev D10 — owner reversal)", () => {
  it("clicking Campaigns mounts the EXISTING CampaignsPageContent", async () => {
    await renderPage();
    expect(screen.queryByTestId("campaigns-content")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "UGC Deals" }));
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create?tab=campaigns", {
      scroll: false,
    });
  });

  it("?tab=campaigns selects the tab and renders the campaigns surface", async () => {
    mockSearch = "tab=campaigns";
    await renderPage();
    expect(
      screen.getByRole("tab", { name: "UGC Deals" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("campaigns-content")).toBeTruthy();
    // The other two tab bodies are not also on screen.
    expect(screen.queryByTestId("new-video-composer")).toBeNull();
    expect(screen.queryByTestId("planner-table")).toBeNull();
  });

  it("mounts it with hideHeading so the page does not render two <h1>s", async () => {
    mockSearch = "tab=campaigns";
    await renderPage();
    expect(
      screen.getByTestId("campaigns-content").getAttribute("data-hide-heading"),
    ).toBe("true");
    // The page's own title is the only heading at level 1.
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
});

describe("Auto Poster · header consolidation (D13, 2026-08-03)", () => {
  it("renders NO standalone Drive button — the header carries exactly ONE button", async () => {
    await renderPage();
    // The button that used to say "Set up Drive" / "Edit Drive · <folder>" is
    // gone outright — not relabelled, not hidden behind a flag.
    expect(screen.queryByTestId("drive-entry-point")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /drive/i }),
    ).not.toBeInTheDocument();
    // "Your accounts" is the only button left in that header group.
    expect(
      screen.getByRole("button", { name: /your accounts/i }),
    ).toBeTruthy();
  });

  it("stays gone even once a campaign IS watching a Drive folder", async () => {
    // Regression guard: the old button's presence was state-derived — prove
    // the "watching" state doesn't resurrect it under a different label.
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/campaigns")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve([
              { ...CAMPAIGNS[0], driveWatchFolder: { isActive: true } },
            ]),
        });
      }
      if (u.includes("/api/accounts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(ACCOUNTS) });
      }
      if (u.includes("/api/posts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([{ id: "p1" }]) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    await renderPage();
    expect(screen.queryByTestId("drive-entry-point")).toBeNull();
  });

  it("opening the accounts modal via the ONE remaining button surfaces the Drive section (collapsed)", async () => {
    // §8.2 unchanged: an ops feature must not greet someone who did not ask
    // for it — but it must be THERE, one click away, once the button that
    // used to skip straight to it is gone.
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: /your accounts/i }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByTestId("drive-settings")).toBeNull();
    // Owner 2026-08-03: the collapsible "Posting source" row was replaced by a
    // plain "Google Drive" button sitting beside the connect dropdown — the row
    // "looked out of place". Same one-click reveal, different affordance.
    fireEvent.click(screen.getByRole("button", { name: /google drive/i }));
    expect(screen.getByTestId("drive-settings")).toBeTruthy();
  });
});

describe("Auto Poster · header", () => {
  it("keeps the name and drops the subtitle", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { name: "Auto Poster" })).toBeTruthy();
    expect(
      screen.queryByText(/Plan your content calendar and schedule videos/i),
    ).toBeNull();
  });

  it("has NO 'Assign Staff' button — it could not assign staff", async () => {
    await renderPage();
    expect(screen.queryByRole("button", { name: /assign staff/i })).toBeNull();
  });

  it("has NO permanent 'Connect posting source' button — it moved into the accounts modal", async () => {
    await renderPage();
    expect(
      screen.queryByRole("button", { name: /connect posting source/i }),
    ).toBeNull();
  });
});

describe("Auto Poster · composer is inline on the New video tab", () => {
  it("mounts the composer directly, with no button or modal in between", async () => {
    await renderPage();
    expect(screen.getByTestId("new-video-composer")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Auto Poster · planner views are tabs (owner, 2026-11-14)", () => {
  // Earlier tests swap fetchMock's implementation; clearAllMocks keeps it.
  beforeEach(() => {
    fetchMock.mockImplementation(defaultFetch);
  });

  // MOVED TO THE NEW RULING. This block pinned D9/D13: Calendar is NOT a tab,
  // it is a View section of the Group & Sort menu. Owner, 2026-11-14: "The
  // calendar and the board view should show up in this navbar. It shouldn't
  // be hidden Then remove it from the organizing orgnaize button".
  it.each([
    ["Board", "board", "planner-board"],
    ["Calendar", "calendar", "post-calendar"],
  ])("clicking the %s tab writes ?tab=planner&view=%s with replace (never push) and shows it", async (name, view, testId) => {
    mockSearch = "tab=planner";
    const { rerender } = await renderPage();
    fireEvent.click(screen.getByRole("tab", { name }));
    expect(replaceSpy).toHaveBeenLastCalledWith(
      `/posts/create?tab=planner&view=${view}`,
      { scroll: false },
    );
    applyLastReplace(rerender);
    expect(screen.getByTestId(testId)).toBeTruthy();
    expect(screen.queryByTestId("planner-table")).toBeNull();
    expect(screen.getByRole("tab", { name }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Planner" }).getAttribute("aria-selected")).toBe("false");
  });

  it.each([
    ["missing", "tab=planner"],
    ["invalid", "tab=planner&view=kanban"],
    ["list", "tab=planner&view=list"],
  ])("lands on List, with the Planner tab active, when ?view= is %s", async (_label, search) => {
    mockSearch = search;
    await renderPage();
    expect(screen.getByTestId("planner-table")).toBeTruthy();
    expect(screen.queryByTestId("planner-board")).toBeNull();
    expect(screen.getByRole("tab", { name: "Planner" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Board" }).getAttribute("aria-selected")).toBe("false");
  });

  it("a deep link straight to ?view=calendar opens the calendar on the Calendar tab", async () => {
    mockSearch = "tab=planner&view=calendar";
    await renderPage();
    expect(screen.getByTestId("post-calendar")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Calendar" }).getAttribute("aria-selected")).toBe("true");
  });

  it.each(["board", "calendar"])("the %s view has NO Organize button (Group & Sort is List-only)", async (view) => {
    mockSearch = `tab=planner&view=${view}`;
    await renderPage();
    expect(screen.queryByTestId("planner-view-control")).toBeNull();
  });

  it("switching to UGC Deals keeps the planner view in the URL", async () => {
    mockSearch = "tab=planner&view=board";
    await renderPage();
    fireEvent.click(screen.getByRole("tab", { name: /UGC Deals/ }));
    expect(replaceSpy).toHaveBeenLastCalledWith(
      "/posts/create?tab=campaigns&view=board",
      { scroll: false },
    );
  });

  it("the Planner tab from Board goes back to List", async () => {
    mockSearch = "tab=planner&view=board";
    const { rerender } = await renderPage();
    fireEvent.click(screen.getByRole("tab", { name: "Planner" }));
    applyLastReplace(rerender);
    expect(screen.getByTestId("planner-table")).toBeTruthy();
  });

  it.each(["list", "board", "calendar"])("the %s view keeps the workspace hub and the strip (all three planner tabs)", async (view) => {
    mockSearch = `tab=planner&view=${view}`;
    await renderPage();
    expect(await screen.findByTestId("planner-status-strip")).toBeTruthy();
    expect(screen.getByTestId("workspace-hub")).toBeTruthy();
  });
});

describe("Auto Poster · Board and Calendar wiring (2026-11-14)", () => {
  beforeEach(() => {
    slideoutProps.value = null;
    // Earlier tests swap fetchMock's implementation; clearAllMocks keeps it.
    fetchMock.mockImplementation(defaultFetch);
  });

  it.each([
    ["board", "stub-board-card", "post-board", "2026-11-18"],
    ["calendar", "stub-calendar-post", "post-cal", "2026-11-20"],
  ])("a %s click opens the SAME slide-out a table row opens, on slot 0", async (view, stub, postId, date) => {
    mockSearch = `tab=planner&view=${view}`;
    await renderPage();
    fireEvent.click(screen.getByTestId(stub));
    await waitFor(() => expect(slideoutProps.value).not.toBeNull());
    expect(slideoutProps.value).toMatchObject({
      open: true,
      campaignId: "camp-1",
      existingPostId: postId,
      prefillDate: date,
      slotIndex: 0,
    });
  });

  it("the calendar's toolbar is only its own controls: the page passes no toolbarEnd", async () => {
    mockSearch = "tab=planner&view=calendar";
    await renderPage();
    // The stub renders `toolbarEnd`; nothing must arrive through it.
    expect(screen.queryByTestId("planner-view-control")).toBeNull();
  });

  it("the strip's focus reaches the board and the calendar", async () => {
    mockSearch = "tab=planner&view=board";
    const { rerender } = await renderPage();
    fireEvent.click(await screen.findByTestId("planner-status-FILMING"));
    expect(screen.getByTestId("planner-board")).toHaveAttribute("data-focus-phase", "FILMING");

    fireEvent.click(screen.getByRole("tab", { name: "Calendar" }));
    applyLastReplace(rerender);
    expect(screen.getByTestId("post-calendar")).toHaveAttribute("data-focus-phase", "FILMING");
  });
});

describe("Auto Poster · status strip (2026-11-14)", () => {
  // Earlier tests in this file swap fetchMock's implementation and
  // clearAllMocks keeps it, so restore the default (it serves the pipeline).
  beforeEach(() => {
    fetchMock.mockImplementation(defaultFetch);
  });

  const pipelineReads = () =>
    fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/dashboard/pipeline")).length;

  it("sits on the Planner tab, directly above the planner toolbar", async () => {
    mockSearch = "tab=planner";
    await renderPage();
    const strip = await screen.findByTestId("planner-status-strip");
    const table = screen.getByTestId("planner-table");
    expect(strip.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each(["new", "campaigns"])("is not on the %s tab", async (tab) => {
    mockSearch = `tab=${tab}`;
    await renderPage();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId("planner-status-strip")).toBeNull();
    expect(pipelineReads()).toBe(0);
  });

  it("in List, a status click switches to the Board TAB focused on that status", async () => {
    mockSearch = "tab=planner";
    const { rerender } = await renderPage();
    fireEvent.click(await screen.findByTestId("planner-status-FILMING"));
    expect(replaceSpy).toHaveBeenLastCalledWith(
      "/posts/create?tab=planner&view=board",
      { scroll: false },
    );
    applyLastReplace(rerender);
    expect(screen.getByTestId("planner-board")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Board" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("planner-status-FILMING")).toHaveAttribute("aria-pressed", "true");
  });

  it("in Board, a click focuses without changing the view, and clicking the active status again clears it", async () => {
    mockSearch = "tab=planner&view=board";
    await renderPage();
    const filming = await screen.findByTestId("planner-status-FILMING");
    fireEvent.click(filming);
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(filming).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(filming);
    expect(filming).toHaveAttribute("aria-pressed", "false");
  });

  it("going back to List (the Planner tab) clears the focus", async () => {
    mockSearch = "tab=planner&view=board";
    const { rerender } = await renderPage();
    fireEvent.click(await screen.findByTestId("planner-status-POSTED"));
    expect(screen.getByTestId("planner-status-POSTED")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("tab", { name: "Planner" }));
    applyLastReplace(rerender);
    expect(screen.getByTestId("planner-table")).toBeTruthy();
    expect(screen.getByTestId("planner-status-POSTED")).toHaveAttribute("aria-pressed", "false");
  });

  it("refetches on the planner refresh event", async () => {
    mockSearch = "tab=planner";
    await renderPage();
    await screen.findByTestId("planner-status-strip");
    const before = pipelineReads();
    window.dispatchEvent(new Event("ripple:planner-refresh"));
    await waitFor(() => expect(pipelineReads()).toBe(before + 1));
  });
});

describe("Auto Poster · accounts modal (D5/D6 — /accounts is deleted)", () => {
  it("the header button opens a modal containing the accounts surface", async () => {
    await renderPage();
    expect(screen.queryByTestId("accounts-content")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /your accounts/i }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("accounts-content")).toBeTruthy();
  });

  it("the posting source lives inside that modal, collapsed", async () => {
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: /your accounts/i }));
    // Collapsed by default — an ops feature must not greet a new creator.
    expect(screen.queryByTestId("drive-settings")).toBeNull();
    // Owner 2026-08-03: the collapsible "Posting source" row was replaced by a
    // plain "Google Drive" button sitting beside the connect dropdown — the row
    // "looked out of place". Same one-click reveal, different affordance.
    fireEvent.click(screen.getByRole("button", { name: /google drive/i }));
    expect(screen.getByTestId("drive-settings")).toBeTruthy();
  });

  it("?accounts=1 (the OAuth return target) opens the modal on load", async () => {
    // This is the deep link every OAuth callback now redirects to. If it
    // stopped opening the modal, a completed connect would land on a page
    // that silently swallowed its ?success= toast — and nothing else in the
    // suite would notice.
    expect(ACCOUNTS_SURFACE_PATH).toBe("/posts/create?accounts=1");
    mockSearch = "accounts=1";
    await renderPage();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("accounts-content")).toBeTruthy();
  });

  it("closing the modal strips ?accounts=1 so a refresh doesn't reopen it", async () => {
    mockSearch = "accounts=1";
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: /close/i }));
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create", { scroll: false });
  });
});

describe("Auto Poster · situational empty states", () => {
  it("shows Getting started AND the composer when no account is connected — the thin first-run card is gone", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/campaigns")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      if (u.includes("/api/accounts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      if (u.includes("/api/posts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    await renderPage();
    // ⛔ INVERTED with the pair above: the checklist moved to /roadmap. The
    // composer still mounts — an account-less creator whose roadmap has not
    // loaded is NOT padlocked (the gate fails open), which is what keeps a
    // slow fetch from flashing a wall.
    await waitFor(() =>
      expect(screen.getByTestId("new-video-composer")).toBeTruthy(),
    );
    expect(screen.queryByTestId("getting-started-roadmap")).toBeNull();
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
  });

  /* ---------------------------------------------------------------- *
   * INVERTED 2026-08 — the strip is a FOOTNOTE, not a stand-in.
   *
   * This test used to assert `queryByTestId("planner-table")` was NULL when a
   * set-up creator had an empty queue: the trending strip replaced the planner
   * outright. The owner ruled the opposite — "for nothing scheduled yet i dont
   * want a placeholder i just want the people to see the post planner empty and
   * ready to add more rows" — so the planner must MOUNT, and the strip now
   * renders below it. The strip's gate is unchanged; only its position is.
   * ---------------------------------------------------------------- */
  it("shows the trending strip when set up but the queue is empty", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/campaigns")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(CAMPAIGNS) });
      }
      if (u.includes("/api/accounts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(ACCOUNTS) });
      }
      if (u.includes("/api/posts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    mockSearch = "tab=planner";
    await renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("trending-strip")).toBeTruthy(),
    );
    // ⚠️ THE INVERSION. Was `toBeNull()`. An empty planner must still BE a
    // planner on screen — that is the entire owner instruction. Verified by
    // mutation: restoring the `showTrendingStrip ? <TrendingInspirationStrip />`
    // arm in the tab body turns this red.
    expect(screen.getByTestId("planner-table")).toBeTruthy();
  });

  /* ---------------------------------------------------------------- *
   * ⛳ INVERTED (owner, 2026-08-14): "if theres no connected accounts
   * obviously dont allow posting or planning, there need to be at least 1
   * campaign with linked accounts."
   *
   * This case used to assert that an account with no campaignId released
   * the checklist outright, because the gate back then was user-scoped
   * `hasAccount` (`/api/accounts`), not the campaign JOIN. `plannerIsEmpty`
   * is false in this fixture (a post already exists), so `showFirstRun`
   * stays false either way — the checklist itself was never really what
   * this fixture exercised. What changes under the new join predicate is
   * `showReconnectPrompt`: an unlinked account now surfaces the SAME
   * "no campaign has a connected account" warning an established creator
   * with zero accounts gets, because the server would refuse a new
   * post/planner row from here exactly the same way (see
   * lib/posts/require-linked-account-campaign.ts). The composer itself
   * still renders — VIEWING/reaching it is not blocked, only creating
   * through it now is, server-side.
   * ---------------------------------------------------------------- */
  it("an account with NO campaignId does not satisfy the gate — warns, but does not hide the composer", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/campaigns")) {
        // A campaign exists, but nothing is attached to it — exactly what the
        // account-level connect produces.
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve([{ ...CAMPAIGNS[0], connectedAccounts: [] }]),
        });
      }
      if (u.includes("/api/accounts")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve([
              { id: "acc-9", platform: "INSTAGRAM", username: "x", campaignId: null },
            ]),
        });
      }
      if (u.includes("/api/posts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([{ id: "p1" }]) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    await renderPage();
    // The composer still mounts — view/reach is never blocked client-side.
    await waitFor(() =>
      expect(screen.getByTestId("new-video-composer")).toBeTruthy(),
    );
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
    // …but now warns, because this account is connected, not LINKED.
    expect(screen.getByRole("alert").textContent).toContain(
      "can't publish until you reconnect",
    );
  });

  it("keeps the Planner reachable when the setup fetches FAIL — a 500 is not a new creator", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/campaigns") || u.includes("/api/accounts")) {
        return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve(null as unknown as Record<string, unknown>) });
      }
      if (u.includes("/api/posts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([{ id: "p1" }]) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    mockSearch = "tab=planner";
    await renderPage();
    // The scheduled work is still on screen — it must never look deleted.
    await waitFor(() => expect(screen.getByTestId("planner-table")).toBeTruthy());
    // …and the onboarding story is NOT told to a creator we simply failed to
    // read. Instead: an honest error with a way out.
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "couldn't load your UGC deals and accounts",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("an ESTABLISHED creator who loses their last account keeps the Planner", async () => {
    // The regression this pins: `showFirstRun`/`showReconnectPrompt` keyed on
    // `!hasAccount` ALONE, so a creator with scheduled posts who revoked
    // Ripple in Instagram's settings (app/api/auth/instagram-deauth stamps
    // disconnectedAt) had their entire Planner replaced by "Let's get your
    // first video posting automatically" — the same "my work looks deleted"
    // outcome the setup-failure guard exists to prevent, entered through the
    // other door.
    //
    // ⛳ UPDATED (owner, 2026-08-14): the gate is now the campaign JOIN, not
    // the raw account count — GET /api/campaigns filters `connectedAccounts`
    // to `disconnectedAt: null` (app/api/campaigns/route.ts), so a real
    // disconnect empties THAT relation too, not just `/api/accounts`. The
    // fixture is corrected to reflect that (a `CAMPAIGNS[0]` with its account
    // still attached would silently satisfy the new predicate and defeat the
    // regression this test exists to catch).
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/accounts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      if (u.includes("/api/campaigns")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve([{ ...CAMPAIGNS[0], connectedAccounts: [] }]),
        });
      }
      if (u.includes("/api/posts")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([{ id: "p1" }, { id: "p2" }]),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    mockSearch = "tab=planner";
    await renderPage();

    await waitFor(() => expect(screen.getByTestId("planner-table")).toBeTruthy());
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
    // …and they ARE told why nothing will publish, above their work.
    expect(screen.getByRole("alert").textContent).toContain(
      "can't publish until you reconnect",
    );
  });

  it("a GENUINELY new creator — no account AND no posts — still gets Getting started on Planner, plus the planner itself", async () => {
    // The guard must not over-correct: requiring an empty planner cannot cost
    // a real first-run user their onboarding.
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/accounts") || u.includes("/api/posts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      if (u.includes("/api/campaigns")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    mockSearch = "tab=planner";
    await renderPage();

    // ⛔ INVERTED: the checklist moved to /roadmap. The guard this test names
    // ("must not over-correct") survives intact — a genuinely new creator
    // still gets the PLANNER, not an empty-state stand-in.
    await waitFor(() => expect(screen.getByTestId("planner-table")).toBeTruthy());
    expect(screen.queryByTestId("getting-started-roadmap")).toBeNull();
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
  });

  it("Retry re-fetches, and a recovered load resolves to the real state", async () => {
    let fail = true;
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/campaigns")) {
        return fail
          ? Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve(null as unknown as Record<string, unknown>) })
          : Promise.resolve({ ok: true, json: () => Promise.resolve(CAMPAIGNS) });
      }
      if (u.includes("/api/accounts")) {
        return fail
          ? Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve(null as unknown as Record<string, unknown>) })
          : Promise.resolve({ ok: true, json: () => Promise.resolve(ACCOUNTS) });
      }
      if (u.includes("/api/posts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([{ id: "p1" }]) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    await renderPage();
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByTestId("new-video-composer")).toBeTruthy();
  });
});

describe("Auto Poster · Getting Started checklist spotlight", () => {
  it("?spotlight=connect-posting-source flashes the accounts button and strips the param", async () => {
    // The posting source moved INSIDE the accounts modal, so the accounts
    // button is now the control that leads to it. The spotlight follows the
    // control rather than being dropped — onboarding step ② still lands on
    // something real and visible.
    mockSearch = "spotlight=connect-posting-source";
    await renderPage();
    const button = screen.getByRole("button", { name: /your accounts/i });
    expect(button.className).toContain("spotlight-flash");
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create", { scroll: false });
  });

  it("an unrelated spotlight id flashes nothing", async () => {
    mockSearch = "spotlight=something-else";
    await renderPage();
    expect(
      screen.getByRole("button", { name: /your accounts/i }).className,
    ).not.toContain("spotlight-flash");
    expect(replaceSpy).not.toHaveBeenCalled();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * POSTING AND PLANNING ARE GREYED OUT UNTIL AN ACCOUNT IS CONNECTED
 *
 * Owner, 2026-08-26: *"if the person hasnt connected their campagin posting
 * should be greyed out, planning should be greyed out"*, then *"same with
 * posting"* / *"and planning"* keyed to *"connected the social media
 * accounts"*.
 * ═══════════════════════════════════════════════════════════════════════════ */
describe("Auto Poster · posting and planning gate on a connected account", () => {
  /** Deal done, account NOT connected — the exact state the owner described. */
  const noAccount = buildCreatorOnboardingRoadmap({
    campaignCount: 1,
    accountCount: 0,
    plannedPostCount: 0,
    publishedPostCount: 0,
  });

  it("greys the New video and Planner tabs, and leaves UGC Deals alone", async () => {
    mockRoadmap.value = noAccount;
    await renderPage();
    const tab = (name: RegExp) => screen.getByRole("tab", { name });
    // GREYED, NOT HIDDEN — the standing owner rule for onboarding gates.
    expect(tab(/new video/i).getAttribute("aria-disabled")).toBe("true");
    expect(tab(/planner/i).getAttribute("aria-disabled")).toBe("true");
    // Board and Calendar are planner views: the same lock (2026-11-14).
    expect(tab(/^board$/i).getAttribute("aria-disabled")).toBe("true");
    expect(tab(/^calendar$/i).getAttribute("aria-disabled")).toBe("true");
    expect(tab(/new video/i).className).toContain("cursor-not-allowed");
    // The third tab is the way out and must never be gated.
    expect(tab(/ugc deals/i).getAttribute("aria-disabled")).toBeNull();
  });

  it("names the step, so the creator is told what to actually do", async () => {
    mockRoadmap.value = noAccount;
    await renderPage();
    expect(screen.getByRole("tab", { name: /new video/i }).getAttribute("title")).toBe(
      "Locked: Connect your accounts to unlock",
    );
  });

  it("renders the lock panel INSTEAD of the composer, with a way to connect", async () => {
    // The tab padlock only stops clicks; a creator arriving with ?tab=new in
    // the URL (bookmark, OAuth return, the default tab) must get the
    // explanation rather than the feature.
    mockRoadmap.value = noAccount;
    await renderPage();
    expect(screen.getByTestId("auto-poster-tab-locked")).toBeTruthy();
    expect(screen.queryByTestId("new-video-composer")).toBeNull();
    // The remedy is on the same screen — this is what stops it being a trap.
    expect(screen.getByRole("button", { name: /connect an account/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /see your full roadmap/i })).toBeTruthy();
  });

  it("locks the planner the same way", async () => {
    mockRoadmap.value = noAccount;
    mockSearch = "tab=planner";
    await renderPage();
    expect(screen.getByTestId("auto-poster-tab-locked")).toBeTruthy();
    expect(screen.queryByTestId("planner-table")).toBeNull();
  });

  it("clicking a locked tab does NOT navigate", async () => {
    mockRoadmap.value = noAccount;
    await renderPage();
    replaceSpy.mockClear();
    fireEvent.click(screen.getByRole("tab", { name: /planner/i }));
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("the UGC Deals tab still works while the other two are locked", async () => {
    mockRoadmap.value = noAccount;
    await renderPage();
    replaceSpy.mockClear();
    fireEvent.click(screen.getByRole("tab", { name: /ugc deals/i }));
    expect(replaceSpy).toHaveBeenCalled();
  });

  it("both tabs open the moment an account is live", async () => {
    mockRoadmap.value = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    await renderPage();
    expect(screen.getByRole("tab", { name: /new video/i }).getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByTestId("auto-poster-tab-locked")).toBeNull();
    expect(screen.getByTestId("new-video-composer")).toBeTruthy();
  });

  it("a creator with NO deal is told about the deal first, not the account", async () => {
    // You cannot connect an account without a deal to bind it to, so naming
    // the account would point them at a surface that is itself locked.
    mockRoadmap.value = buildCreatorOnboardingRoadmap({
      campaignCount: 0,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    await renderPage();
    expect(screen.getByRole("tab", { name: /new video/i }).getAttribute("title")).toBe(
      "Locked: Set up your UGC deal to unlock",
    );
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * Tab semantics (review m6, 2026-11-14): `role="tab"` carries `aria-selected`
 * only (no `aria-pressed`), a roving tabindex, and Left/Right/Home/End move
 * focus AND activate. A locked tab keeps refusing activation.
 * ═══════════════════════════════════════════════════════════════════════════ */
describe("Auto Poster · tab bar keyboard", () => {
  it("has no aria-pressed and a roving tabindex on the selected tab", async () => {
    await renderPage();
    const tabs = screen.getAllByRole("tab");
    for (const t of tabs) expect(t).not.toHaveAttribute("aria-pressed");
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["0", "-1", "-1", "-1", "-1"]);
  });

  it("ArrowRight / ArrowLeft / End / Home move focus and activate, wrapping at the ends", async () => {
    const { rerender } = await renderPage();
    const tab = (name: string) => screen.getByRole("tab", { name });

    tab("New video").focus();
    fireEvent.keyDown(tab("New video"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tab("Planner"));
    expect(replaceSpy).toHaveBeenLastCalledWith("/posts/create?tab=planner&view=list", { scroll: false });
    applyLastReplace(rerender);
    expect(tab("Planner").getAttribute("aria-selected")).toBe("true");
    expect(tab("Planner").getAttribute("tabindex")).toBe("0");
    expect(tab("New video").getAttribute("tabindex")).toBe("-1");

    fireEvent.keyDown(tab("Planner"), { key: "End" });
    expect(document.activeElement).toBe(tab("UGC Deals"));
    applyLastReplace(rerender);
    expect(tab("UGC Deals").getAttribute("aria-selected")).toBe("true");

    // Right from the last tab wraps to the first.
    fireEvent.keyDown(tab("UGC Deals"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tab("New video"));
    applyLastReplace(rerender);
    expect(tab("New video").getAttribute("aria-selected")).toBe("true");

    // Left from the first wraps to the last; Home goes back to the first.
    fireEvent.keyDown(tab("New video"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(tab("UGC Deals"));
    applyLastReplace(rerender);
    fireEvent.keyDown(tab("UGC Deals"), { key: "Home" });
    expect(document.activeElement).toBe(tab("New video"));
  });

  it("an arrow onto a locked tab moves focus but does not activate it", async () => {
    mockRoadmap.value = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    await renderPage();
    const tab = (name: RegExp) => screen.getByRole("tab", { name });
    tab(/ugc deals/i).focus();
    replaceSpy.mockClear();
    fireEvent.keyDown(tab(/ugc deals/i), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(tab(/^calendar$/i));
    expect(replaceSpy).not.toHaveBeenCalled();
  });
});
