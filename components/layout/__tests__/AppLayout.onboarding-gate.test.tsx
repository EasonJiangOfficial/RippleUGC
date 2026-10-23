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
 *   3. Creators whose ROADMAP is unfinished land on `/roadmap`; brands still
 *      go to `/onboarding/brand`.
 *
 *      ⛔ REVERSED 2026-08-26. This used to read "Creators with
 *      `onboardingCompleted=false` auto-complete that flag and land on Auto
 *      Poster (`/posts/create`)". The owner reversed it: *"when the user whos
 *      not onboarded yet or hasnt completed it yet logs in they should land on
 *      onboarding page"*. The FLAG half survives verbatim — it is still
 *      PATCHed, and the tests below still assert that — but it is no longer
 *      what decides the redirect, because it is set on first app load and so
 *      drifts from the six live predicates. See `creatorOnboardingBounce`.
 *
 * Every non-essential child (Sidebar, banners, gates, toasts) is mocked to a
 * trivial passthrough so this file isolates AppLayout's own redirect effect.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { buildCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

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

/**
 * Did AppLayout bounce the creator to the roadmap?
 *
 * ⛳ MATCHED ON THE PATHNAME, NOT THE WHOLE STRING (2026-09-06). The bounce now
 * carries the origin — `router.replace("/roadmap?from=%2Fdashboard")` — so the
 * roadmap page can say WHICH surface is not open yet. The old assertions were
 * `toHaveBeenCalledWith("/roadmap")` exactly, and the query broke the two
 * positive ones LOUDLY. The dozen NEGATIVE ones were the real hazard: they were
 * still green while silently no longer able to catch a bounce at all, because
 * `not.toHaveBeenCalledWith("/roadmap")` is satisfied by a call carrying a
 * query. A "must not bounce" test that cannot see a bounce is worse than no
 * test, so every one of them routes through this instead.
 *
 * The destination is what matters and it has NOT changed; the query is
 * presentation. Both are asserted: the path must be exactly /roadmap.
 */
function bouncedToRoadmap(): boolean {
  return replace.mock.calls.some(
    (call: unknown[]) =>
      typeof call[0] === "string" && (call[0] as string).split("?")[0] === "/roadmap",
  );
}

/** The `?from=` a bounce carried, or null if it did not bounce. */
function bounceOrigin(): string | null {
  const call = replace.mock.calls.find(
    (c: unknown[]) =>
      typeof c[0] === "string" && (c[0] as string).split("?")[0] === "/roadmap",
  );
  if (!call) return null;
  const q = (call[0] as string).split("?")[1] ?? "";
  return new URLSearchParams(q).get("from");
}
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
const timezoneSync = vi.hoisted(() => vi.fn((_props: { userId: string }) => null));
vi.mock("@/components/layout/TimezoneSync", () => ({ TimezoneSync: timezoneSync }));
vi.mock("@/components/layout/GlobalNotificationBell", () => ({
  GlobalNotificationBell: () => null,
}));
const welcomeModal = vi.hoisted(() => vi.fn(() => null));
vi.mock("@/components/creator/WelcomeVideoModal", () => ({ WelcomeVideoModal: welcomeModal }));
vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => <div>loading</div>,
}));
vi.mock("@/lib/toast-context", () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  // The shell mounts TopupReturnCelebration, which reads the toast actions.
  // The stub has to mirror the real module or the whole layout fails to render.
  useToast: () => ({
    success: () => {},
    error: () => {},
    warning: () => {},
    info: () => {},
    dismiss: () => {},
  }),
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

// ── Real roadmaps, not hand-built objects ───────────────────────────────────
// The whole point of this gate is that it reads the SIX LIVE PREDICATES, so
// the fixtures are produced by the real builder from real signal shapes. A
// literal `{ nextStep: null }` would pass while proving nothing about whether
// the predicates still line up.
const blankRoadmap = buildCreatorOnboardingRoadmap({
  campaignCount: 0,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
});
// "FINISHED" MUST KEEP MEANING FINISHED. This fixture is the whole basis of the
// owner's *"after they finish onboarding the onboarding page will go away"* —
// if it stops satisfying the checklist, the bounce case below asserts nothing.
// ⛳ `inspirationVisited: true` ADDED 2026-08-27 for the new "Use the
// inspiration library" step (owner: *"use inspiration library should be a step
// just checking out the inspriatoin library"*).
const finishedRoadmap = buildCreatorOnboardingRoadmap({
  campaignCount: 1,
  accountCount: 1,
  plannedPostCount: 1,
  publishedPostCount: 1,
  inspirationVisited: true,
  // ⛳ ADDED 2026-09-05 with the two steps the owner's videos needed (*"you
  // might need to make more steps on onboarding for some of these"* —
  // `credits.mp4`, `finances.mp4`). "Finished" has to keep meaning finished, or
  // the bounce cases below assert nothing.
  creditsVisited: true,
  financesVisited: true,
});

function mockCreatorSession() {
  useSession.mockReturnValue({
    data: { user: { id: "u1", role: "CREATOR" } },
    status: "authenticated",
  });
}

function mockProfileAndRoadmap(profile: unknown, roadmap: unknown) {
  (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/user/profile")) return jsonRes(profile);
      if (url.includes("/api/creator/onboarding-roadmap")) return jsonRes(roadmap);
      return jsonRes({ success: true });
    },
  );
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
  it("leaves the server login continuation in charge before unfinished onboarding", async () => {
    currentPathname.value = "/auth/continue";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: false }, blankRoadmap);
    render(<AppLayout>checking trial offer</AppLayout>);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/creator/onboarding-roadmap"),
      expect.anything(),
    );
  });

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

  it("still PATCHes the legacy flag when onboardingCompleted=false, and lands the creator on the roadmap", async () => {
    // ⛔ WAS "auto-completes onboarding and lands creators on Auto Poster".
    // SURVIVING PROPERTY (asserted unchanged): the legacy flag is still written
    // exactly once, because other surfaces still eject an org/user row that has
    // it false. WHAT CHANGED: the destination, and — more importantly — what
    // decides it. The creator below has a BLANK roadmap, so `nextStep` is the
    // campaign step and the bounce fires.
    currentPathname.value = "/dashboard";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: false }, blankRoadmap);

    render(<AppLayout>content</AppLayout>);

    await waitFor(() => expect(bouncedToRoadmap()).toBe(true));
    // And it says where they came from, so /roadmap can explain itself rather
    // than appearing for no stated reason (`creatorBounceNotice`).
    expect(bounceOrigin()).toBe("/dashboard");
    expect(push).not.toHaveBeenCalledWith("/onboarding");
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/user/onboarding-complete",
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("does not bounce an unfinished creator off the page their NEXT STEP points at", async () => {
    // ⛔ WAS "does not re-push Auto Poster when the incomplete creator is
    // already there" — a loop guard on one hardcoded path. SURVIVING PROPERTY,
    // now stated as the general rule it always was an instance of: a creator is
    // never bounced off the page they have to be on to make progress. The
    // blank roadmap's next step is the campaign step, so THAT is where they are
    // allowed to stay. Without this the campaign step could never be completed
    // from its own CTA.
    //
    // ⛳ DERIVED FROM THE ROADMAP, NOT TYPED OUT. This hardcoded "/campaigns"
    // until 2026-08-27, when the campaign step was repointed at the Auto
    // Poster's deals tab (owner: "when I click autoposting it goes back to
    // onboarding for some reason"). A literal path meant this case stopped
    // exercising the rule the moment the step moved — still green, against a
    // page the next step no longer points at.
    currentPathname.value = (blankRoadmap.nextStep?.href ?? "").split("?")[0]!;
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: false }, blankRoadmap);

    render(<AppLayout>content</AppLayout>);

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/creator/onboarding-roadmap",
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("does not bounce a creator who is ALREADY on the roadmap page", async () => {
    currentPathname.value = "/roadmap";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: false }, blankRoadmap);

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 30));
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("does NOT bounce a creator whose roadmap is FINISHED — the page goes away", async () => {
    // The owner's *"after they finish onboarding the onboarding page will go
    // away"*. Note `onboardingCompleted: false` here ON PURPOSE: the flag and
    // the predicates disagree, and the PREDICATES win. The reverse case (flag
    // true, nothing connected) is the bug that started this work.
    currentPathname.value = "/dashboard";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: false }, finishedRoadmap);

    render(<AppLayout>content</AppLayout>);

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/creator/onboarding-roadmap",
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("a SKIPPED Discord step does not trap anyone", async () => {
    // `discordJoinConfigured: false` (no DISCORD_COMMUNITY_GUILD_ID — the state
    // of every environment today) makes the step `skipped`, which is excluded
    // from `nextStep`. A creator who has done the other steps is FINISHED, and a
    // step nobody on this deployment can complete must never hold the page
    // open forever.
    const skippedDiscord = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      // ⛳ ADDED 2026-08-27 with the new "Use the inspiration library" step
      // (owner: *"use inspiration library should be a step just checking out
      // the inspriatoin library"*). The SKIPPED discord step has to be the only
      // thing left, or the creator is held on /roadmap by an unrelated
      // outstanding step and the case proves nothing about skipping.
      inspirationVisited: true,
      // ⛳ ADDED 2026-09-05, same reason as the line above: the SKIPPED discord
      // step has to be the ONLY thing outstanding.
      creditsVisited: true,
      financesVisited: true,
      discordJoinConfigured: false,
      discordJoined: false,
    });
    expect(skippedDiscord.steps.find((s) => s.id === "discord")!.skipped).toBe(true);

    currentPathname.value = "/dashboard";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: false }, skippedDiscord);

    render(<AppLayout>content</AppLayout>);

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/creator/onboarding-roadmap",
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("a BRAND is never pulled into the creator roadmap", async () => {
    currentPathname.value = "/brand/dashboard";
    useSession.mockReturnValue({
      data: { user: { id: "b1", role: "BRAND" } },
      status: "authenticated",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonRes({ onboardingCompleted: true, role: "BRAND" }),
    );

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 30));
    expect(global.fetch).not.toHaveBeenCalledWith(
      "/api/creator/onboarding-roadmap",
    );
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("an ADMIN is never pulled into the creator roadmap", async () => {
    currentPathname.value = "/dashboard";
    mockCreatorSession();
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonRes({ onboardingCompleted: false, role: "CREATOR", adminRole: "ADMIN" }),
    );

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 30));
    expect(global.fetch).not.toHaveBeenCalledWith(
      "/api/creator/onboarding-roadmap",
    );
    expect(bouncedToRoadmap()).toBe(false);
  });

  /**
   * A SCOPED admin carries `adminRole = "USER"` and a non-empty
   * `adminCapabilities` — there is deliberately no `UserRole` member for one
   * (lib/admin/surfaces.ts). So the `adminRole === "ADMIN"` exemption above
   * cannot see them, and every partner admin the owner created on 2026-08-26
   * was pushed into the creator roadmap before they could reach /admin.
   */
  it("a SCOPED admin is never pulled into the creator roadmap", async () => {
    currentPathname.value = "/dashboard";
    useSession.mockReturnValue({
      data: {
        user: {
          id: "u1",
          role: "CREATOR",
          adminRole: "USER",
          adminCapabilities: ["page:manage"],
        },
      },
      status: "authenticated",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonRes({ onboardingCompleted: false, role: "CREATOR", adminRole: "USER" }),
    );

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 30));
    expect(global.fetch).not.toHaveBeenCalledWith(
      "/api/creator/onboarding-roadmap",
    );
    expect(bouncedToRoadmap()).toBe(false);
  });

  /** An UNRECOGNISED grant string is not a scoped admin — same sanitiser the
   *  server wall runs, so a stale capability exempts nobody. */
  it("a bogus adminCapabilities entry does NOT exempt anyone", async () => {
    currentPathname.value = "/dashboard";
    useSession.mockReturnValue({
      data: {
        user: {
          id: "u1",
          role: "CREATOR",
          adminRole: "USER",
          adminCapabilities: ["page:not-a-real-grant"],
        },
      },
      status: "authenticated",
    });
    mockProfileAndRoadmap(
      { onboardingCompleted: false, role: "CREATOR", adminRole: "USER" },
      blankRoadmap,
    );

    render(<AppLayout>content</AppLayout>);

    await waitFor(() => expect(bouncedToRoadmap()).toBe(true));
  });

  it("an EDITOR seat on /editor is untouched — a shell-less staff surface", async () => {
    currentPathname.value = "/editor";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: false }, blankRoadmap);

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 30));
    expect(global.fetch).not.toHaveBeenCalledWith("/api/user/profile");
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("a dual editor on a creator page is not automatically sent through creator onboarding", async () => {
    currentPathname.value = "/posts/create";
    useSession.mockReturnValue({
      data: { user: { id: "u1", role: "CREATOR", isCreatorEnabled: true, teamMemberships: [{ role: "EDITOR" }] } },
      status: "authenticated",
    });
    mockProfileAndRoadmap({ onboardingCompleted: true, role: "CREATOR" }, blankRoadmap);
    render(<AppLayout>content</AppLayout>);
    await new Promise((r) => setTimeout(r, 30));
    expect(global.fetch).not.toHaveBeenCalledWith("/api/creator/onboarding-roadmap");
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("ignores a late creator profile response after the session becomes an editor", async () => {
    currentPathname.value = "/posts/create";
    mockCreatorSession();
    let resolveProfile!: (response: ReturnType<typeof jsonRes>) => void;
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((input: RequestInfo | URL) => {
      if (String(input).includes("/api/user/profile")) {
        return new Promise((resolve) => { resolveProfile = resolve; });
      }
      return Promise.resolve(jsonRes(blankRoadmap));
    });
    const view = render(<AppLayout>content</AppLayout>);
    await waitFor(() => expect(resolveProfile).toBeTypeOf("function"));
    useSession.mockReturnValue({
      data: { user: { id: "u1", role: "CREATOR", teamMemberships: [{ role: "EDITOR" }] } },
      status: "authenticated",
    });
    view.rerender(<AppLayout>content</AppLayout>);
    resolveProfile(jsonRes({ onboardingCompleted: false, role: "CREATOR" }));
    await new Promise((r) => setTimeout(r, 30));
    expect(global.fetch).not.toHaveBeenCalledWith("/api/creator/onboarding-roadmap");
    expect(global.fetch).not.toHaveBeenCalledWith("/api/user/onboarding-complete", expect.anything());
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("never patches creator onboarding when fresh roadmap access rejects a stale editor session", async () => {
    currentPathname.value = "/posts/create";
    mockCreatorSession();
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/user/profile")) return jsonRes({ onboardingCompleted: false, role: "CREATOR" });
      if (url.includes("/api/creator/onboarding-roadmap")) return { ok: false, status: 403 };
      return jsonRes({ success: true });
    });
    render(<AppLayout>content</AppLayout>);
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith("/api/creator/onboarding-roadmap"));
    expect(global.fetch).not.toHaveBeenCalledWith("/api/user/onboarding-complete", expect.anything());
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("hides an already loaded creator welcome video when the session gains a head-editor seat", async () => {
    currentPathname.value = "/posts/create";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: true, role: "CREATOR" }, finishedRoadmap);
    const view = render(<AppLayout>content</AppLayout>);
    await waitFor(() => expect(welcomeModal).toHaveBeenCalled());
    welcomeModal.mockClear();
    useSession.mockReturnValue({
      data: { user: { id: "u1", role: "CREATOR", teamMemberships: [{ role: "HEAD_EDITOR" }] } },
      status: "authenticated",
    });
    view.rerender(<AppLayout>content</AppLayout>);
    expect(welcomeModal).not.toHaveBeenCalled();
  });

  it("a VA seat on /va is untouched", async () => {
    currentPathname.value = "/va";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: false }, blankRoadmap);

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 30));
    expect(global.fetch).not.toHaveBeenCalledWith("/api/user/profile");
    expect(bouncedToRoadmap()).toBe(false);
  });

  it("FAILS OPEN — a roadmap fetch that errors never bounces anyone", async () => {
    currentPathname.value = "/dashboard";
    mockCreatorSession();
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/creator/onboarding-roadmap")) {
          return { ok: false, status: 500, json: async () => ({}) };
        }
        return jsonRes({ onboardingCompleted: false, role: "CREATOR" });
      },
    );

    render(<AppLayout>content</AppLayout>);

    await new Promise((r) => setTimeout(r, 30));
    expect(bouncedToRoadmap()).toBe(false);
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

 it("opens a finished and dismissed roadmap once when the rollout receipt is pending", async () => {
   currentPathname.value = "/dashboard";
   mockCreatorSession();
   mockProfileAndRoadmap({onboardingCompleted:true}, {...finishedRoadmap, display:{celebrated:true,dismissed:true,rolloutPending:true,rolloutVersion:"2026-09-07T07:00:00.000Z"}});
   render(<AppLayout>content</AppLayout>);
   await waitFor(() => expect(push).toHaveBeenCalledWith("/roadmap"));
 });

describe("AppLayout — the browser time zone is saved only for the person's own session", () => {
  /** Rendered with the user it would save for, or not at all. */
  const mountedFor = () => timezoneSync.mock.calls.map((c) => c[0].userId);

  it("mounts TimezoneSync for a signed-in creator once both act-as statuses resolve to no", async () => {
    currentPathname.value = "/dashboard";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: true }, finishedRoadmap);
    render(<AppLayout>content</AppLayout>);
    await waitFor(() => expect(mountedFor()).toContain("u1"));
  });

  it("waits while either act-as status is still loading (both fail open)", async () => {
    currentPathname.value = "/dashboard";
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: true }, finishedRoadmap);
    useAdminImpersonationStatus.mockReturnValue({ impersonating: false, target: null, loading: true });
    const a = render(<AppLayout>content</AppLayout>);
    await new Promise((r) => setTimeout(r, 20));
    expect(mountedFor()).toEqual([]);
    a.unmount();
    notImpersonating();
    useImpersonationStatus.mockReturnValue({ impersonating: false, loading: true });
    render(<AppLayout>content</AppLayout>);
    await new Promise((r) => setTimeout(r, 20));
    expect(mountedFor()).toEqual([]);
  });

  it("never mounts it while acting as someone else, or on the community view", async () => {
    mockCreatorSession();
    mockProfileAndRoadmap({ onboardingCompleted: true }, finishedRoadmap);
    currentPathname.value = "/dashboard";
    useAdminImpersonationStatus.mockReturnValue({ impersonating: true, target: { id: "t1" }, loading: false });
    const a = render(<AppLayout>content</AppLayout>);
    await new Promise((r) => setTimeout(r, 20));
    a.unmount();
    notImpersonating();
    currentPathname.value = "/community-view/brand-1";
    render(<AppLayout>content</AppLayout>);
    await new Promise((r) => setTimeout(r, 20));
    expect(mountedFor()).toEqual([]);
  });
});
