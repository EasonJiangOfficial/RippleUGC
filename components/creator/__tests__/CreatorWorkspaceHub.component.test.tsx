// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreatorWorkspaceHub, currentWeekStart } from "../CreatorWorkspaceHub";

vi.mock("@/components/creator/CreatorOnboardingRoadmapCard", () => ({
  CreatorOnboardingRoadmapCard: ({ compact }: { compact?: boolean }) => (
    <div data-testid="onboarding-roadmap">{compact ? "compact" : "full"}</div>
  ),
}));

vi.mock("@/components/community/RoadmapNextUpCard", () => ({
  RoadmapNextUpCard: () => <div data-testid="roadmap-next-up">Community roadmaps</div>,
}));

vi.mock("@/components/community/CreatorTodoCard", () => ({
  CreatorTodoCard: () => <div data-testid="assigned-todos">Assigned to-dos</div>,
}));

vi.mock("@/components/community/MyTodosCard", () => ({
  MyTodosCard: () => <div data-testid="my-todos">My to-dos</div>,
}));

vi.mock("@/components/community/AssignedWeeklyGoalsCard", () => ({
  AssignedWeeklyGoalsCard: () => <div data-testid="assigned-goals">Assigned goals</div>,
}));

vi.mock("@/components/community/MyWeeklyGoalsCard", () => ({
  MyWeeklyGoalsCard: () => <div data-testid="my-goals">My goals</div>,
}));

const mockUseRoadmap = vi.fn(() => ({
  roadmap: {
    done: 1,
    total: 5,
    focusMode: false,
    steps: [],
    trail: [],
    pct: 20,
    nextStep: null,
    requiresDrive: false,
    driveLinked: false,
    effectivePlan: "FREE",
  },
  loading: false,
  reload: vi.fn(),
}));

vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => mockUseRoadmap(),
}));

const mockUseVisibility = vi.fn(() => ({
  visibility: { roadmap: true, todos: true },
  loading: false,
  reload: vi.fn(),
}));
vi.mock("@/components/creator/useDashboardBlockVisibility", () => ({
  useDashboardBlockVisibility: () => mockUseVisibility(),
}));

const emptyCountsFetch = vi.fn(async (url: string) => {
  if (url.includes("roadmap-summaries")) {
    return { ok: true, json: async () => ({ summaries: [{ communityId: "c1" }] }) };
  }
  if (url.includes("member/todos")) {
    return { ok: true, json: async () => ({ summaries: [{ total: 2, done: 1 }] }) };
  }
  if (url.includes("self-todos")) {
    return { ok: true, json: async () => ({ todos: [{ completedAt: null }] }) };
  }
  if (url.includes("member/weekly-goals")) {
    return { ok: true, json: async () => ({ summaries: [{ goals: [{ completedAt: null }] }] }) };
  }
  if (url.includes("/api/community/weekly-goals")) {
    // weekStartDate must be THIS week's Monday — the hub filters personal
    // goals to the current week, so a hardcoded date rots every Monday
    // (a literal "2026-07-06" here went red the moment the week rolled).
    return {
      ok: true,
      json: async () => ({
        goals: [{ weekStartDate: currentWeekStart(), completedAt: null }],
      }),
    };
  }
  return { ok: true, json: async () => ({}) };
});

describe("CreatorWorkspaceHub", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: true, todos: true },
      loading: false,
      reload: vi.fn(),
    });
    mockUseRoadmap.mockReturnValue({
      roadmap: {
        done: 1,
        total: 5,
        focusMode: false,
        steps: [],
        trail: [],
        pct: 20,
        nextStep: null,
        requiresDrive: false,
        driveLinked: false,
        effectivePlan: "FREE",
      },
      loading: false,
      reload: vi.fn(),
    });
    vi.stubGlobal("fetch", emptyCountsFetch as unknown as typeof fetch);
  });

  it("renders three tabs", async () => {
    render(<CreatorWorkspaceHub />);
    expect(screen.getByRole("button", { name: /roadmap/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /to-dos/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /weekly goals/i })).toBeInTheDocument();
  });

  it("focusMode shows onboarding and community roadmaps without todos/goals tabs", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("roadmap-summaries")) {
        return { ok: true, json: async () => ({ summaries: [{ communityId: "c1" }] }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    mockUseRoadmap.mockReturnValue({
      roadmap: {
        done: 0,
        total: 5,
        focusMode: true,
        steps: [],
        trail: [],
        pct: 0,
        nextStep: null,
        requiresDrive: false,
        driveLinked: false,
        effectivePlan: "FREE",
      },
      loading: false,
      reload: vi.fn(),
    });

    render(<CreatorWorkspaceHub />);

    expect(screen.getByTestId("onboarding-roadmap")).toHaveTextContent("full");
    await waitFor(() => {
      expect(screen.getByTestId("roadmap-next-up")).toBeInTheDocument();
    });
    expect(screen.queryByRole("navigation", { name: /creator workspace/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /to-dos/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /weekly goals/i })).not.toBeInTheDocument();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("roadmap-summaries"));
      expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("member/todos"));
      expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("self-todos"));
      expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("weekly-goals"));
    });
  });

  it("clicking tabs switches visible panel", async () => {
    const user = userEvent.setup();
    render(<CreatorWorkspaceHub />);

    expect(screen.getByTestId("onboarding-roadmap")).toHaveTextContent("compact");
    expect(screen.getByTestId("roadmap-next-up")).toBeInTheDocument();
    expect(screen.queryByTestId("my-todos")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /to-dos/i }));
    expect(screen.getByTestId("assigned-todos")).toBeInTheDocument();
    expect(screen.getByTestId("my-todos")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-next-up")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /weekly goals/i }));
    expect(screen.getByTestId("assigned-goals")).toBeInTheDocument();
    expect(screen.getByTestId("my-goals")).toBeInTheDocument();
    expect(screen.queryByTestId("my-todos")).not.toBeInTheDocument();
  });

  it("shows badge counts on tabs", async () => {
    render(<CreatorWorkspaceHub />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /roadmap/i }).textContent).toMatch(/4/);
    });
    expect(screen.getByRole("button", { name: /to-dos/i }).textContent).toMatch(/2/);
    expect(screen.getByRole("button", { name: /weekly goals/i }).textContent).toMatch(/2/);
  });

  it("defaults to todos tab when onboarding complete and todos exist", async () => {
    mockUseRoadmap.mockReturnValue({
      roadmap: {
        done: 5,
        total: 5,
        focusMode: false,
        steps: [],
        trail: [],
        pct: 100,
        nextStep: null,
        requiresDrive: false,
        driveLinked: false,
        effectivePlan: "FREE",
      },
      loading: false,
      reload: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("roadmap-summaries")) {
          return { ok: true, json: async () => ({ summaries: [] }) };
        }
        if (url.includes("member/todos")) {
          return { ok: true, json: async () => ({ summaries: [{ total: 2, done: 0 }] }) };
        }
        if (url.includes("self-todos")) {
          return { ok: true, json: async () => ({ todos: [] }) };
        }
        if (url.includes("member/weekly-goals")) {
          return { ok: true, json: async () => ({ summaries: [] }) };
        }
        if (url.includes("/api/community/weekly-goals")) {
          return { ok: true, json: async () => ({ goals: [] }) };
        }
        return { ok: true, json: async () => ({}) };
      }) as unknown as typeof fetch,
    );
    render(<CreatorWorkspaceHub />);
    await waitFor(() => {
      expect(screen.getByTestId("assigned-todos")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("roadmap-next-up")).not.toBeInTheDocument();
  });

  it("hides the Roadmap tab when no roadmap is assigned (onboarding complete, zero summaries)", async () => {
    mockUseRoadmap.mockReturnValue({
      roadmap: {
        done: 5,
        total: 5,
        focusMode: false,
        steps: [],
        trail: [],
        pct: 100,
        nextStep: null,
        requiresDrive: false,
        driveLinked: false,
        effectivePlan: "FREE",
      },
      loading: false,
      reload: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ summaries: [], todos: [], goals: [] }) })) as unknown as typeof fetch,
    );
    render(<CreatorWorkspaceHub />);
    // Roadmap has nothing to show → the tab itself disappears; the remaining
    // tabs stay usable and the active panel snaps off the hidden tab.
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /roadmap/i })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /to-dos/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /weekly goals/i })).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-next-up")).not.toBeInTheDocument();
    expect(screen.getByTestId("assigned-todos")).toBeInTheDocument();
  });

  it("hides the Roadmap tab when every community roadmap card was dismissed (completed → dismissed)", async () => {
    mockUseRoadmap.mockReturnValue({
      roadmap: {
        done: 5,
        total: 5,
        focusMode: false,
        steps: [],
        trail: [],
        pct: 100,
        nextStep: null,
        requiresDrive: false,
        driveLinked: false,
        effectivePlan: "FREE",
      },
      loading: false,
      reload: vi.fn(),
    });
    // The summaries endpoint still returns the (completed) roadmap, but its
    // card was dismissed — the hub must not keep an empty tab alive.
    window.localStorage.setItem("ripple:roadmapCardDismissed:c1", "1");
    try {
      render(<CreatorWorkspaceHub />);
      await waitFor(() => {
        expect(screen.queryByRole("button", { name: /roadmap/i })).not.toBeInTheDocument();
      });
      expect(screen.getByRole("button", { name: /to-dos/i })).toBeInTheDocument();
    } finally {
      window.localStorage.removeItem("ripple:roadmapCardDismissed:c1");
    }
  });
});

describe("CreatorWorkspaceHub — dashboard-blocks visibility (2026-07-17)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseRoadmap.mockReturnValue({
      roadmap: {
        done: 1,
        total: 5,
        focusMode: false,
        steps: [],
        trail: [],
        pct: 20,
        nextStep: null,
        requiresDrive: false,
        driveLinked: false,
        effectivePlan: "FREE",
      },
      loading: false,
      reload: vi.fn(),
    });
  });

  it("roadmap hidden (org or self) → Roadmap tab disappears AND its data fetch is skipped", async () => {
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: false, todos: true },
      loading: false,
      reload: vi.fn(),
    });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("member/todos")) {
        return { ok: true, json: async () => ({ summaries: [{ total: 2, done: 1 }] }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    render(<CreatorWorkspaceHub />);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /roadmap/i })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /to-dos/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /weekly goals/i })).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-next-up")).not.toBeInTheDocument();
    // The dead-fetch standard: no request for the hidden block's data.
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("roadmap-summaries"));
  });

  it("todos+weekly-goals hidden (org or self) → both tabs disappear AND every one of their data fetches is skipped", async () => {
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: true, todos: false },
      loading: false,
      reload: vi.fn(),
    });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("roadmap-summaries")) {
        return { ok: true, json: async () => ({ summaries: [{ communityId: "c1" }] }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    render(<CreatorWorkspaceHub />);

    await waitFor(() => {
      expect(screen.getByTestId("roadmap-next-up")).toBeInTheDocument();
    });
    // Only ONE tab worth of content left (roadmap) → the tab nav itself
    // doesn't render (visibleTabs.length > 1 gate), same as any other
    // single-visible-tab case; the content shows directly.
    expect(screen.queryByRole("navigation", { name: /creator workspace/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /to-dos/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /weekly goals/i })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("member/todos"));
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("self-todos"));
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("member/weekly-goals"));
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/api/community/weekly-goals"));
  });

  it("both blocks hidden → the hub renders nothing", async () => {
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: false, todos: false },
      loading: false,
      reload: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch,
    );
    const { container } = render(<CreatorWorkspaceHub />);
    await waitFor(() => {
      expect(container).toBeEmptyDOMElement();
    });
  });

  it("clicking the roadmap 'Hide from my dashboard' affordance PATCHes /api/user/profile and re-resolves visibility", async () => {
    const reload = vi.fn();
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: true, todos: true },
      loading: false,
      reload,
    });
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("roadmap-summaries")) {
        return { ok: true, json: async () => ({ summaries: [{ communityId: "c1" }] }) };
      }
      if (url === "/api/user/profile" && init?.method === "PATCH") {
        return { ok: true, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<CreatorWorkspaceHub />);

    await waitFor(() => {
      expect(screen.getByTestId("hide-roadmap-block")).toBeInTheDocument();
    });
    await user.click(screen.getByTestId("hide-roadmap-block"));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/user/profile",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ hideDashboardRoadmap: true }),
        }),
      );
    });
    expect(reload).toHaveBeenCalled();
  });

  it("the self-hide affordance is NEVER shown during onboarding focus mode", async () => {
    mockUseRoadmap.mockReturnValue({
      roadmap: {
        done: 0,
        total: 5,
        focusMode: true,
        steps: [],
        trail: [],
        pct: 0,
        nextStep: null,
        requiresDrive: false,
        driveLinked: false,
        effectivePlan: "FREE",
      },
      loading: false,
      reload: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ summaries: [] }) })) as unknown as typeof fetch,
    );
    render(<CreatorWorkspaceHub />);
    await waitFor(() => {
      expect(screen.getByTestId("onboarding-roadmap")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("hide-roadmap-block")).not.toBeInTheDocument();
  });

  it("org-disabled + creator-self-preference-shown still hidden — org wins (rendered result of the resolver; resolver logic itself is unit-tested in lib/creator/__tests__/dashboard-block-visibility.test.ts)", async () => {
    // The hook returns the ALREADY-RESOLVED combined value — this pins that
    // the hub trusts it as final (does not re-derive/override it).
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: false, todos: true },
      loading: false,
      reload: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ summaries: [{ communityId: "c1" }] }) })) as unknown as typeof fetch,
    );
    render(<CreatorWorkspaceHub />);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /roadmap/i })).not.toBeInTheDocument();
    });
  });
});

describe("Dashboard focusMode wiring", () => {
  it("hub is not rendered from dashboard when focusMode is true", async () => {
    vi.resetModules();

    vi.doMock("next-auth/react", () => ({
      useSession: () => ({ data: { user: { name: "Test User" } } }),
    }));
    vi.doMock("next/navigation", () => ({
      useSearchParams: () => new URLSearchParams(),
    }));
    vi.doMock("@/lib/toast-context", () => ({
      useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
    }));
    vi.doMock("@/lib/community/use-impersonation", () => ({
      useImpersonationStatus: () => ({ impersonating: false, name: null }),
    }));
    vi.doMock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
      useCreatorOnboardingRoadmap: () => ({
        roadmap: {
          done: 0,
          total: 5,
          focusMode: true,
          steps: [],
          trail: [],
          pct: 0,
          nextStep: { id: "campaign", title: "Campaign", description: "", href: "/campaigns", completed: false, skipped: false },
          requiresDrive: false,
          driveLinked: false,
          effectivePlan: "FREE",
        },
        loading: false,
        reload: vi.fn(),
      }),
    }));
    vi.doMock("@/components/creator/CreatorWorkspaceHub", () => ({
      CreatorWorkspaceHub: () => <div data-testid="creator-workspace-hub">Hub</div>,
    }));
    vi.doMock("@/components/creator/CreatorOnboardingRoadmapCard", () => ({
      CreatorOnboardingRoadmapCard: () => <div data-testid="onboarding-roadmap-in-hub">Onboarding</div>,
    }));
    vi.doMock("@/components/ui/Confetti", () => ({
      Confetti: () => null,
    }));
    vi.doMock("@/components/dashboard/ExpiredTokenBanner", () => ({
      ExpiredTokenBanner: () => null,
    }));
    vi.doMock("@/components/dashboard/ConsistencyHeatmap", () => ({
      ConsistencyHeatmap: () => null,
    }));
    vi.doMock("next/dynamic", () => ({
      default: () => () => null,
    }));
    vi.doMock("framer-motion", async () => {
      const ReactMod = await import("react");
      const passthrough = ({ children, ...props }: Record<string, unknown>) =>
        ReactMod.createElement("div", props, children as React.ReactNode);
      return {
        motion: new Proxy({}, {
          get: () => passthrough,
        }),
        AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
        useMotionValue: () => ({ set: vi.fn() }),
        useSpring: () => ({ on: () => vi.fn() }),
      };
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/api/dashboard")) {
          return {
            ok: true,
            json: async () => ({
              scheduledCount: 0,
              publishedToday: 0,
              publishedThisWeek: 0,
              failedTotal: 0,
              totalPosted: 0,
              totalViews: 0,
              totalLikes: 0,
              totalComments: 0,
              platformPostCount: 0,
              totalEarnings: 0,
              instagramViews: 0,
              tiktokViews: 0,
              youtubeViews: 0,
              refreshCount: 0,
              maxRefreshes: 3,
              canRefresh: true,
              recentPosts: [],
              campaigns: [],
            }),
          };
        }
        return { ok: true, json: async () => ({}) };
      }) as unknown as typeof fetch,
    );

    const { default: DashboardPage } = await import("@/app/dashboard/page");
    render(<DashboardPage />);

    expect(await screen.findByTestId("creator-workspace-hub")).toBeInTheDocument();
    expect(screen.queryByTestId("onboarding-roadmap-standalone")).not.toBeInTheDocument();
  });
});
