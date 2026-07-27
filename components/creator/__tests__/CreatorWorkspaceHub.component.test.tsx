// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreatorWorkspaceHub, currentWeekStart } from "../CreatorWorkspaceHub";

vi.mock("@/components/creator/CreatorOnboardingRoadmapCard", () => ({
  CreatorOnboardingRoadmapCard: ({
    compact,
    alwaysShow,
  }: {
    compact?: boolean;
    alwaysShow?: boolean;
  }) => (
    <div data-testid="onboarding-roadmap">
      {compact ? "compact" : "full"}
      {alwaysShow ? " always" : ""}
    </div>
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

// CreatorWorkspaceHub now surfaces hide-failures via the app toast (F3). The
// component renders outside a ToastProvider in these unit tests, so stub the
// actions and capture `error` to assert failures are surfaced.
const { toastError, toastSuccess } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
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

  // 2026-07-22 dual-roadmap fix: a community member (onboarding already
  // complete) must see BOTH their own roadmap AND their community's — not
  // just the community one.
  it("community member with onboarding complete sees BOTH their own roadmap and the community roadmap", async () => {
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
          return { ok: true, json: async () => ({ summaries: [{ communityId: "c1" }] }) };
        }
        return { ok: true, json: async () => ({}) };
      }) as unknown as typeof fetch,
    );
    render(<CreatorWorkspaceHub />);

    await waitFor(() => {
      expect(screen.getByTestId("roadmap-next-up")).toBeInTheDocument();
    });
    // The own-roadmap card is passed alwaysShow (not hidden even though
    // onboarding is done + the tab renders compact) precisely because this
    // creator has ≥1 visible community roadmap.
    expect(screen.getByTestId("onboarding-roadmap")).toHaveTextContent("compact always");
  });

  // Multi-community: "both roadmaps" generalizes to ALL communities the
  // creator belongs to, not just one — RoadmapNextUpCard itself renders one
  // card per summary entry returned by the API (verified end-to-end,
  // real component, in RoadmapNextUpCard.component.test.tsx). Here we pin
  // that the Hub's own alwaysShow wiring still fires correctly with >1
  // community in the summaries payload.
  it("multi-community member (2 communities, onboarding complete) still gets alwaysShow on their own roadmap", async () => {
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
          return {
            ok: true,
            json: async () => ({
              summaries: [{ communityId: "c1" }, { communityId: "c2" }],
            }),
          };
        }
        return { ok: true, json: async () => ({}) };
      }) as unknown as typeof fetch,
    );
    render(<CreatorWorkspaceHub />);

    await waitFor(() => {
      expect(screen.getByTestId("onboarding-roadmap")).toHaveTextContent("compact always");
    });
    expect(screen.getByTestId("roadmap-next-up")).toBeInTheDocument();
  });

  // Regression pin: a NON-community creator's own-roadmap behavior is
  // untouched by the 2026-07-22 fix — with zero community roadmaps the whole
  // tab still disappears exactly like before (see the "hides the Roadmap
  // tab when no roadmap is assigned" test below), so `alwaysShow` never even
  // gets a chance to matter for a solo creator.
  it("solo creator (zero community roadmaps, onboarding complete) never receives alwaysShow — the tab just disappears as before", async () => {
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
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /roadmap/i })).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("onboarding-roadmap")).not.toBeInTheDocument();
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

  it("F2 mount-race: while visibility is STILL LOADING the gated card never mounts (so its own fetch never fires); the onboarding card still renders in focus mode", async () => {
    // The hook fails OPEN to {roadmap:true,todos:true} during load, but
    // `loading` is true — the gated RoadmapNextUpCard must NOT mount yet. If it
    // did, its mount effect would fire /api/community/member/roadmap-summaries
    // and flash a block that the delayed visibility response then hides.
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
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: true, todos: true },
      loading: true, // visibility fetch still pending
      reload: vi.fn(),
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ summaries: [] }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { rerender } = render(<CreatorWorkspaceHub />);

    // Onboarding checklist renders even while visibility loads (focus mode).
    expect(screen.getByTestId("onboarding-roadmap")).toBeInTheDocument();
    // Gated community card suppressed while loading — the mount-race guard.
    expect(screen.queryByTestId("roadmap-next-up")).not.toBeInTheDocument();
    // The hub also fired no data fetch for the still-loading block.
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("roadmap-summaries"),
    );

    // Visibility resolves to HIDDEN → the card must STILL never mount.
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: false, todos: true },
      loading: false,
      reload: vi.fn(),
    });
    rerender(<CreatorWorkspaceHub />);
    await waitFor(() => {
      expect(screen.getByTestId("onboarding-roadmap")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("roadmap-next-up")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("roadmap-summaries"),
    );
  });

  it("F3: a NON-2xx hide PATCH surfaces an error toast and does NOT re-resolve visibility (no reload-as-if-saved)", async () => {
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
        // Server rejected the save.
        return { ok: false, status: 500, json: async () => ({ error: "Server error" }) };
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
      expect(toastError).toHaveBeenCalledWith("Server error");
    });
    // The failure must NOT reload visibility (that would read as "saved").
    expect(reload).not.toHaveBeenCalled();
  });

  it("F3: a NETWORK REJECT on the hide PATCH is handled (error toast, no reload, no unhandled rejection)", async () => {
    const reload = vi.fn();
    mockUseVisibility.mockReturnValue({
      visibility: { roadmap: true, todos: true },
      loading: false,
      reload,
    });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("roadmap-summaries")) {
        return { ok: true, json: async () => ({ summaries: [{ communityId: "c1" }] }) };
      }
      if (url === "/api/user/profile" && init?.method === "PATCH") {
        throw new Error("network down");
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    try {
      const user = userEvent.setup();
      render(<CreatorWorkspaceHub />);

      await waitFor(() => {
        expect(screen.getByTestId("hide-roadmap-block")).toBeInTheDocument();
      });
      await user.click(screen.getByTestId("hide-roadmap-block"));

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "Couldn't hide that block — please try again.",
        );
      });
      expect(reload).not.toHaveBeenCalled();
      // Give any stray rejection a tick to surface, then assert none did.
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("Dashboard focusMode wiring", () => {
  it("dashboard never renders the hub (moved to Auto Poster) — focus mode shows the pointer copy", async () => {
    vi.resetModules();

    vi.doMock("next-auth/react", () => ({
      useSession: () => ({ data: { user: { name: "Test User" } } }),
    }));
    vi.doMock("next/navigation", () => ({
      useSearchParams: () => new URLSearchParams(),
      usePathname: () => "/dashboard",
      useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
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

    // The hub moved to Auto Poster (/posts/create) — the dashboard renders
    // it in NO mode; focus mode points the creator at Auto Poster instead.
    await screen.findByText(/Complete your roadmap on Auto Poster/);
    expect(screen.queryByTestId("creator-workspace-hub")).not.toBeInTheDocument();
    expect(screen.queryByTestId("onboarding-roadmap-standalone")).not.toBeInTheDocument();
  });
});
