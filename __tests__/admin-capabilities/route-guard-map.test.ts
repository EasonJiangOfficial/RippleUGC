/**
 * THE ROUTE → GRANT MAP. The single mechanism that makes ~130 mechanical guard
 * edits safe, and keeps them safe.
 *
 * Owner (2026-08-27): *"toggles and management for all admin pages"*. Gating 90
 * route files by hand is exactly the kind of change where one missed file is
 * invisible until someone reaches it. So the map is CHECKED IN, and:
 *
 *   · a route file that names a grant not in this map fails;
 *   · a NEW route file under app/api/admin fails until it is classified;
 *   · a file that reads `adminRole` directly fails — that is the class of bug
 *     that let `costs` and `costs/per-user` bypass lib/admin-auth.ts entirely;
 *   · a grant that NO route, page guard or settings field enforces fails,
 *     because a grant nobody honours is a lie to the owner.
 *
 * The FULL_ADMIN_ONLY allowlist is the other half: naming a file there is a
 * deliberate decision that no grant may ever reach it.
 *
 * ⚠️ THIS MAP ONLY PROVES A ROUTE NAMES THE GRANT THE MAP SAYS. It cannot tell
 * you the CLASSIFICATION is right — it was green while `page:escrow` (a READ
 * grant) executed the largest escrow adjustments in the product. The
 * assignments themselves are asserted in
 * `__tests__/admin-capabilities/grant-assignment.test.ts`, which refuses a
 * scoped admin holding only the read grant at the money routes.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ADMIN_GRANTS, RETIRED_ADMIN_SURFACES } from "@/lib/admin/surfaces";

const ROOT = process.cwd();

/**
 * Files that stay `requireAdmin()` — FULL ADMIN ONLY — forever, with the reason.
 */
const FULL_ADMIN_ONLY: Record<string, string> = {
  "app/api/admin/credit-calculator/route.ts":
    "Contains Ripple's private direct costs and contribution margins; never grantable to scoped admins.",
  "app/api/admin/admins/route.ts":
    "THE escalation door. A grant here would let a scoped admin grant itself everything.",
  "app/api/admin/scrape-smoke/route.ts":
    "Hand-invoked diagnostic with no UI and no owning tab.",
  "app/api/editor/creators/[id]/drive-watch/route.ts":
    "Editor route with an admin fallback; no admin tab owns it.",
  "app/api/admin/impersonate/route.ts":
    "Impersonation is the highest-blast-radius admin action. The old " +
    "`manage.impersonate` grant admitted a scoped admin, wrote an audit row " +
    "and a cookie, and then every consumer refused the swap anyway — a grant " +
    "that minted audit rows and nothing else. Retired, not wired up.",
  "app/api/admin/impersonate/exit/route.ts":
    "NO guard by design — a demoted admin must still be able to clear the cookie.",
  "app/api/admin/impersonate/status/route.ts":
    "NO handler guard by design — the impersonation trust chain is the check.",
};

/** Every route file, and the exact set of grants its handlers may name. */
const ROUTE_GRANTS: Record<string, string[]> = {
  // ── stats ────────────────────────────────────────────────────────────────
  "app/api/admin/worker-status/route.ts": ["page:stats"],
  "app/api/admin/usage/route.ts": ["page:stats"],
  // GET is the stats dashboard; PATCH is the Manage tab AND the second
  // escalation door (it writes adminRole behind a bare requireAdmin()).
  "app/api/admin/route.ts": ["page:stats", "page:manage", "manage.destructive"],

  // ── manage ───────────────────────────────────────────────────────────────
  "app/api/admin/users/route.ts": ["manage.destructive"],
  "app/api/admin/brands/route.ts": ["manage.destructive"],
  "app/api/admin/credits/[userId]/route.ts": ["manage.credits"],
  // Was the Boosted Snapchat refund. Retired 2026-10-21: answers 410 to everyone.
  "app/api/admin/posts/[id]/snapchat-refund/route.ts": [] /* 410 BOOSTED_RETIRED stub (2026-10-21): no grant, no data */,
  // One read route, two views: creator money requires the credit grant;
  // editor work/pay requires the editor page grant.
  "app/api/admin/people/[userId]/route.ts": ["manage.credits", "page:editors"],
  // GET reads the editor account on the editor page grant; POST (password
  // reset) is a bare requireAdmin() — it hands out a working credential.
  "app/api/admin/people/[userId]/account/route.ts": ["page:editors"],

  // ── campaigns ────────────────────────────────────────────────────────────
  "app/api/admin/campaigns/route.ts": [
    "page:campaigns",
    "page:inspiration-content",
    "page:boosted-accounts",
  ],
  "app/api/admin/campaigns/[id]/route.ts": ["page:campaigns"],
  "app/api/admin/campaigns/[id]/logo/route.ts": ["page:campaigns"],
  "app/api/admin/campaigns/[id]/absorb/route.ts": ["page:campaigns"],
  "app/api/admin/campaigns/[id]/link-creators/route.ts": ["page:campaigns"],
  "app/api/admin/campaigns/group/route.ts": ["page:campaigns"],
  "app/api/admin/niches/route.ts": ["page:campaigns", "page:inspiration-content"],

  // ── boosted accounts ─────────────────────────────────────────────────────
  // ⛔ Retired 2026-10-21 with boosted posting: these answer 410 to everyone.
  "app/api/admin/campaigns/boosted/route.ts": [] /* 410 BOOSTED_RETIRED stub (2026-10-21): no grant, no data */,
  "app/api/admin/campaigns/[id]/connected-accounts/route.ts": [
    "boosted-accounts.attach",
  ],
  "app/api/admin/campaigns/[id]/swello-mapping/route.ts": [] /* 410 BOOSTED_RETIRED stub (2026-10-21): no grant, no data */,
  "app/api/campaigns/[id]/boost/route.ts": [] /* 410 BOOSTED_RETIRED stub (2026-10-21): no grant, no data */,

  // ── partner calls ────────────────────────────────────────────────────────
  "app/api/admin/partner-calls/route.ts": [] /* 410 BOOSTED_RETIRED stub (2026-10-21): no grant, no data */,
  "app/api/creator/partner-call/route.ts": [] /* 410 BOOSTED_RETIRED stub (2026-10-21): no grant, no data */,

  // ── settings ─────────────────────────────────────────────────────────────
  // Reaching the route is any-of; WHICH FIELDS you may write is decided per key
  // in lib/admin/settings-permissions.ts.
  "app/api/admin/settings/route.ts": ["page:settings", "page:creator-roadmap"],
  "app/api/admin/brand-billing/route.ts": ["page:settings", "page:invoices"],
  "app/api/admin/brand-billing/invoice/route.ts": ["invoices.send"],
  "app/api/admin/payout-treasury/route.ts": ["settings.payouts"],
  "app/api/admin/payout-treasury/verify/route.ts": ["settings.payouts"],
  "app/api/admin/discord-trending-feed/route.ts": ["settings.security"],
  "app/api/admin/discord-trending-feed/retry/route.ts": ["settings.security"],
  "app/api/admin/discord-health/route.ts": ["page:settings"],
  // The outbox reconciliation queue: GET lists UNKNOWN rows, POST records the
  // human's answer. Ops, not money — it reconciles DELIVERY of an e-mail and
  // never moves an amount, so it sits with the other system-health surfaces.
  "app/api/admin/email-outbox/route.ts": ["page:system-health"],

  // ── referrals ────────────────────────────────────────────────────────────
  "app/api/admin/referrals/route.ts": ["page:referrals"],
  "app/api/admin/referrals/[id]/invalidate/route.ts": ["page:referrals"],
  "app/api/admin/referrals/settings/route.ts": ["page:referrals"],

  // ── costs (was a hand-rolled adminRole check — Gap B) ────────────────────
  "app/api/admin/costs/route.ts": ["page:costs"],
  "app/api/admin/costs/per-user/route.ts": ["page:costs"],

  // ── invoices ─────────────────────────────────────────────────────────────
  "app/api/admin/invoices/route.ts": ["page:invoices"],
  "app/api/admin/invoices/[id]/route.ts": ["page:invoices"],
  "app/api/admin/invoices/[id]/issue/route.ts": ["page:invoices"],
  "app/api/admin/invoices/[id]/mark-paid/route.ts": ["page:invoices"],
  "app/api/admin/invoices/[id]/void/route.ts": ["page:invoices"],
  "app/api/admin/invoices/[id]/pdf/route.ts": ["page:invoices"],
  "app/api/admin/invoices/prefill/route.ts": ["page:invoices"],

  // ── inspiration ──────────────────────────────────────────────────────────
  "app/api/admin/inspiration/route.ts": ["page:inspiration-content"],
  "app/api/admin/inspiration/popular/route.ts": ["page:inspiration-content"],
  "app/api/admin/inspiration/popular-review/route.ts": ["page:inspiration-content"],
  "app/api/admin/inspiration/backfill-mediaurls/route.ts": ["page:inspiration-content"],
  "app/api/admin/inspiration/bulk-enrich-creators/route.ts": ["page:inspiration-content"],
  "app/api/admin/inspiration/discover-formats/route.ts": ["page:inspiration-content"],
  "app/api/admin/inspiration/seed-trend-from-creators/route.ts": [
    "page:inspiration-content",
  ],
  "app/api/admin/inspiration/sync-group-inspiration/route.ts": [
    "page:inspiration-content",
  ],
  "app/api/admin/inspiration/sync-popular-creators/route.ts": [
    "page:inspiration-content",
  ],
  "app/api/admin/trending-formats/route.ts": ["page:inspiration-content"],
  "app/api/admin/trending-formats/[id]/videos/[videoId]/refetch/route.ts": [
    "page:inspiration-content",
  ],
  "app/api/admin/creators/route.ts": ["page:inspiration-content"],

  // ── portfolio builder (incl. the two standalone duplicate pages) ─────────
  "app/api/admin/portfolio-builder/overview/route.ts": ["page:portfolio-builder"],
  "app/api/admin/portfolio-builder/brands/route.ts": ["page:portfolio-builder"],
  "app/api/admin/portfolio-builder/brands/upload-url/route.ts": ["page:portfolio-builder"],
  "app/api/admin/portfolio-builder/portfolios/[id]/route.ts": ["page:portfolio-builder"],
  "app/api/admin/portfolio-builder/portfolios/[id]/brief/route.ts": [
    "page:portfolio-builder",
  ],
  "app/api/admin/portfolio-builder/portfolios/[id]/logs/route.ts": [
    "page:portfolio-builder",
  ],
  "app/api/admin/portfolio-builder/portfolios/[id]/owner/route.ts": [
    "page:portfolio-builder",
  ],
  "app/api/admin/portfolio-builder/portfolios/[id]/regenerate/route.ts": [
    "page:portfolio-builder",
  ],
  "app/api/admin/portfolio-builder/settings/route.ts": ["page:portfolio-builder"],
  "app/api/admin/portfolios/route.ts": ["page:portfolio-builder"],
  "app/api/admin/portfolio-brands/route.ts": ["page:portfolio-builder"],

  // ── editors ──────────────────────────────────────────────────────────────
  "app/api/admin/editors/route.ts": ["page:editors"],
  // Money OUT is `editors.payout`; the queue and the tables are `page:editors`.
  "app/api/admin/editor-earnings/route.ts": ["page:editors", "editors.payout"],
  "app/api/admin/editor-withdrawals/route.ts": ["page:editors", "editors.payout"],
  "app/api/admin/editor-tax-forms/route.ts": ["page:editors"],
  "app/api/admin/edit-request-escalations/route.ts": ["page:editors"],
  "app/api/admin/edit-request-escalations/[id]/route.ts": ["page:editors"],
  "app/api/admin/edit-escalations/route.ts": ["page:editors"],
  "app/api/admin/edit-escalations/[id]/route.ts": ["page:editors"],

  // ── the edit lane (read-only) ────────────────────────────────────────────
  "app/api/admin/edit-jobs/route.ts": ["page:edit-jobs"],
  "app/api/admin/edit-requests/route.ts": ["page:edit-jobs"],

  // ── creator roadmap ──────────────────────────────────────────────────────
  "app/api/admin/creator-roadmap/material/route.ts": ["page:creator-roadmap"],
  "app/api/admin/creator-roadmap/adopt-course/route.ts": ["page:creator-roadmap"],

  // ── system health ────────────────────────────────────────────────────────
  "app/api/admin/alerts/route.ts": ["page:system-health"],
  "app/api/admin/alerts/[id]/resolve/route.ts": ["page:system-health"],
  "app/api/admin/alerts/aggregate/route.ts": ["page:system-health"],
  "app/api/admin/alerts/count/route.ts": ["page:system-health"],
  "app/api/admin/alerts/rates/route.ts": ["page:system-health"],
  "app/api/admin/alerts/summary/route.ts": ["page:system-health"],
  "app/api/admin/debug-requests/route.ts": ["page:system-health"],
  "app/api/admin/feedback/route.ts": ["page:system-health"],

  // ── escrow — the highest-risk surface in the panel ───────────────────────
  "app/api/admin/escrow/route.ts": ["page:escrow"],
  // GET is the read; PATCH flips `escrowEnabled`, which is a money control.
  "app/api/admin/escrow/[brandId]/route.ts": ["page:escrow", "escrow.adjust"],
  // ⚠️ These two USED to be classified `page:escrow`, and that was the bug the
  // map pinned rather than caught: a proposal exists precisely because the
  // amount was over ESCROW_MAX_ADJUSTMENT_CENTS or was a credit onto a FROZEN
  // account, and approving it posts the ledger entry / performs the unfreeze.
  // Creating the adjustment cost `escrow.adjust`; executing it cost the read
  // grant. The two-man rule was inverted.
  "app/api/admin/escrow/proposals/[proposalId]/approve/route.ts": ["escrow.adjust"],
  "app/api/admin/escrow/proposals/[proposalId]/reject/route.ts": ["escrow.adjust"],
  "app/api/admin/escrow/[brandId]/adjust/route.ts": ["escrow.adjust"],
  "app/api/admin/escrow/[brandId]/debt/repay/route.ts": ["escrow.adjust"],
  "app/api/admin/escrow/[brandId]/freeze/route.ts": ["escrow.adjust"],
  "app/api/admin/escrow/[brandId]/unfreeze/route.ts": ["escrow.adjust"],

  // ── refresh tags (admin-only, owned by no tab) ───────────────────────────
  "app/api/refresh/tags/route.ts": ["page:refresh-tags"],
  "app/api/refresh/tags/[id]/route.ts": ["page:refresh-tags"],
  "app/api/refresh/tags/[id]/refresh/route.ts": ["page:refresh-tags"],
  "app/api/refresh/tags/[id]/targets/route.ts": ["page:refresh-tags"],
  "app/api/refresh/tags/assignments/route.ts": ["page:refresh-tags"],
};

function listRouteFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === "__tests__") continue;
        walk(p);
      } else if (e.name === "route.ts") {
        out.push(path.relative(ROOT, p));
      }
    }
  };
  walk(path.join(ROOT, dir));
  return out.sort();
}

/** Source with comments removed, so a docblock never counts as a call site. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Grants NAMED at a real call site (not in a doc comment). */
function grantsNamedIn(rel: string): string[] {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  const direct = [...src.matchAll(/await require(?:Admin|AdminAny)\(\s*"([^"]+)"/g)].map(
    (m) => m[1],
  );
  // `requireAdminAny(["a", "b"])` — an INLINE array. Without this the scanner
  // silently under-reports a route's grants, which in a guard whose whole job
  // is to notice an ungated route is the wrong direction to be wrong in.
  const inline: string[] = [];
  for (const m of src.matchAll(/await requireAdminAny\(\s*\[([^\]]*)\]/g)) {
    inline.push(...[...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
  }
  const viaConst: string[] = [];
  for (const m of src.matchAll(/await requireAdminAny\((\w+)\)/g)) {
    const decl = new RegExp(`${m[1]}[^=]*=\\s*\\[([^\\]]*)\\]`, "s").exec(src);
    if (decl) viaConst.push(...[...decl[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
  }
  return [...new Set([...direct, ...inline, ...viaConst])].sort();
}

const ADMIN_ROUTE_FILES = listRouteFiles("app/api/admin");

describe("every admin route file is classified", () => {
  it("person report binds creator money and editor views to their distinct read grants", () => {
    const source = stripComments(fs.readFileSync(path.join(ROOT, "app/api/admin/people/[userId]/route.ts"), "utf8"));
    expect(source).toMatch(/view === "creator"\s*\? await requireAdmin\("manage\.credits"\)\s*: await requireAdmin\("page:editors"\)/);
    expect(grantsNamedIn("app/api/admin/people/[userId]/route.ts")).toEqual(["manage.credits", "page:editors"]);
  });
  it("no unclassified file — a NEW route fails until the map is updated", () => {
    const unclassified = ADMIN_ROUTE_FILES.filter(
      (f) => !(f in ROUTE_GRANTS) && !(f in FULL_ADMIN_ONLY),
    );
    expect(unclassified, "add these to ROUTE_GRANTS or FULL_ADMIN_ONLY").toEqual([]);
  });

  it("no stale entry — a DELETED route must leave the map", () => {
    for (const f of Object.keys(ROUTE_GRANTS)) {
      expect(fs.existsSync(path.join(ROOT, f)), `${f} is in the map but not on disk`).toBe(
        true,
      );
    }
    for (const f of Object.keys(FULL_ADMIN_ONLY)) {
      expect(fs.existsSync(path.join(ROOT, f)), `${f} is allowlisted but not on disk`).toBe(
        true,
      );
    }
  });

  it("every classified file names exactly the grants the map says", () => {
    for (const [f, expected] of Object.entries(ROUTE_GRANTS)) {
      expect(grantsNamedIn(f), f).toEqual([...expected].sort());
    }
  });

  it("every named grant is a real grant", () => {
    for (const f of Object.keys(ROUTE_GRANTS)) {
      for (const g of grantsNamedIn(f)) {
        expect(ADMIN_GRANTS as readonly string[], `${f} names "${g}"`).toContain(g);
      }
    }
  });

  it("a FULL_ADMIN_ONLY file names NO grant at all", () => {
    for (const f of Object.keys(FULL_ADMIN_ONLY)) {
      expect(grantsNamedIn(f), `${f} must stay full-admin-only`).toEqual([]);
    }
  });

  it("the grant screen's own route is bare requireAdmin(), with no any-of", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "app/api/admin/admins/route.ts"),
      "utf8",
    );
    expect(src).toContain("await requireAdmin();");
    expect(src).not.toContain("requireAdminAny");
  });
});

describe("no admin route hand-rolls its own adminRole check (the Gap B class)", () => {
  it("nothing under app/api/admin reads adminRole directly", () => {
    const offenders = ADMIN_ROUTE_FILES.filter((f) => {
      const src = fs.readFileSync(path.join(ROOT, f), "utf8");
      // The admins route legitimately READS and WRITES adminRole as data — it
      // is the grant screen. Everything else must go through lib/admin-auth.
      if (f === "app/api/admin/admins/route.ts") return false;
      if (f === "app/api/admin/route.ts") return false; // PATCH edits adminRole as data
      return /adminRole\s*[!=]==?\s*"ADMIN"/.test(stripComments(src));
    });
    expect(offenders, "these bypass lib/admin-auth.ts entirely").toEqual([]);
  });
});

describe("no grant is a lie — something enforces every one of them", () => {
  it("each grant appears in a route, a page guard, or the settings field map", () => {
    const enforcers = [
      ...ADMIN_ROUTE_FILES,
      ...listRouteFiles("app/api/refresh"),
      "app/api/campaigns/[id]/boost/route.ts",
      "app/api/creator/partner-call/route.ts",
      "lib/community/auth.ts",
      "lib/admin/settings-permissions.ts",
      "app/admin/escrow/layout.tsx",
      "middleware.ts",
    ];
    const haystack = enforcers
      .map((f) => fs.readFileSync(path.join(ROOT, f), "utf8"))
      .join("\n");
    // A grant of a RETIRED surface (boosted accounts, partner calls —
    // 2026-10-21) stays a valid string for stored rows, but its routes are 410
    // stubs, so nothing is expected to enforce it any more.
    const retired = (g: string) =>
      [...RETIRED_ADMIN_SURFACES].some(
        (id) => g === `page:${id}` || g.startsWith(`${id}.`),
      );
    for (const g of ADMIN_GRANTS.filter((x) => !retired(x))) {
      expect(haystack.includes(`"${g}"`), `nothing enforces ${g}`).toBe(true);
    }
  });
});
