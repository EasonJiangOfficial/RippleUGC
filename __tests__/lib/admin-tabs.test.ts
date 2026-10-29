/**
 * Tests for the admin tab URL-persistence helpers.
 *
 * The React hook (`useAdminTab`) wraps these pure functions with Next.js
 * router calls. Vitest runs in the `node` environment here (no jsdom — see
 * vitest.config.ts and __tests__/components/SlideoutPanel.test.ts), so we
 * test the resolver / URL-builder logic directly. That logic is what carries
 * the user-visible behaviour:
 *
 *   - Refresh on a known tab → stays on that tab
 *   - Refresh with a typo'd / unknown tab → falls back to default
 *   - Switching to the default tab → URL is clean (no `?tab=stats` noise)
 *   - Switching to any other tab → URL gets `?tab=<slug>`
 *   - Other existing query params are preserved across tab switches
 */
import { describe, it, expect } from "vitest";
import { ADMIN_SECTIONS } from "@/lib/admin/admin-navigation";
import {
  ADMIN_TABS,
  DEFAULT_ADMIN_TAB,
  buildAdminTabHref,
  buildAdminTabQuery,
  isAdminTab,
  resolveAdminTab,
} from "@/lib/admin/admin-tabs";

// ─── Allowlist sanity ────────────────────────────────────────────────────────

describe("ADMIN_TABS allowlist", () => {
  it("includes the default tab", () => {
    expect(ADMIN_TABS).toContain(DEFAULT_ADMIN_TAB);
  });

  it("contains every tab currently rendered by AdminPage", () => {
    // READ FROM THE RENDERED NAV MODEL, not from a list copied out of it. This used to be a
    // hand-maintained array, and a hand-maintained array cannot fail on drift:
    // the v2/catchup merge dropped FIVE slugs from ADMIN_TABS (editors,
    // editor-course, editor-roadmap, creator-roadmap, editor-resources) and
    // this assertion stayed green because none of them were spelled here.
    //
    // The effect of a missing slug is total and silent: `resolveAdminTab`
    // refuses the unknown `?tab=` value, `useAdminTab` strips it back out of the
    // URL, and the tab renders "stats" forever. The button is visible and does
    // nothing.
    const rendered = ADMIN_SECTIONS.flatMap((section) => section.tabs.map((tab) => tab.id));
    expect(rendered.length).toBeGreaterThan(10);
    expect(new Set(rendered).size).toBe(rendered.length);
    for (const slug of rendered) {
      expect(ADMIN_TABS, `admin navigation renders a "${slug}" tab`).toContain(slug);
    }
    expect(new Set(rendered)).toEqual(new Set(ADMIN_TABS));
  });

  it("exposes BOTH onboarding roadmap tabs — the editor one and the creator one", () => {
    // The owner asked for both halves in one sentence (*"allow me to change
    // onboarding steps for the creator side and editor side on admin panel"*)
    // and only the editor half shipped, which they then had to report a second
    // time. A slug missing here silently falls back to "stats", so the tab is
    // simply not there — exactly the symptom that was reported.
    expect(ADMIN_TABS).toContain("editor-roadmap");
    expect(ADMIN_TABS).toContain("creator-roadmap");
    // "partner-calls" went with boosted posting on 2026-10-21 (tombstoned in
    // lib/admin/admin-tabs.ts), so the slug must stay out of the tab list.
    expect(ADMIN_TABS).not.toContain("partner-calls");
    expect(resolveAdminTab("creator-roadmap")).toBe("creator-roadmap");
    expect(isAdminTab("creator-roadmap")).toBe(true);
  });

  it("keeps escrow as a real admin tab and drops the credit calculator", () => {
    // 2026-10-23 ruling: plans grant no credits, so the calculator tab is gone.
    expect(ADMIN_TABS).not.toContain("credit-calculator");
    expect(ADMIN_TABS).toContain("escrow");
    expect(resolveAdminTab("escrow")).toBe("escrow");
  });

  it("no longer exposes the retired manual Debug tab", () => {
    // The standalone Debug tab was retired (#181) — manual bug reporting is
    // superseded by automatic error capture (SystemAlert), and the historical
    // DebugRequest rows now live as a read-only Archive sub-view inside System
    // Health. The slug must NOT resolve any more, and a bookmarked
    // `/admin?tab=debug` must fall back to the default tab (not 404 / blank).
    expect(ADMIN_TABS as readonly string[]).not.toContain("debug");
    expect(isAdminTab("debug")).toBe(false);
    expect(resolveAdminTab("debug")).toBe(DEFAULT_ADMIN_TAB);
  });

  it("no longer exposes the retired Brand Billing tab", () => {
    // Brand Billing was retired — its two live settings (seat price,
    // Calendly URL) moved into the Settings tab as a "Brand billing
    // defaults" group; the brand list + Stripe-invoice sender stay
    // API-reachable at /api/admin/brand-billing/* but have no UI tab. A
    // bookmarked `/admin?tab=brand-billing` must fall back to the default
    // tab, not crash or render blank.
    expect(ADMIN_TABS as readonly string[]).not.toContain("brand-billing");
    expect(isAdminTab("brand-billing")).toBe(false);
    expect(resolveAdminTab("brand-billing")).toBe(DEFAULT_ADMIN_TAB);
  });

  it("no longer exposes the retired standalone Feedback tab", () => {
    // Feedback was merged into System Health (same components, same tab
    // slug survives as "system-health"). A bookmarked `/admin?tab=feedback`
    // must fall back to the default tab, not crash or render blank.
    expect(ADMIN_TABS as readonly string[]).not.toContain("feedback");
    expect(isAdminTab("feedback")).toBe(false);
    expect(resolveAdminTab("feedback")).toBe(DEFAULT_ADMIN_TAB);
  });

  it("has no duplicate slugs", () => {
    const seen = new Set<string>();
    for (const slug of ADMIN_TABS) {
      expect(seen.has(slug)).toBe(false);
      seen.add(slug);
    }
  });
});

// ─── isAdminTab ──────────────────────────────────────────────────────────────

describe("isAdminTab", () => {
  it("returns true for valid slugs", () => {
    expect(isAdminTab("stats")).toBe(true);
    expect(isAdminTab("manage")).toBe(true);
    expect(isAdminTab("portfolio-builder")).toBe(true);
  });

  it("returns false for null / undefined / empty", () => {
    expect(isAdminTab(null)).toBe(false);
    expect(isAdminTab(undefined)).toBe(false);
    expect(isAdminTab("")).toBe(false);
  });

  it("returns false for typo'd / unknown slugs", () => {
    expect(isAdminTab("stat")).toBe(false);
    expect(isAdminTab("manag")).toBe(false);
    expect(isAdminTab("Stats")).toBe(false); // case-sensitive on purpose
    expect(isAdminTab("stats ")).toBe(false); // whitespace-sensitive on purpose
  });
});

// ─── resolveAdminTab ─────────────────────────────────────────────────────────

describe("resolveAdminTab", () => {
  it("returns the slug when valid", () => {
    expect(resolveAdminTab("manage")).toBe("manage");
    expect(resolveAdminTab("portfolio-builder")).toBe("portfolio-builder");
    expect(resolveAdminTab("inspiration-content")).toBe("inspiration-content");
  });

  it("falls back to default when null (no `?tab=` in URL)", () => {
    expect(resolveAdminTab(null)).toBe(DEFAULT_ADMIN_TAB);
  });

  it("falls back to default when undefined", () => {
    expect(resolveAdminTab(undefined)).toBe(DEFAULT_ADMIN_TAB);
  });

  it("falls back to default for empty string", () => {
    expect(resolveAdminTab("")).toBe(DEFAULT_ADMIN_TAB);
  });

  it("falls back to default for a typo'd slug", () => {
    // A user manually editing the URL or following a bad link must not break
    // the page — they should silently land on Stats.
    expect(resolveAdminTab("manag")).toBe(DEFAULT_ADMIN_TAB);
    expect(resolveAdminTab("Stats")).toBe(DEFAULT_ADMIN_TAB);
    expect(resolveAdminTab("trending-formats")).toBe(DEFAULT_ADMIN_TAB);
    expect(resolveAdminTab("../etc/passwd")).toBe(DEFAULT_ADMIN_TAB);
  });
});

// ─── buildAdminTabQuery ──────────────────────────────────────────────────────

describe("buildAdminTabQuery", () => {
  it("sets ?tab=<slug> when switching to a non-default tab", () => {
    const params = new URLSearchParams("");
    expect(buildAdminTabQuery(params, "manage")).toBe("tab=manage");
  });

  it("omits ?tab= entirely when switching to the default tab", () => {
    // Avoid /admin?tab=stats noise — the URL should be the clean /admin.
    const params = new URLSearchParams("");
    expect(buildAdminTabQuery(params, DEFAULT_ADMIN_TAB)).toBe("");
  });

  it("strips an existing tab param when switching to the default", () => {
    const params = new URLSearchParams("tab=manage");
    expect(buildAdminTabQuery(params, DEFAULT_ADMIN_TAB)).toBe("");
  });

  it("overwrites an existing tab param when switching tabs", () => {
    const params = new URLSearchParams("tab=manage");
    expect(buildAdminTabQuery(params, "costs")).toBe("tab=costs");
  });

  it("preserves other query params on a non-default tab switch", () => {
    const params = new URLSearchParams("foo=bar&tab=stats");
    const result = buildAdminTabQuery(params, "manage");
    // Order-insensitive comparison: stash into URLSearchParams for re-parse.
    const parsed = new URLSearchParams(result);
    expect(parsed.get("tab")).toBe("manage");
    expect(parsed.get("foo")).toBe("bar");
  });

  it("preserves other query params on a default-tab switch (just drops tab)", () => {
    const params = new URLSearchParams("foo=bar&tab=manage");
    const result = buildAdminTabQuery(params, DEFAULT_ADMIN_TAB);
    const parsed = new URLSearchParams(result);
    expect(parsed.get("tab")).toBeNull();
    expect(parsed.get("foo")).toBe("bar");
  });

  it("does not mutate the input URLSearchParams (immutability)", () => {
    const params = new URLSearchParams("tab=stats");
    const before = params.toString();
    buildAdminTabQuery(params, "manage");
    expect(params.toString()).toBe(before);
  });
});

// ─── buildAdminTabHref ───────────────────────────────────────────────────────

describe("buildAdminTabHref", () => {
  it("returns pathname only when switching to the default tab", () => {
    const params = new URLSearchParams("");
    expect(buildAdminTabHref("/admin", params, DEFAULT_ADMIN_TAB)).toBe("/admin");
  });

  it("appends ?tab=<slug> when switching to a non-default tab", () => {
    const params = new URLSearchParams("");
    expect(buildAdminTabHref("/admin", params, "manage")).toBe("/admin?tab=manage");
  });

  it("preserves other query params and adds ?tab=<slug>", () => {
    const params = new URLSearchParams("debug=1");
    const href = buildAdminTabHref("/admin", params, "manage");
    expect(href.startsWith("/admin?")).toBe(true);
    const query = href.slice("/admin?".length);
    const parsed = new URLSearchParams(query);
    expect(parsed.get("tab")).toBe("manage");
    expect(parsed.get("debug")).toBe("1");
  });

  it("strips the tab param (keeps others) when switching to default", () => {
    const params = new URLSearchParams("tab=manage&debug=1");
    const href = buildAdminTabHref("/admin", params, DEFAULT_ADMIN_TAB);
    // No tab=stats noise, but debug=1 stays.
    expect(href).toBe("/admin?debug=1");
  });
});

// ─── Roundtrip: simulating the user flow ─────────────────────────────────────

describe("URL roundtrip — simulating the user flow", () => {
  it("user clicks Manage → URL gets tab=manage → refresh resolves to manage", () => {
    // 1. user clicks Manage on a fresh /admin
    const initial = new URLSearchParams("");
    const href = buildAdminTabHref("/admin", initial, "manage");
    expect(href).toBe("/admin?tab=manage");

    // 2. user refreshes — URL is parsed
    const refreshed = new URLSearchParams("tab=manage");
    expect(resolveAdminTab(refreshed.get("tab"))).toBe("manage");
  });

  it("user clicks back to Stats → URL strips tab → refresh resolves to default", () => {
    // 1. user is on /admin?tab=manage and clicks Stats
    const current = new URLSearchParams("tab=manage");
    const href = buildAdminTabHref("/admin", current, "stats");
    expect(href).toBe("/admin");

    // 2. user refreshes — no `tab` in URL, default kicks in
    const refreshed = new URLSearchParams("");
    expect(resolveAdminTab(refreshed.get("tab"))).toBe(DEFAULT_ADMIN_TAB);
  });

  it("typo'd ?tab=manag in URL → resolves to default", () => {
    const refreshed = new URLSearchParams("tab=manag");
    expect(resolveAdminTab(refreshed.get("tab"))).toBe(DEFAULT_ADMIN_TAB);
  });
});
