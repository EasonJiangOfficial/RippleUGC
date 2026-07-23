// @vitest-environment jsdom
/**
 * Auto Poster (/posts/create) — UI cleanup batch 2 contract:
 *
 *  1. The tab switcher renders FOUR tabs: Plan | Calendar | Campaigns |
 *     Accounts, and ?tab=campaigns / ?tab=accounts deep links select the right
 *     tab (the old /campaigns and /tools routes redirect into them).
 *  2. "Assign Staff" (header) opens a modal containing the editors roster —
 *     replacing the old inline "Your editors" card.
 *  3. "Connect posting source" (Plan tab) opens a modal containing the moved
 *     Google Drive Auto-Post block — hero + campaign selector.
 *  4. The stats+graph card (PerformanceGraph) is no longer mounted on the page.
 *
 * Heavy children are stubbed; the tab switcher, header, and the two modals
 * under test are the REAL page code (framer-motion mocked with the cached
 * per-tag proxy, matching the other component tests in this directory).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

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
vi.mock("@/lib/oauth-popup", () => ({ openOAuthPopup: vi.fn() }));

// Heavy children stubbed with testid markers.
vi.mock("@/components/posts/PostPlannerTable", () => ({
  PostPlannerTable: () => <div data-testid="planner-table" />,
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
vi.mock("@/components/campaigns/CampaignsPageContent", () => ({
  CampaignsPageContent: () => <div data-testid="campaigns-content" />,
}));
vi.mock("@/app/accounts/page", () => ({
  AccountsContent: () => <div data-testid="accounts-content" />,
}));
vi.mock("@/components/editor/CreatorEditorRoster", () => ({
  CreatorEditorRoster: () => <div data-testid="editor-roster" />,
}));
vi.mock("@/components/posts/DriveUploaderInstructions", () => ({
  DriveUploaderInstructions: () => null,
}));
vi.mock("@/components/posts/DriveReadyFolderField", () => ({
  DriveReadyFolderField: () => null,
}));
vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => null,
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => null,
  DEFAULT_TIKTOK_SETTINGS: {
    privacyLevel: "PUBLIC_TO_EVERYONE",
    privacyLevelOptions: [],
    allowComment: true,
    allowDuet: true,
    allowStitch: true,
    disclosureEnabled: false,
    isBrandOrganic: false,
    isBrandedContent: false,
  },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => null,
  DEFAULT_YOUTUBE_SETTINGS: {
    title: "",
    privacy: "public",
    categoryId: "22",
    madeForKids: null,
  },
}));
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => null,
  DEFAULT_INSTAGRAM_SETTINGS: { trialReel: false, trialReelType: "manual" },
}));
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({ roadmap: null, loading: false, reload: vi.fn() }),
}));

import CreatePostPage from "@/app/posts/create/page";

const fetchMock = vi.fn((url: RequestInfo | URL) => {
  const u = String(url);
  if (u.includes("/api/user/plan")) {
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ uploads: null, isPro: true, isUltra: false }),
    });
  }
  if (u.includes("/api/campaigns")) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
  }
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
});

beforeEach(() => {
  vi.clearAllMocks();
  mockSearch = "";
  vi.stubGlobal("fetch", fetchMock);
});

describe("Auto Poster · tab switcher", () => {
  it("renders the four tabs (Plan | Calendar | Campaigns | Accounts) with Plan active by default", () => {
    render(<CreatePostPage />);
    for (const label of ["Plan", "Calendar", "Campaigns", "Accounts"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Plan" }).getAttribute("aria-pressed")).toBe("true");
    // Plan content mounts; the other panels don't.
    expect(screen.getByTestId("planner-table")).toBeTruthy();
    expect(screen.queryByTestId("campaigns-content")).toBeNull();
    expect(screen.queryByTestId("accounts-content")).toBeNull();
    // Renamed header.
    expect(screen.getByRole("heading", { name: "Auto Poster" })).toBeTruthy();
  });

  it("?tab=campaigns deep link selects the Campaigns tab and mounts the campaigns page content", () => {
    mockSearch = "tab=campaigns";
    render(<CreatePostPage />);
    expect(screen.getByRole("button", { name: "Campaigns" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("campaigns-content")).toBeTruthy();
    expect(screen.queryByTestId("planner-table")).toBeNull();
  });

  it("?tab=accounts deep link selects the Accounts tab and mounts the accounts content", () => {
    mockSearch = "tab=accounts";
    render(<CreatePostPage />);
    expect(screen.getByRole("button", { name: "Accounts" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("accounts-content")).toBeTruthy();
    expect(screen.queryByTestId("planner-table")).toBeNull();
  });

  it("an unknown ?tab value falls back to Plan", () => {
    mockSearch = "tab=nonsense";
    render(<CreatePostPage />);
    expect(screen.getByRole("button", { name: "Plan" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("planner-table")).toBeTruthy();
  });

  it("clicking a tab updates the URL (?tab=…) via router.replace", () => {
    render(<CreatePostPage />);
    fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create?tab=calendar", { scroll: false });
  });
});

describe("Auto Poster · Assign Staff modal", () => {
  it("the header button opens a modal containing the editors roster", () => {
    render(<CreatePostPage />);
    // Roster is NOT inline on the page anymore.
    expect(screen.queryByTestId("editor-roster")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /assign staff/i }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("editor-roster")).toBeTruthy();
  });
});

describe("Auto Poster · Connect posting source modal", () => {
  it("the Plan-tab button opens a modal containing the Drive hero + campaign selector", () => {
    render(<CreatePostPage />);
    // The Drive hero is NOT inline on the page anymore.
    expect(screen.queryByText("Google Drive Auto-Post")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /connect posting source/i }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Google Drive Auto-Post")).toBeTruthy();
    // Campaign selector block (empty-state copy here, since /api/campaigns → []).
    expect(screen.getByText("Campaign")).toBeTruthy();
  });
});

describe("Auto Poster · Getting Started checklist spotlight (owner directive 2026-07-22)", () => {
  it("?spotlight=connect-posting-source flashes the Connect posting source button and strips the param", () => {
    mockSearch = "spotlight=connect-posting-source";
    render(<CreatePostPage />);
    const button = screen.getByRole("button", { name: /connect posting source/i });
    expect(button.className).toContain("spotlight-flash");
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create", { scroll: false });
  });

  it("?tab=campaigns&spotlight=campaign-tab flashes the Campaigns tab button and preserves ?tab= on cleanup", () => {
    mockSearch = "tab=campaigns&spotlight=campaign-tab";
    render(<CreatePostPage />);
    const tab = screen.getByRole("button", { name: "Campaigns" });
    expect(tab.className).toContain("spotlight-flash");
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create?tab=campaigns", { scroll: false });
  });

  it("an unrelated spotlight id flashes nothing", () => {
    mockSearch = "spotlight=something-else";
    render(<CreatePostPage />);
    expect(screen.getByRole("button", { name: /connect posting source/i }).className).not.toContain(
      "spotlight-flash",
    );
    expect(screen.getByRole("button", { name: "Campaigns" }).className).not.toContain("spotlight-flash");
    expect(replaceSpy).not.toHaveBeenCalled();
  });
});
