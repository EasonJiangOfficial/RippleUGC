/**
 * Tests for the creator DATA-API allowlist a flagged editor/VA may reach:
 *   - matchesRoutePattern  — the SEGMENT-EXACT, dynamic-segment-aware, fail-closed
 *                            matcher (round-2 blocker fix; replaces prefix match).
 *   - isCreatorApiPath      — the individually-verified self-scoped ROUTE list.
 *   - isCreatorBootstrapApiPath — the unconditional opt-in bootstrap set.
 *
 * These pin the properties the middleware safety contract depends on:
 *   1. Every listed self-scoped route (and a concrete dynamic instance) matches.
 *   2. The three BRAND-AUTHORITY posts routes (approve / reject / comments) and
 *      the destructive /api/user/delete do NOT match — the escalation the round-1
 *      prefix matcher opened. New/unlisted sub-routes fail CLOSED.
 *   3. Nothing OUTSIDE the list matches — brand/admin/VA-management, the excluded
 *      /api/community /api/ultra /api/stripe /api/portfolio trees, prefix-spoofs
 *      (/api/users vs /api/user), and trailing-slash / encoded-slash variants.
 */
import { describe, it, expect } from "vitest";
import {
  CREATOR_SELF_SCOPED_API_ROUTES,
  CREATOR_BOOTSTRAP_API_ROUTES,
  isCreatorApiPath,
  isCreatorBootstrapApiPath,
  isPortfolioMakerGatedPath,
  matchesRoutePattern,
} from "../api-prefixes";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PORTFOLIO_BUILDER_ENABLED } from "@/lib/portfolio/builder-enabled";

// Concrete request paths for the dynamic patterns (real ids substituted).
function concreteInstance(pattern: string): string {
  return pattern.replace(/\[[^/]+\]/g, "seg123");
}

describe("matchesRoutePattern — segment-exact, dynamic-aware, fail-closed", () => {
  it("a dynamic pattern matches ONE non-empty segment, not a deeper path", () => {
    // The core blocker property: /api/posts/[id] must NOT admit sub-routes.
    expect(matchesRoutePattern("/api/posts/abc123", "/api/posts/[id]")).toBe(true);
    expect(matchesRoutePattern("/api/posts/abc123/approve", "/api/posts/[id]")).toBe(false);
    expect(matchesRoutePattern("/api/posts/abc123/reject", "/api/posts/[id]")).toBe(false);
    expect(matchesRoutePattern("/api/posts/abc123/comments", "/api/posts/[id]")).toBe(false);
    // …and does NOT match the shorter collection path either (segment count).
    expect(matchesRoutePattern("/api/posts", "/api/posts/[id]")).toBe(false);
  });

  it("a dynamic segment does NOT match an empty segment (no // collapse)", () => {
    expect(matchesRoutePattern("/api/posts/", "/api/posts/[id]")).toBe(false);
    expect(matchesRoutePattern("/api/posts//", "/api/posts/[id]")).toBe(false);
  });

  it("literal segments must be byte-equal — no prefix bleed", () => {
    expect(matchesRoutePattern("/api/user/plan", "/api/user/plan")).toBe(true);
    // /api/user-admin/* must never match an /api/user/* pattern.
    expect(matchesRoutePattern("/api/user-admin/plan", "/api/user/plan")).toBe(false);
    expect(matchesRoutePattern("/api/users/plan", "/api/user/plan")).toBe(false);
  });

  it("tolerates a single trailing slash but never a longer path", () => {
    expect(matchesRoutePattern("/api/dashboard/", "/api/dashboard")).toBe(true);
    expect(matchesRoutePattern("/api/dashboard/extra", "/api/dashboard")).toBe(false);
  });

  it("does NOT decode an encoded slash into a segment boundary", () => {
    // %2f stays inside one segment → cannot spoof /api/user/delete.
    expect(matchesRoutePattern("/api/user%2fdelete", "/api/user/delete")).toBe(false);
    expect(matchesRoutePattern("/api/user%2Fdelete", "/api/user/plan")).toBe(false);
  });
});

describe("isCreatorApiPath — listed self-scoped routes pass", () => {
  it("matches every listed route at a concrete instance", () => {
    for (const pattern of CREATOR_SELF_SCOPED_API_ROUTES) {
      const path = concreteInstance(pattern);
      expect(isCreatorApiPath(path), `${pattern} → ${path}`).toBe(true);
    }
  });

  it("matches representative dynamic + static creator data routes", () => {
    const allowed = [
      "/api/dashboard",
      "/api/dashboard/instagram-insights",
      "/api/portfolio/profile",
      "/api/campaigns",
      "/api/campaigns/abc123",
      "/api/campaigns/abc/videos",
      "/api/campaigns/abc/videos/vid-1",
      "/api/campaigns/abc/videos/earnings",
      "/api/posts",
      "/api/posts/xyz",
      "/api/posts/xyz/insights",
      "/api/posts/xyz/retry-target",
      "/api/accounts/acc-1/cookies",
      "/api/finances/post-payment",
      "/api/videos/presign",
      "/api/videos/serve",
      "/api/user/plan",
      "/api/user/enable-creator",
      "/api/creator/payout-account/onboarding",
      "/api/creator/dashboard-block-visibility",
      "/api/creator/brand-payout-info/brand-A",
      "/api/drive/folders",
      "/api/sapient/scans",
      "/api/sapient/scans/s-1",
      "/api/tutorial/cleanup",
    ];
    for (const p of allowed) {
      expect(isCreatorApiPath(p), `${p} should pass`).toBe(true);
    }
  });
});

describe("isCreatorApiPath — BRAND-AUTHORITY + destructive routes are DENIED (the blocker)", () => {
  it("rejects approve / reject / comments on any post id", () => {
    for (const id of ["abc123", "00000000-0000-0000-0000-000000000000"]) {
      expect(isCreatorApiPath(`/api/posts/${id}/approve`), "approve").toBe(false);
      expect(isCreatorApiPath(`/api/posts/${id}/reject`), "reject").toBe(false);
      expect(isCreatorApiPath(`/api/posts/${id}/comments`), "comments").toBe(false);
    }
  });

  it("rejects the destructive whole-account /api/user/delete", () => {
    expect(isCreatorApiPath("/api/user/delete")).toBe(false);
    expect(isCreatorApiPath("/api/user/delete/")).toBe(false);
  });

  it("rejects the excluded /api/creator/preferred-editor + /api/posts/[id]/retry-link", () => {
    expect(isCreatorApiPath("/api/creator/preferred-editor")).toBe(false);
    expect(isCreatorApiPath("/api/posts/xyz/retry-link")).toBe(false);
  });

  it("no listed self-scoped route is one of the excluded brand-authority routes", () => {
    // Structural guard: if someone re-adds a dangerous route to the list, this
    // fails. (Compares the raw pattern strings.)
    const banned = [
      "/api/posts/[id]/approve",
      "/api/posts/[id]/reject",
      "/api/posts/[id]/comments",
      "/api/user/delete",
    ];
    for (const b of banned) {
      expect(CREATOR_SELF_SCOPED_API_ROUTES as readonly string[]).not.toContain(b);
    }
  });
});

describe("isCreatorApiPath — unlisted / excluded namespaces do NOT pass", () => {
  it("rejects brand / admin / VA-management / editor namespaces", () => {
    const denied = [
      "/api/brand/team",
      "/api/admin/impersonate/status",
      "/api/va/today",
      "/api/editor/students",
      "/api/ultra/va-invites",
      "/api/ultra/apply",
    ];
    for (const d of denied) {
      expect(isCreatorApiPath(d), `${d} must be denied`).toBe(false);
    }
  });

  it("rejects the deliberately-excluded creator-adjacent trees", () => {
    const excluded = [
      "/api/community/member/todos",
      "/api/community/dashboard",
      "/api/stripe/portal",
      "/api/stripe/checkout",
      "/api/portfolio/mine",
      "/api/portfolio/submit",
    ];
    for (const e of excluded) {
      expect(isCreatorApiPath(e), `${e} must be denied`).toBe(false);
    }
  });

  it("allows /api/portfolio/profile and nothing else under /api/portfolio", () => {
    expect(isCreatorApiPath("/api/portfolio/profile")).toBe(true);
    expect(isCreatorApiPath("/api/portfolio/profile/")).toBe(true);
    expect(isCreatorApiPath("/api/portfolio/mine")).toBe(false);
    expect(isCreatorApiPath("/api/portfolio/connected/accounts")).toBe(false);
  });

  it("rejects an UNKNOWN sub-route under a listed namespace (fail closed)", () => {
    // A future /api/posts/[id]/something-new is denied until explicitly listed.
    expect(isCreatorApiPath("/api/posts/xyz/something-new")).toBe(false);
    expect(isCreatorApiPath("/api/campaigns/abc/secret")).toBe(false);
    expect(isCreatorApiPath("/api/user")).toBe(false); // no bare /api/user route
  });

  it("enforces the segment boundary (no prefix-spoofing)", () => {
    expect(isCreatorApiPath("/api/users")).toBe(false);
    expect(isCreatorApiPath("/api/user-admin")).toBe(false);
    expect(isCreatorApiPath("/api/user-admin/plan")).toBe(false);
    expect(isCreatorApiPath("/api/accountsx")).toBe(false);
    expect(isCreatorApiPath("/api/campaignszz/leak")).toBe(false);
  });

  it("does not match creator PAGE routes (pages are governed separately)", () => {
    expect(isCreatorApiPath("/dashboard")).toBe(false);
    expect(isCreatorApiPath("/campaigns/abc")).toBe(false);
  });
});

describe("isCreatorBootstrapApiPath — the unconditional opt-in set", () => {
  it("matches ONLY /api/user/enable-creator (both slash forms)", () => {
    expect(isCreatorBootstrapApiPath("/api/user/enable-creator")).toBe(true);
    expect(isCreatorBootstrapApiPath("/api/user/enable-creator/")).toBe(true);
    expect(CREATOR_BOOTSTRAP_API_ROUTES).toEqual(["/api/user/enable-creator"]);
  });

  it("does NOT match any other /api/user route (bootstrap stays minimal)", () => {
    for (const p of [
      "/api/user/delete",
      "/api/user/plan",
      "/api/user/profile",
      "/api/user/avatar",
      "/api/user",
      "/api/user/enable-creator/extra",
    ]) {
      expect(isCreatorBootstrapApiPath(p), `${p} must not be a bootstrap route`).toBe(false);
    }
  });

  it("enable-creator is ALSO in the flag-gated self-scoped list (it is self-scoped)", () => {
    expect(isCreatorApiPath("/api/user/enable-creator")).toBe(true);
  });
});

describe("isPortfolioMakerGatedPath — kill switch with editor exempt", () => {
  it("exempts exactly /api/portfolio/profile", () => {
    expect(isPortfolioMakerGatedPath("/api/portfolio/profile")).toBe(false);
    expect(isPortfolioMakerGatedPath("/api/portfolio/profile/")).toBe(false);
  });

  it("still gates other /api/portfolio routes and /portfolio-maker", () => {
    expect(isPortfolioMakerGatedPath("/api/portfolio/mine")).toBe(true);
    expect(isPortfolioMakerGatedPath("/api/portfolio/submit")).toBe(true);
    expect(isPortfolioMakerGatedPath("/api/portfolio/connected/accounts")).toBe(true);
    expect(isPortfolioMakerGatedPath("/portfolio-maker")).toBe(true);
    expect(isPortfolioMakerGatedPath("/portfolio-maker/create")).toBe(true);
  });

  // Owner, 2026-08-27: the OLD builder is retired, so its ADMIN surface is
  // gated too — it used to stay reachable while only the public maker was dark.
  it("gates the retired builder's admin screens and APIs", () => {
    expect(isPortfolioMakerGatedPath("/admin/portfolios")).toBe(true);
    expect(isPortfolioMakerGatedPath("/admin/portfolio-brands")).toBe(true);
    expect(isPortfolioMakerGatedPath("/api/admin/portfolios")).toBe(true);
    expect(isPortfolioMakerGatedPath("/api/admin/portfolio-brands")).toBe(true);
    expect(isPortfolioMakerGatedPath("/api/admin/portfolio-builder/overview")).toBe(
      true,
    );
    expect(
      isPortfolioMakerGatedPath("/api/admin/portfolio-builder/portfolios/abc"),
    ).toBe(true);
  });

  // The relay a DEPLOYED static site's trial banner links back to. Builder-owned,
  // and the ONLY gated path inside the `/portfolio/` namespace.
  it("gates /portfolio/<id>/keep but nothing else under /portfolio/", () => {
    expect(isPortfolioMakerGatedPath("/portfolio/abc123/keep")).toBe(true);
    expect(isPortfolioMakerGatedPath("/portfolio/abc123/keep/")).toBe(true);
    expect(isPortfolioMakerGatedPath("/portfolio/jane")).toBe(false);
    expect(isPortfolioMakerGatedPath("/portfolio/jane/")).toBe(false);
  });

  it("does not gate unrelated paths", () => {
    expect(isPortfolioMakerGatedPath("/dashboard/portfolio")).toBe(false);
    expect(isPortfolioMakerGatedPath("/portfolio/jane")).toBe(false);
    expect(isPortfolioMakerGatedPath("/api/user/profile")).toBe(false);
    // The NEW Ripple portfolio feature must stay live. Guarded here so a future
    // widening of the builder switch cannot take it down by accident.
    expect(isPortfolioMakerGatedPath("/api/portfolio/profile")).toBe(false);
    expect(isPortfolioMakerGatedPath("/admin/portfolio-builderish")).toBe(false);
  });
});

describe("Portfolio Builder kill switch is OFF (owner, 2026-08-27)", () => {
  it("PORTFOLIO_BUILDER_ENABLED is false", () => {
    // Owner: "commeted out for old portfolio maker". Retired, not deleted —
    // if this is ever flipped back to true it must be a deliberate decision.
    expect(PORTFOLIO_BUILDER_ENABLED).toBe(false);
  });

  it("is a hard constant, not an env read", () => {
    // An env var set on one deploy target would silently un-retire the feature.
    const src = readFileSync(
      join(process.cwd(), "lib/portfolio/builder-enabled.ts"),
      "utf8",
    );
    expect(src).not.toContain("process.env");
  });

  it("the middleware gate reads the constant, not PORTFOLIO_MAKER_ENABLED", () => {
    const src = readFileSync(join(process.cwd(), "middleware.ts"), "utf8");
    expect(src).toContain("PORTFOLIO_BUILDER_ENABLED");
    expect(src).not.toContain("process.env.PORTFOLIO_MAKER_ENABLED");
  });
});
