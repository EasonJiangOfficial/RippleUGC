// @vitest-environment jsdom
/**
 * Referrals lives in the profile/account menu, not the main sidebar nav.
 * Audience matches the old creatorExtendedNavigation gate.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { CreatorOnboardingStep } from "@/lib/creator/onboarding-roadmap-shared";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } =
            props;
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
  usePathname: () => "/posts/create",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => mockUseSession() }));
vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
vi.mock("@/lib/theme-context", () => ({
  useTheme: () => ({ theme: "dark", toggle: vi.fn() }),
}));

const mockToast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => mockToast }));

let mockImpersonation = {
  impersonating: false,
  name: null as string | null,
  image: null as string | null,
};
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => mockImpersonation,
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({
    impersonating: false,
    target: null,
    loading: false,
  }),
}));

const completeSteps: CreatorOnboardingStep[] = [
  {
    id: "campaign",
    title: "Set up your campaign",
    description: "d",
    href: "/campaigns",
    completed: true,
    skipped: false,
  },
  {
    id: "drive",
    title: "Connect posting source",
    description: "d",
    href: "/posts/create",
    completed: true,
    skipped: true,
  },
  {
    id: "accounts",
    title: "Connect your accounts",
    description: "d",
    href: "/accounts",
    completed: true,
    skipped: false,
  },
  {
    id: "plan",
    title: "Plan your first week",
    description: "d",
    href: "/posts/create",
    completed: true,
    skipped: false,
  },
  {
    id: "publish",
    title: "Publish your first video",
    description: "d",
    href: "/posts/create",
    completed: true,
    skipped: false,
  },
];

let mockRoadmapSteps: CreatorOnboardingStep[] = completeSteps;
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({
    roadmap: { steps: mockRoadmapSteps },
    loading: false,
    reload: vi.fn(),
  }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

function openUserMenu() {
  fireEvent.click(screen.getByLabelText("User menu"));
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED", "true");
  mockImpersonation = { impersonating: false, name: null, image: null };
  mockRoadmapSteps = completeSteps;
  mockToast.info.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan: "PRO",
            trialUser: false,
            trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
          }),
      }),
    ),
  );
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "creator-1",
        role: "CREATOR",
        name: "Jamie Creator",
        email: "jamie@example.com",
      },
    },
    status: "authenticated",
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Sidebar — Referrals in profile menu", () => {
  it("does not put Referrals in the main sidebar nav", () => {
    render(<SidebarContent onNavigate={vi.fn()} />);
    const nav = screen.getByTestId("sidebar-nav");
    expect(nav).not.toHaveTextContent("Referrals");
  });

  it("shows Referrals inside the user profile menu for creators", () => {
    render(<SidebarContent onNavigate={vi.fn()} />);
    openUserMenu();
    const link = screen.getByRole("link", { name: /Referrals/i });
    expect(link).toHaveAttribute("href", "/referrals");
  });

  it("hides Referrals when the program flag is off", () => {
    vi.stubEnv("NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED", "false");
    render(<SidebarContent onNavigate={vi.fn()} />);
    openUserMenu();
    expect(screen.queryByRole("link", { name: /Referrals/i })).toBeNull();
  });

  it("hides Referrals while impersonating", () => {
    mockImpersonation = {
      impersonating: true,
      name: "Target Creator",
      image: null,
    };
    render(<SidebarContent onNavigate={vi.fn()} />);
    openUserMenu();
    expect(screen.queryByRole("link", { name: /Referrals/i })).toBeNull();
  });

  it("hides Referrals for brand-only sessions without creator enabled", () => {
    mockUseSession.mockReturnValue({
      data: {
        user: {
          id: "brand-1",
          role: "BRAND",
          orgType: "BRAND",
          isCreatorEnabled: false,
          name: "Acme Brand",
          email: "brand@example.com",
        },
      },
      status: "authenticated",
    });
    render(<SidebarContent onNavigate={vi.fn()} />);
    openUserMenu();
    expect(screen.queryByRole("link", { name: /Referrals/i })).toBeNull();
  });

  it("locks Referrals until the plan onboarding step is done", () => {
    mockRoadmapSteps = completeSteps.map((s) =>
      s.id === "plan" ? { ...s, completed: false, skipped: false } : s,
    );
    render(<SidebarContent onNavigate={vi.fn()} />);
    openUserMenu();
    const link = screen.getByRole("link", { name: /Referrals/i });
    expect(link).toHaveAttribute("href", "#");
    expect(link).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(link);
    expect(mockToast.info).toHaveBeenCalledWith(
      expect.stringMatching(/Referrals — Locked — Plan your first week/),
    );
  });
});
