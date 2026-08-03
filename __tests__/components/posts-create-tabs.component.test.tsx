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
 *  1. THREE tabs — `New video` (default), `Planner`, `Campaigns`.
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
 *  6. A Google Drive entry point sits in the header (§4-rev D11) whose LABEL
 *     tracks the real state — "Set up Drive" with no folder, "Edit Drive" plus
 *     the folder name with one — and which opens the accounts modal with the
 *     posting-source section already expanded.
 *
 * Heavy children are stubbed; the tab switcher, header and modal wiring under
 * test are the REAL page code (framer-motion mocked with the cached per-tag
 * proxy, matching the other component tests in this directory).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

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
vi.mock("@/components/posts/PostPlannerTable", () => ({
  PostPlannerTable: ({ toolbarLeading }: { toolbarLeading?: React.ReactNode }) => (
    <div data-testid="planner-table">{toolbarLeading}</div>
  ),
}));
vi.mock("@/components/posts/PlannerSlideout", () => ({
  PlannerSlideout: () => null,
}));
vi.mock("@/components/posts/PostCalendar", () => ({
  PostCalendar: () => <div data-testid="post-calendar" />,
}));
vi.mock("@/components/creator/CreatorWorkspaceHub", () => ({
  CreatorWorkspaceHub: () => null,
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
  AccountsContent: () => <div data-testid="accounts-content" />,
}));
vi.mock("@/components/posts/DriveAutoPostSettings", () => ({
  DriveAutoPostSettings: () => <div data-testid="drive-settings" />,
}));
vi.mock("@/components/posts/PlannerEmptyState", () => ({
  FirstRunChecklist: () => <div data-testid="first-run-checklist" />,
  TrendingInspirationStrip: () => <div data-testid="trending-strip" />,
}));
vi.mock("@/components/posts/composer/NewVideoComposer", () => ({
  NewVideoComposer: () => <div data-testid="new-video-composer" />,
}));
vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => null,
}));
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({ roadmap: null, loading: false, reload: vi.fn() }),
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

const fetchMock = vi.fn((url: RequestInfo | URL) => {
  const u = String(url);
  if (u.includes("/api/user/plan")) {
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ uploads: null, isPro: true, isUltra: false }),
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
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
});

beforeEach(() => {
  vi.clearAllMocks();
  mockSearch = "";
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

describe("Auto Poster · tab switcher", () => {
  it("renders THREE tabs (New video | Planner | Campaigns) with New video active by default", async () => {
    await renderPage();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.trim())).toEqual([
      "New video",
      "Planner",
      "Campaigns",
    ]);
    expect(
      screen.getByRole("tab", { name: "New video" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("still does NOT offer Accounts or Calendar as tabs — only Campaigns came back", async () => {
    await renderPage();
    const tabLabels = screen.getAllByRole("tab").map((t) => t.textContent?.trim());
    expect(tabLabels).toContain("Campaigns");
    // D5/D6: Accounts is a modal. D9: Calendar is a view inside Planner.
    expect(tabLabels).not.toContain("Accounts");
    expect(tabLabels).not.toContain("Calendar");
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
    fireEvent.click(screen.getByRole("tab", { name: "Planner" }));
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create?tab=planner", {
      scroll: false,
    });
  });
});

describe("Auto Poster · Campaigns tab (§4-rev D10 — owner reversal)", () => {
  it("clicking Campaigns mounts the EXISTING CampaignsPageContent", async () => {
    await renderPage();
    expect(screen.queryByTestId("campaigns-content")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Campaigns" }));
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create?tab=campaigns", {
      scroll: false,
    });
  });

  it("?tab=campaigns selects the tab and renders the campaigns surface", async () => {
    mockSearch = "tab=campaigns";
    await renderPage();
    expect(
      screen.getByRole("tab", { name: "Campaigns" }).getAttribute("aria-selected"),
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

describe("Auto Poster · Google Drive entry point (§4-rev D11)", () => {
  it("says 'Set up Drive' when no campaign has a watch folder", async () => {
    await renderPage();
    await waitFor(() =>
      expect(
        screen.getByTestId("drive-entry-point").getAttribute("data-drive-state"),
      ).toBe("none"),
    );
    const button = screen.getByTestId("drive-entry-point");
    expect(button.textContent).toContain("Set up Drive");
    expect(button.getAttribute("aria-label")).toBe(
      "Set up Google Drive auto-posting",
    );
  });

  it("says 'Edit Drive' and NAMES the folder once one is being watched", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/campaigns")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve([
              {
                ...CAMPAIGNS[0],
                driveWatchFolder: { isActive: true, folderName: "Ripple Uploads" },
              },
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
    await waitFor(() =>
      expect(
        screen.getByTestId("drive-entry-point").getAttribute("data-drive-state"),
      ).toBe("watching"),
    );
    const button = screen.getByTestId("drive-entry-point");
    expect(button.textContent).toContain("Edit Drive");
    expect(button.textContent).toContain("Ripple Uploads");
    // The one thing it must never do: tell a creator with a live folder that
    // they have nothing set up.
    expect(button.textContent).not.toMatch(/set up/i);
  });

  it("opens the accounts modal with the posting source ALREADY expanded", async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId("drive-entry-point"));

    expect(screen.getByRole("dialog")).toBeTruthy();
    // The whole point of the button: no second hunt for the collapsed row.
    expect(screen.getByTestId("drive-settings")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /posting source/i }).getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("the 'Your accounts' button still opens with the posting source COLLAPSED", async () => {
    // §8.2 — an ops feature must not greet someone who did not ask for it.
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: /your accounts/i }));
    expect(screen.queryByTestId("drive-settings")).toBeNull();
  });

  it("is hidden during the first run — the checklist owns that screen", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (
        u.includes("/api/campaigns") ||
        u.includes("/api/accounts") ||
        u.includes("/api/posts")
      ) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    await renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("first-run-checklist")).toBeTruthy(),
    );
    expect(screen.queryByTestId("drive-entry-point")).toBeNull();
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

describe("Auto Poster · Planner", () => {
  it("carries the List ↔ Calendar switch INSIDE the planner, not as a tab", async () => {
    mockSearch = "tab=planner";
    await renderPage();
    const group = screen.getByRole("group", { name: "Planner view" });
    expect(group).toBeTruthy();
    expect(screen.getByRole("button", { name: /calendar/i })).toBeTruthy();
    // …and Calendar is NOT in the tab strip.
    expect(
      screen.getAllByRole("tab").map((t) => t.textContent?.trim()),
    ).not.toContain("Calendar");
  });

  it("switching to Calendar swaps the table for the calendar view", async () => {
    mockSearch = "tab=planner";
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: /calendar/i }));
    expect(screen.getByTestId("post-calendar")).toBeTruthy();
    expect(screen.queryByTestId("planner-table")).toBeNull();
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
    fireEvent.click(screen.getByRole("button", { name: /posting source/i }));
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
  it("shows the first-run checklist when no account is connected", async () => {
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
    await waitFor(() =>
      expect(screen.getByTestId("first-run-checklist")).toBeTruthy(),
    );
    expect(screen.queryByTestId("new-video-composer")).toBeNull();
  });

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
    expect(screen.queryByTestId("planner-table")).toBeNull();
  });

  /* ---------------------------------------------------------------- *
   * The checklist must be SATISFIABLE by the path it itself proposes.
   *
   * Its step-2 CTA opens the accounts modal, and the account-level connect
   * deliberately writes NO campaignId (lib/oauth-pfm-pending-attach.ts). When
   * the gate read `campaigns[].connectedAccounts` — a Prisma relation scoped
   * by campaignId — that account satisfied nothing: step 2 stayed unticked,
   * and because the checklist replaces BOTH tab bodies, a creator who did
   * exactly what they were told was locked out of the entire Auto Poster.
   * ---------------------------------------------------------------- */
  it("counts an account with NO campaignId — the modal's connect writes none", async () => {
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
    // The checklist releases and the composer is reachable.
    await waitFor(() =>
      expect(screen.getByTestId("new-video-composer")).toBeTruthy(),
    );
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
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
      "couldn't load your campaigns and accounts",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("an ESTABLISHED creator who loses their last account keeps the Planner", async () => {
    // The regression this pins: `showFirstRun` keyed on `!hasAccount` ALONE, so
    // a creator with scheduled posts who revoked Ripple in Instagram's settings
    // (app/api/auth/instagram-deauth stamps disconnectedAt) had their entire
    // Planner replaced by "Let's get your first video posting automatically" —
    // the same "my work looks deleted" outcome the setup-failure guard exists
    // to prevent, entered through the other door.
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/accounts")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      }
      if (u.includes("/api/campaigns")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(CAMPAIGNS) });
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

  it("a GENUINELY new creator — no account AND no posts — still gets the checklist", async () => {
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

    await waitFor(() =>
      expect(screen.getByTestId("first-run-checklist")).toBeTruthy(),
    );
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
