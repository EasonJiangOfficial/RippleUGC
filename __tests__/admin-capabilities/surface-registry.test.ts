/**
 * THE SURFACE REGISTRY — the shape of the whole permission model.
 *
 * Owner (2026-08-27): *"these partner admin accounts need to have toggles and
 * management for all admin pages and toggles"* + *"pages as a higher level
 * thing in case I dont want some admins to see certain pages entirely"*.
 *
 * The properties that make this safe rather than decorative:
 *   1. Every admin TAB is owned by exactly one surface — no orphan, no double.
 *   2. Every admin PAGE on disk resolves to a surface, or is on an explicit
 *      allowlist. This is what stops the NEXT standalone page shipping ungated.
 *   3. `page:admins` is unstorable. No grant may ever unlock the grant screen.
 *   4. An ACTION without its PAGE is dropped, so switching a page off is one
 *      edit the owner cannot half-do.
 *   5. No preset hands out a sensitive grant.
 *   6. A grant string is never renamed or removed — only tombstoned.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ADMIN_TABS } from "@/lib/admin/admin-tabs";
import {
  ADMIN_GRANTS,
  ADMIN_GRANT_LABELS,
  ADMIN_GRANT_PRESETS,
  ADMIN_SURFACES,
  ADMIN_SURFACE_IDS,
  CONTENT_PRESET,
  GRANT_IS_SENSITIVE,
  PARTNER_PRESET,
  RETIRED_ADMIN_GRANTS,
  SUPPORT_PRESET,
  adminSurfaceForPath,
  grantedSurfaces,
  isAdminGrant,
  sanitizeGrants,
  scopedAdminTabs,
  surfaceOfGrant,
  type AdminGrant,
} from "@/lib/admin/surfaces";

const ROOT = process.cwd();

describe("every tab belongs to exactly one surface", () => {
  it("no orphan tab and no tab owned twice", () => {
    const owners = new Map<string, string[]>();
    for (const id of ADMIN_SURFACE_IDS) {
      for (const tab of ADMIN_SURFACES[id].tabs) {
        owners.set(tab, [...(owners.get(tab) ?? []), id]);
      }
    }
    for (const tab of ADMIN_TABS) {
      expect(owners.get(tab), `tab "${tab}" is owned by no surface`).toBeDefined();
      expect(owners.get(tab)!.length, `tab "${tab}" is owned twice`).toBe(1);
    }
    // And no surface claims a slug that is not a real tab.
    for (const [tab] of owners) {
      expect(ADMIN_TABS as readonly string[]).toContain(tab);
    }
  });

  it("the editor-training surface owns all three community-builder tabs", () => {
    // They share ONE authorization boundary (resolvePlatformOrgForAdmin), so
    // splitting them into three grants would be a lie.
    expect(scopedAdminTabs(["page:editor-training"])).toEqual([
      "editor-course",
      "editor-roadmap",
      "editor-resources",
    ]);
  });
});

describe("every admin PAGE on disk is claimed or explicitly allowlisted", () => {
  /**
   * `/admin` itself is the shell: it renders only the tabs the viewer holds, so
   * it needs no surface. Anything ELSE under app/admin/** must resolve, or the
   * middleware wall denies it to every scoped admin (fail-closed) and this test
   * makes that a deliberate decision rather than an accident.
   */
  const FULL_ADMIN_PAGES = ["/admin"];

  it("keeps the calculator full-admin-only and outside grantable surfaces", () => {
    expect(adminSurfaceForPath("/admin/credits/calculator")).toBe("credit-calculator");
    expect(ADMIN_SURFACES["credit-calculator"].tabs).toEqual(["credit-calculator"]);
    expect(ADMIN_SURFACES["credit-calculator"].grantable).toBe(false);
    expect(ADMIN_GRANTS).not.toContain("page:credit-calculator");
    const page = fs.readFileSync(path.join(ROOT, "app/admin/credits/calculator/page.tsx"), "utf8");
    expect(page).toContain('import { isAdminAuthenticated } from "@/lib/admin-auth"');
    expect(page).toMatch(/if\s*\(!\(await isAdminAuthenticated\(\)\)\)\s*notFound\(\)/);
  });

  it("resolves or is allowlisted", () => {
    const dir = path.join(ROOT, "app/admin");
    const pages: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) {
          if (e.name === "__tests__" || e.name === "components") continue;
          walk(p);
        } else if (e.name === "page.tsx") {
          const rel = "/" + path.relative(ROOT, path.dirname(p)).replace(/^app\//, "");
          // Strip dynamic segments — a surface owns the whole prefix.
          pages.push(rel.replace(/\/\[[^\]]+\]/g, ""));
        }
      }
    };
    walk(dir);
    expect(pages.length).toBeGreaterThan(0);
    for (const p of pages) {
      if (FULL_ADMIN_PAGES.includes(p)) continue;
      expect(adminSurfaceForPath(p), `no surface claims the admin page ${p}`).not.toBeNull();
    }
  });

  it("longest-prefix wins and an unclaimed path is null (fail closed)", () => {
    expect(adminSurfaceForPath("/admin/escrow")).toBe("escrow");
    expect(adminSurfaceForPath("/admin/escrow/abc123")).toBe("escrow");
    expect(ADMIN_SURFACES.escrow.tabs).toEqual(["escrow"]);
    expect(adminSurfaceForPath("/admin/portfolios")).toBe("portfolio-builder");
    expect(adminSurfaceForPath("/admin/portfolio-brands")).toBe("portfolio-builder");
    expect(adminSurfaceForPath("/admin")).toBeNull();
    expect(adminSurfaceForPath("/admin/brand-new-page")).toBeNull();
    // A prefix must not match a longer sibling by accident.
    expect(adminSurfaceForPath("/admin/escrowington")).toBeNull();
  });
});

describe("the grant list", () => {
  it("is exactly the grantable pages plus their actions", () => {
    const pages = ADMIN_SURFACE_IDS.filter((id) => ADMIN_SURFACES[id].grantable);
    const actions = ADMIN_SURFACE_IDS.flatMap((id) =>
      ADMIN_SURFACES[id].actions.map((a) => `${id}.${a}`),
    );
    expect(ADMIN_GRANTS.length).toBe(pages.length + actions.length);
    // 20 surfaces, two of them (Admins and Credit Calculator) deliberately
    // ungrantable, 10 actions.
    expect(ADMIN_SURFACE_IDS.length).toBe(20);
    expect(pages.length).toBe(18);
    expect(actions.length).toBe(10);
    expect(ADMIN_GRANTS.length).toBe(28);
  });

  it("labels and the sensitivity map are TOTAL over the grant type", () => {
    // Both are `Record<AdminGrant, …>`, so a new grant without an entry is a
    // tsc error. This asserts the runtime side of the same promise.
    for (const g of ADMIN_GRANTS) {
      expect(typeof ADMIN_GRANT_LABELS[g]).toBe("string");
      expect(ADMIN_GRANT_LABELS[g].length).toBeGreaterThan(0);
      expect(typeof GRANT_IS_SENSITIVE[g]).toBe("boolean");
    }
  });

  it("pins the exact sensitive set", () => {
    expect(ADMIN_GRANTS.filter((g) => GRANT_IS_SENSITIVE[g]).slice().sort()).toEqual(
      [
        "escrow.adjust",
        "invoices.send",
        "manage.credits",
        "manage.destructive",
        "editors.payout",
        "page:campaigns",
        "page:costs",
        "page:editors",
        "page:escrow",
        "page:invoices",
        "page:referrals",
        "page:stats",
        "settings.payouts",
        "settings.security",
      ].sort(),
    );
  });

  it("page:settings alone is NOT sensitive — it writes nothing on its own", () => {
    // Every settings FIELD is action-gated (lib/admin/settings-permissions.ts),
    // so the page grant only renders the tab.
    expect(GRANT_IS_SENSITIVE["page:settings"]).toBe(false);
  });
});

describe("the Admins page can never be granted", () => {
  it("page:admins is not a grant and is not storable", () => {
    expect(ADMIN_GRANTS).not.toContain("page:admins" as AdminGrant);
    expect(isAdminGrant("page:admins")).toBe(false);
    expect(sanitizeGrants(["page:admins"])).toEqual([]);
    expect(sanitizeGrants(["page:admins", "page:partner-calls"])).toEqual([
      "page:partner-calls",
    ]);
    expect(grantedSurfaces(["page:admins"])).toEqual([]);
  });
});

describe("sanitizeGrants is the trust boundary", () => {
  it("drops an ORPHAN action, so a page grant is the higher-level switch", () => {
    expect(sanitizeGrants(["settings.payouts"])).toEqual([]);
    expect(sanitizeGrants(["escrow.adjust"])).toEqual([]);
    expect(sanitizeGrants(["page:settings", "settings.payouts"]).slice().sort()).toEqual(
      ["page:settings", "settings.payouts"].sort(),
    );
  });

  it("drops junk of every shape", () => {
    for (const junk of [
      "EVERYTHING",
      "*",
      "",
      "page:",
      "page:invoces",
      "settings.payout",
      "PAGE:INVOICES",
      "page:invoices ",
    ]) {
      expect(sanitizeGrants([junk]), junk).toEqual([]);
    }
    expect(sanitizeGrants(null)).toEqual([]);
    expect(sanitizeGrants("page:invoices")).toEqual([]);
    expect(sanitizeGrants([1, {}, true])).toEqual([]);
  });

  it("is order-stable and de-duplicating, so equal grants compare equal", () => {
    const a = sanitizeGrants(["page:invoices", "invoices.send", "page:stats"]);
    const b = sanitizeGrants(["page:stats", "page:invoices", "invoices.send", "page:stats"]);
    expect(a).toEqual(b);
  });

  it("surfaceOfGrant reads both shapes", () => {
    for (const g of ADMIN_GRANTS) {
      expect(ADMIN_SURFACE_IDS).toContain(surfaceOfGrant(g));
    }
    expect(surfaceOfGrant("escrow.adjust")).toBe("escrow");
    expect(surfaceOfGrant("page:boosted-accounts")).toBe("boosted-accounts");
  });
});

describe("presets", () => {
  it("no preset contains a sensitive grant", () => {
    for (const preset of ADMIN_GRANT_PRESETS) {
      for (const g of preset.grants) {
        expect(GRANT_IS_SENSITIVE[g], `${preset.id} hands out ${g}`).toBe(false);
      }
    }
  });

  it("every preset is a valid, self-consistent grant set", () => {
    for (const preset of [PARTNER_PRESET, SUPPORT_PRESET, CONTENT_PRESET]) {
      expect(sanitizeGrants([...preset]).slice().sort()).toEqual([...preset].sort());
    }
  });
});

describe("tombstones — a grant string is never renamed or removed", () => {
  it("pins the exact grant list", () => {
    expect([...ADMIN_GRANTS]).toEqual([
      "page:stats",
      "page:manage",
      "page:campaigns",
      "page:boosted-accounts",
      "page:partner-calls",
      "page:settings",
      "page:referrals",
      "page:costs",
      "page:invoices",
      "page:inspiration-content",
      "page:portfolio-builder",
      "page:editors",
      "page:editor-training",
      "page:creator-roadmap",
      "page:system-health",
      "page:edit-jobs",
      "page:escrow",
      "page:refresh-tags",
      "manage.credits",
      "manage.destructive",
      "boosted-accounts.attach",
      "boosted-accounts.unboost",
      "settings.ops",
      "settings.security",
      "settings.payouts",
      "invoices.send",
      "editors.payout",
      "escrow.adjust",
    ]);
  });

  it("a retired id is tombstoned, never reused", () => {
    for (const retired of RETIRED_ADMIN_GRANTS) {
      expect(ADMIN_GRANTS as readonly string[]).not.toContain(retired);
      expect(isAdminGrant(retired)).toBe(false);
    }
  });
});
