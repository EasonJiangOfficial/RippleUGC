// @vitest-environment jsdom
/**
 * AppLayout — the two client-side gates a community-link creator must clear:
 *
 *   1. Unauthenticated visit to a protected page (e.g. a community invite
 *      link deep-linking to /community-view/[communityId]) must preserve the
 *      destination as `?callbackUrl=` on the /login redirect, not drop it —
 *      otherwise a fresh sign-in strands the invitee on their generic account
 *      home instead of the community they were invited to.
 *   2. An authenticated creator on /community-view/[communityId] must NOT be
 *      bounced just because `onboardingCompleted` is still false — the invite
 *      is useless if it lands them away from the community.
 *   3. Creators with `onboardingCompleted=false` auto-complete that flag and
 *      land on Auto Poster (`/posts/create`); brands still go to
 *      `/onboarding/brand`.
 *
 * Every non-essential child (Sidebar, banners, gates, toasts) is mocked to a
 * trivial passthrough so this file isolates AppLayout's own redirect effect.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";

const useSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => useSession() }));

// A spy that WRAPS the real safeInternalPath (not a stub) — the "unsafe
// pathname" test below needs to assert the guard actually ran, not just that
// its (coincidentally pre-existing) output landed on plain "/login": bare
// "/login" was already the unconditional pre-fix behavior for every
// unauthenticated visit, so an output-only assertion can't tell "the guard
// ran and produced /login" apart from "the guard was deleted entirely and
// /login is all this code path ever did".
const safeInternalPathMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/safe-redirect", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/safe-redirect")>();
  return {
    safeInternalPath: (raw: string | null | undefined, fallback: string) => {
      safeInternalPathMock(raw, fallback);
      return actual.safeInternalPath(raw, fallback);
    },
  };
});

const push = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
const currentPathname = vi.hoisted(() => ({ value: "/dashboard" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh }),
  usePathname: () => currentPathname.value,
}));

vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const useImpersonationStatus = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => useImpersonationStatus(),
}));

const useAdminImpersonationStatus = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => useAdminImpersonationStatus(),
}));

vi.mock("@/lib/admin/act-as-routing", () => ({
  adminActAsWorkspaceRedirect: () => null,
}));

vi.mock("@/lib/team/workspace", () => ({
  resolveHomeWorkspace: () => null,
  workspaceDashboard: () => "/dashboard",
}));

const isResolvingPendingInviteMock = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/lib/invites/pending-invite-storage", () => ({
  isResolvingPendingInvite: () => isResolvingPendingInviteMock(),
}));

vi.mock("@/components/invites/PendingInviteResolver", () => ({
  PendingInviteResolver: () => null,
}));

vi.mock("@/components/layout/Sidebar", () => ({
  Sidebar: () => null,
  SidebarContent: () => null,
  // V2.1: the light/dark wordmark <img> pair was byte-duplicated in Sidebar
  // and AppLayout, so it was extracted here and AppLayout now imports it. A
  // partial mock omitting it makes AppLayout render `undefined` and every
  // test in this file dies on the same "No RippleWordmark export" error.
  RippleWordmark: () => null,
}));
vi.mock("@/components/layout/useSidebarCollapse", () => ({
  useSidebarCollapse: () => ({ collapsed: false, toggle: vi.fn() }),
}));
vi.mock("@/components/layout/TrialGate", () => ({
  TrialGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/layout/ReconcileGate", () => ({
  ReconcileGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  ImpersonationBanner: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/AdminImpersonationBanner", () => ({
  AdminImpersonationBanner: () => null,
}));
vi.mock("@/components/PreviewRoleBanner", () => ({ PreviewRoleBanner: () => null }));
vi.mock("@/components/StudentViewBanner", () => ({ StudentViewBanner: () => null }));
vi.mock("@/components/help/HelpWidget", () => ({ HelpWidget: () => null }));
vi.mock("@/components/layout/GlobalNotificationBell", () => ({
  GlobalNotificationBell: () => null,
}));
vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => <div>loading</div>,
}));
vi.mock("@/lib/toast-context", () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/ui/ToastWrapper", () => ({ ToastWrapper: () => null }));
vi.mock("@/components/shadcn/sheet", () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SheetContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SheetTitle: () => null,
}));

import { AppLayout } from "@/components/layout/AppLayout";

function notImpersonating() {
  useImpersonationStatus.mockReturnValue({ impersonating: false, loading: false });
  useAdminImpersonationStatus.mockReturnValue({
    impersonating: false,
    target: null,
    loading: false,
  });
}

function jsonRes(body: unknown) {
  return { ok: true, json: async () => body };
}

beforeEach(() => {
  vi.clearAllMocks();
  isResolvingPendingInviteMock.mockReturnValue(false);
  notImpersonating();
  global.fetch = vi.fn() as unknown as typeof fetch;
});

describe("AppLayout — unauthenticated redirect preserves the destination", () => {
  it("appends the current path as callbackUrl for a protected community-view deep link", async () => {
    currentPathname.value = "/community-view/brand-1";
    useSession.mockReturnValue({ data: null, status: "unauthenticated" });

    render(<AppLayout>content</AppLayout>);

    await waitFor(() =>
      expect(push).toHaveBeenCalledWith(
        "/login?callbackUrl=%2Fcommunity-view%2Fbrand-1",
      ),
    );
  });

  it("falls back to a bare /login when the router-reported pathname is somehow unsafe (defense in depth)", async () => {
    // usePathname() never legitimately returns an open-redirect payload, but
    // AppLayout still runs it through safeInternalPath rather than trusting
    // it blindly — this proves that fallback branch (no callbackUrl) instead
    // of composing an unsafe URL.
    currentPathname.value = "//evil.example.com";
    useSession.mockReturnValue({ data: null, status: "unauthenticated" });

    render(<AppLayout>content</AppLayout>);

    await waitFor(() => expect(push).toHaveBeenCalledWith("/login"));
    // The output assertion above is satisfied by ANY code that always pushes
    // bare "/login" for an unauthenticated visit — which was the entire
    // pre-fix behavior, callbackUrl or not. Pin the guard itself: AppLayout
    // must have actually run the pathname through safeInternalPath (which is
    // what turns this unsafe value into the "" fallback) rather than never
    // consulting it at all.
    expect(safeInternalPathMock).toHaveBeenCalledWith("//evil.example.com", "");
  });
});

describe("AppLayout — onboarding-completion bounce", () => {
  it("does NOT redirect an authenticated community-view visitor to onboarding, even with onboardingCompleted=false", async () => {
    currentPathname.value = "/community-view/brand-1";
    useSession.mockReturnValue({
      data: { user: { id: "u1", role: "CREATOR" } },
      status: "authenticated",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonRes({ onboardingCompleted: false, role: "CREATOR" }),
    );

    render(<AppLayout>content</AppLayout>);

    // Give the (absent) profile-fetch branch a tick to fire if it were going to.
    await new Promise((r) => setTimeout(r, 20));

    expect(global.fetch).not.toHaveBeenCalledWith("/api/user/profile");
    expect(push).not.toHaveBeenCalledWith(expect.stringMatching(/^\/onboarding/));
    expect(push).not.toHaveBeenCalledWith("/posts/create");
  });

  it("auto-completes onboarding and lands creators on Auto Poster when onboardingCompleted=false", async () => {
    currentPathname.value = "/campaigns";
    useSession.mockReturnValue({
      data: { user: { id: "u1", role: "CREATOR" } },
      status: "authenticated",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/user/profile")) {
          return jsonRes({ onboardingCompleted: false, role: "CREATOR" });
        }
        if (url.includes("/api/user/onboarding-complete")) {
          return jsonRes({ success: true });
        }
        return jsonRes({});
      },
    );

    render(<AppLayout>content</AppLayout>);

    await waitFor(() => expect(push).toHaveBeenCalledWith("/posts/create"));
    expect(push).not.toHaveBeenCalledWith("/onboarding");
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/user/onboarding-complete",
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("does not re-push Auto Poster when the incomplete creator is already there", async () => {
    currentPathname.value = "/posts/create";
    useSession.mockReturnValue({
      data: { user: { id: "u1", role: "CREATOR" } },
      status: "authenticated",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/user/profile")) {
          return jsonRes({ onboardingCompleted: false, role: "CREATOR" });
        }
        return jsonRes({ success: true });
      },
    );

    render(<AppLayout>content</AppLayout>);

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/user/onboarding-complete",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    expect(push).not.toHaveBeenCalledWith("/posts/create");
    expect(push).not.toHaveBeenCalledWith("/onboarding");
  });

  it("does NOT redirect a BRAND-role seat on /editor when onboardingCompleted=false", async () => {
    // /onboarding/brand is the org owner's tour. A staff seat cannot finish
    // it, so the org-onboarding gate must leave /editor alone.
    currentPathname.value = "/editor";
    useSession.mockReturnValue({
      data: { user: { id: "seat-1", role: "BRAND" } },
      status: "authenticated",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonRes({ onboardingCompleted: false, role: "BRAND" }),
    );

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 20));

    expect(global.fetch).not.toHaveBeenCalledWith("/api/user/profile");
    expect(push).not.toHaveBeenCalledWith("/onboarding/brand");
  });

  it("does NOT redirect a BRAND-role seat on /va when onboardingCompleted=false", async () => {
    currentPathname.value = "/va";
    useSession.mockReturnValue({
      data: { user: { id: "seat-1", role: "BRAND" } },
      status: "authenticated",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonRes({ onboardingCompleted: false, role: "BRAND" }),
    );

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 20));

    expect(global.fetch).not.toHaveBeenCalledWith("/api/user/profile");
    expect(push).not.toHaveBeenCalledWith("/onboarding/brand");
  });

  it("still redirects brands to /onboarding/brand when onboardingCompleted=false", async () => {
    currentPathname.value = "/brand/dashboard";
    useSession.mockReturnValue({
      data: { user: { id: "b1", role: "BRAND" } },
      status: "authenticated",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonRes({ onboardingCompleted: false, role: "BRAND" }),
    );

    render(<AppLayout>content</AppLayout>);

    await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding/brand"));
    expect(push).not.toHaveBeenCalledWith("/posts/create");
    expect(global.fetch).not.toHaveBeenCalledWith(
      "/api/user/onboarding-complete",
      expect.anything(),
    );
  });

  /**
   * Admins are never forced through onboarding.
   *
   * `adminRole` (the /admin permission) and `plan: "ADMIN"` (the billing tier)
   * are INDEPENDENT columns — either is set without the other in practice — so
   * both must open the gate. Checking one silently half-works, and "I made the
   * user an admin but it still bounces me" is exactly the confusion that
   * prompted this.
   *
   * The BRAND cases are the ones that matter: a creator is auto-completed and
   * landed on Auto Poster anyway, so only a brand can actually be trapped in a
   * wizard on every page load.
   */
  describe("admins bypass onboarding", () => {
    const brandSession = {
      data: { user: { id: "b1", role: "BRAND" } },
      status: "authenticated" as const,
    };

    it("does NOT redirect a BRAND with adminRole=ADMIN, even with onboardingCompleted=false", async () => {
      currentPathname.value = "/brand/dashboard";
      useSession.mockReturnValue(brandSession);
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        jsonRes({ onboardingCompleted: false, role: "BRAND", adminRole: "ADMIN" }),
      );

      render(<AppLayout>content</AppLayout>);

      await waitFor(() => expect(global.fetch).toHaveBeenCalledWith("/api/user/profile"));
      expect(push).not.toHaveBeenCalledWith("/onboarding/brand");
    });

    /**
     * INVERTED after a stop-gate review. The first version of this test
     * asserted plan="ADMIN" alone opened the gate. That was wrong.
     *
     * plan="ADMIN" is the "admin-override sentinel" (lib/trial-gate.ts:46) — a
     * COMP. It is how an operator hands a partner, friend or test user a free
     * unlimited account, and it confers no admin powers whatsoever: admin
     * access is granted by adminRole (app/api/admin/route.ts:5), and the two
     * are independent fields on the admin PATCH.
     *
     * So a comped brand is an ORDINARY USER who still needs to be onboarded.
     * Letting the comp skip setup would leave them in a half-configured
     * account, which is the opposite of the favour the comp was meant to be.
     */
    it("DOES redirect a comped brand (plan=ADMIN, adminRole=USER) — a comp is not a role", async () => {
      currentPathname.value = "/brand/dashboard";
      useSession.mockReturnValue(brandSession);
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        jsonRes({
          onboardingCompleted: false,
          role: "BRAND",
          plan: "ADMIN",
          adminRole: "USER",
        }),
      );

      render(<AppLayout>content</AppLayout>);

      await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding/brand"));
    });

    it("does NOT silently mark onboarding complete — revoking admin must restore the gate", async () => {
      // The bypass is a READ-TIME decision, never a write. If it stamped the
      // flag, demoting an admin would leave a permanently-skipped account whose
      // onboardingCompleted lies about what actually happened.
      currentPathname.value = "/brand/dashboard";
      useSession.mockReturnValue(brandSession);
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        jsonRes({ onboardingCompleted: false, role: "BRAND", adminRole: "ADMIN" }),
      );

      render(<AppLayout>content</AppLayout>);

      await waitFor(() => expect(global.fetch).toHaveBeenCalledWith("/api/user/profile"));
      expect(global.fetch).not.toHaveBeenCalledWith(
        "/api/user/onboarding-complete",
        expect.anything(),
      );
    });

    it("a NON-admin brand is still redirected — proves the assertions above are not vacuous", async () => {
      currentPathname.value = "/brand/dashboard";
      useSession.mockReturnValue(brandSession);
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        jsonRes({
          onboardingCompleted: false,
          role: "BRAND",
          adminRole: "USER",
          plan: "PRO",
        }),
      );

      render(<AppLayout>content</AppLayout>);

      await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding/brand"));
    });
  });
});
