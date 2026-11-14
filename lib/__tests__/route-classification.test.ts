/**
 * Regression tests for the AppLayout pathname classifier.
 *
 * Originally /portfolio/[id]/keep was NOT in the public-page allowlist.
 * Result: an unauthenticated visitor (the typical case — the deployed
 * static portfolio's "Keep this site live" button visitor) saw only a
 * loading spinner, then got redirected to /login when the next-auth
 * status flipped to "unauthenticated". The page body looked completely
 * empty (only the document title rendered).
 *
 * These tests pin the classification so the regression cannot return
 * silently. Adding a new route? Add a case here AND in
 * `lib/route-classification.ts`.
 */
import { describe, it, expect } from "vitest";
import {
  classifyRoute,
  isShellLessRoute,
  type AuthStatus,
} from "@/lib/route-classification";

describe("classifyRoute — public + shell-less rules", () => {
  describe("public allowlist (no /login redirect)", () => {
    const cases: Array<[string, string]> = [
      ["/", "marketing root"],
      ["/admin", "admin login landing"],
      ["/login", "login page"],
      ["/login/magic-link", "nested login route"],
      ["/community/login", "branded community sign-in (does NOT start with /login)"],
      ["/register", "register page"],
      ["/register/brand", "nested register route"],
      ["/forgot-password", "forgot password"],
      ["/connect/ai", "Claude / ChatGPT consent page (handles its own login redirect)"],
      [
        "/verify-email",
        "standalone email verification recovery (reached while signed OUT)",
      ],
      ["/preview/abc123", "preview campaign"],
      ["/privacy", "privacy policy"],
      ["/terms", "terms of service"],
      ["/invites/abc", "brand invite (magic-link token, plural)"],
      ["/invite/abc", "shareable invite code (singular) — must ALSO be public"],
      ["/team-invite/abc", "staff invite accept page — runs its own register/verify flow"],
      ["/pricing", "pricing root"],
      ["/pricing/decide", "trial-gate decide page"],
      ["/portfolio-maker", "portfolio maker root"],
      ["/portfolio-maker/check-email", "portfolio maker resend link"],
      ["/portfolio", "portfolio relay root (edge case)"],
      ["/portfolio/cmphfarkb0000la04uv22f5xm/keep", "keep-live relay (the regression)"],
      ["/portfolio/anything", "any /portfolio/* sub-route"],
      ["/marketplace", "public creator directory"],
      ["/creators/jane-doe", "public creator profile"],
      ["/retry-result", "one-click email retry outcome page"],
      ["/fable", "Fable design showcase landing"],
      ["/fable/guide", "Fable showcase making-of page"],
      ["/enable-creator", "dual-account signup bridge enable step (#60)"],
      ["/become-editor", "self-serve editor application step"],
    ];
    for (const [pathname, label] of cases) {
      it(`treats ${label} (${pathname}) as public`, () => {
        expect(classifyRoute(pathname).isPublicPage).toBe(true);
      });
    }
  });

  describe("auth-gated routes (FORCE /login redirect)", () => {
    const cases: Array<[string, string]> = [
      ["/dashboard", "dashboard"],
      ["/campaigns", "campaigns list"],
      ["/campaigns/abc/edit", "campaign edit"],
      ["/posts/abc", "post detail"],
      ["/settings", "settings"],
      ["/account", "account"],
      ["/portfolios", "creator portfolios list (NOT the public relay)"],
      ["/community/dashboard", "community leader dashboard (protected, only /community/login is public)"],
      ["/admin/users", "admin sub-route"],
      ["/community-view/brand-1", "community MEMBER view (protected — auth-required, but onboarding-exempt)"],
    ];
    for (const [pathname, label] of cases) {
      it(`treats ${label} (${pathname}) as NON-public`, () => {
        expect(classifyRoute(pathname).isPublicPage).toBe(false);
      });
    }
  });

  describe("/community-view (member view) — onboarding-exempt, but NOT public/shell-less", () => {
    const cases: Array<[string, string]> = [
      ["/community-view/brand-1", "base member-view path"],
      ["/community-view/brand-1?tab=roadmap", "member-view with a tab query"],
      ["/community-view", "bare prefix (edge case)"],
    ];
    for (const [pathname, label] of cases) {
      it(`marks ${label} (${pathname}) isCommunityMemberView`, () => {
        expect(classifyRoute(pathname).isCommunityMemberView).toBe(true);
      });
    }

    it("does not mark an unrelated /community/* (leader surface) as member-view", () => {
      expect(classifyRoute("/community/dashboard").isCommunityMemberView).toBe(false);
    });

    it("does not mark /community-viewer (mere prefix collision) as member-view", () => {
      expect(classifyRoute("/community-viewer").isCommunityMemberView).toBe(false);
    });
  });

  describe("/editors (public pitch) vs /editor (confined workspace)", () => {
    it("/editors is public and NOT the editor workspace", () => {
      const r = classifyRoute("/editors");
      expect(r.isPublicPage).toBe(true);
      expect(r.isEditor).toBe(false);
    });

    it("/editors is shell-less for every auth status", () => {
      for (const status of ["unauthenticated", "authenticated", "loading"] as AuthStatus[]) {
        expect(isShellLessRoute(classifyRoute("/editors"), status)).toBe(true);
      }
    });

    it("/editor stays a NON-public workspace (the pitch page changed nothing)", () => {
      const r = classifyRoute("/editor");
      expect(r.isPublicPage).toBe(false);
      expect(r.isEditor).toBe(true);
    });
  });

  describe("portfolio-relay vs portfolio-maker disambiguation", () => {
    it("marks /portfolio/<id>/keep as relay (NOT portfolio-maker)", () => {
      const r = classifyRoute("/portfolio/cmpid/keep");
      expect(r.isPortfolioRelay).toBe(true);
      expect(r.isPortfolioMaker).toBe(false);
    });

    it("marks /portfolio-maker as portfolio-maker (NOT relay)", () => {
      const r = classifyRoute("/portfolio-maker");
      expect(r.isPortfolioMaker).toBe(true);
      expect(r.isPortfolioRelay).toBe(false);
    });

    it("marks /portfolio-maker/check-email as portfolio-maker (NOT relay)", () => {
      const r = classifyRoute("/portfolio-maker/check-email");
      expect(r.isPortfolioMaker).toBe(true);
      expect(r.isPortfolioRelay).toBe(false);
    });
  });

  describe("onboarding routes", () => {
    it("marks /onboarding as onboarding", () => {
      expect(classifyRoute("/onboarding").isOnboarding).toBe(true);
    });
    it("marks /onboarding/brand as onboarding", () => {
      expect(classifyRoute("/onboarding/brand").isOnboarding).toBe(true);
    });
    it("does not mark dashboard as onboarding", () => {
      expect(classifyRoute("/dashboard").isOnboarding).toBe(false);
    });
  });
});

describe("isShellLessRoute — sidebar visibility", () => {
  const statuses: AuthStatus[] = ["loading", "unauthenticated", "authenticated"];

  describe("/portfolio/[id]/keep is shell-less for EVERY visitor", () => {
    const route = classifyRoute("/portfolio/abc/keep");
    for (const status of statuses) {
      it(`status=${status} → shell-less`, () => {
        expect(isShellLessRoute(route, status)).toBe(true);
      });
    }
  });

  describe("/portfolio-maker is shell-less ONLY for non-authenticated", () => {
    const route = classifyRoute("/portfolio-maker");
    it("loading → shell-less", () => {
      expect(isShellLessRoute(route, "loading")).toBe(true);
    });
    it("unauthenticated → shell-less", () => {
      expect(isShellLessRoute(route, "unauthenticated")).toBe(true);
    });
    it("authenticated → shell-FULL (sidebar visible)", () => {
      expect(isShellLessRoute(route, "authenticated")).toBe(false);
    });
  });

  describe("/dashboard requires the shell", () => {
    const route = classifyRoute("/dashboard");
    it("authenticated → shell-FULL", () => {
      expect(isShellLessRoute(route, "authenticated")).toBe(false);
    });
    it("unauthenticated → shell-less (the layout will also redirect)", () => {
      // Unauthenticated users get a shell-less fallback render while the
      // router.push("/login") fires in the AppLayout useEffect.
      expect(isShellLessRoute(route, "unauthenticated")).toBe(true);
    });
  });

  describe("/onboarding is always shell-less", () => {
    const route = classifyRoute("/onboarding");
    for (const status of statuses) {
      it(`status=${status} → shell-less`, () => {
        expect(isShellLessRoute(route, status)).toBe(true);
      });
    }
  });

  describe("/retry-result (one-click email retry outcome) is shell-less for EVERY visitor", () => {
    const route = classifyRoute("/retry-result");
    for (const status of statuses) {
      it(`status=${status} → shell-less`, () => {
        expect(isShellLessRoute(route, status)).toBe(true);
      });
    }
  });

  describe("marketplace is shell-less for EVERY visitor (incl. logged-in)", () => {
    for (const pathname of ["/marketplace", "/creators/jane-doe"]) {
      const route = classifyRoute(pathname);
      expect(route.isMarketplace).toBe(true);
      for (const status of statuses) {
        it(`${pathname} status=${status} → shell-less`, () => {
          expect(isShellLessRoute(route, status)).toBe(true);
        });
      }
    }
  });

  describe("/va (VA workspace) is auth-required but always shell-less", () => {
    for (const pathname of ["/va", "/va/creators"]) {
      const route = classifyRoute(pathname);
      // Auth-required: NOT a public page (unauthenticated visitors get
      // bounced to /login by the layout + middleware).
      it(`${pathname} is not public`, () => {
        expect(route.isPublicPage).toBe(false);
        expect(route.isVaWorkspace).toBe(true);
      });
      for (const status of statuses) {
        it(`${pathname} status=${status} → shell-less`, () => {
          expect(isShellLessRoute(route, status)).toBe(true);
        });
      }
    }
  });

  describe("/community-view (member view) keeps the sidebar for an authenticated visitor", () => {
    const route = classifyRoute("/community-view/brand-1");
    it("authenticated → shell-FULL (sidebar visible)", () => {
      expect(isShellLessRoute(route, "authenticated")).toBe(false);
    });
    it("unauthenticated → shell-less (the layout will also redirect)", () => {
      expect(isShellLessRoute(route, "unauthenticated")).toBe(true);
    });
  });

  describe("marketing root behaves like a public page", () => {
    const route = classifyRoute("/");
    for (const status of statuses) {
      it(`status=${status} → shell-less`, () => {
        expect(isShellLessRoute(route, status)).toBe(true);
      });
    }
  });

  describe("/enable-creator bridge step is shell-less for EVERY visitor (#60)", () => {
    const route = classifyRoute("/enable-creator");
    for (const status of statuses) {
      it(`status=${status} → shell-less`, () => {
        expect(isShellLessRoute(route, status)).toBe(true);
      });
    }
  });
});
