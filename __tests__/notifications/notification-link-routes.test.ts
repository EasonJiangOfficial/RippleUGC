/**
 * __tests__/notifications/notification-link-routes.test.ts
 *
 * EVERY NOTIFICATION `linkUrl` MUST RESOLVE TO A REAL APP-ROUTER ROUTE.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * Seventeen payout notifications shipped pointing at `/creator/earnings`,
 * `/creator/payments`, `/creator/settings` and `/brand/payments/<id>`. None of
 * those routes has ever existed — there is no `app/creator` directory at all —
 * so every payout event (delivered, on the way, failed, details changed) sent
 * the recipient to a 404.
 *
 * The test that was supposed to catch this only asserted which BUCKET a URL
 * fell into (`lib/notifications/__tests__/surface.test.ts` — is it admin,
 * editor or creator?). `/creator/earnings` buckets perfectly. It is also a
 * dead link. A bucket check can never see that, which is exactly how all
 * seventeen passed.
 *
 * ═══ WHAT THIS DOES ════════════════════════════════════════════════════════
 * Enumerates the app router's ACTUAL routes off disk (every `page.tsx` under
 * `app/`) and asserts every statically-known `linkUrl:` value in the codebase
 * matches one, honouring route groups `(x)`, dynamic `[x]` and catch-all
 * `[...x]` segments.
 *
 * Derived from the filesystem, never from a hand-kept list — a route that is
 * renamed or deleted breaks the links that pointed at it, here, at test time.
 *
 * ⚠️ A `linkUrl` this cannot evaluate statically (a pass-through variable, a
 * helper call) is NOT silently ignored: it must be named in
 * `UNRESOLVABLE_EXPRESSIONS` below, so a new dynamic link forces a human to
 * decide instead of slipping through.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import path from "path";
import { notificationSurfaceFor } from "@/lib/notifications/surface";

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const APP_DIR = path.join(REPO_ROOT, "app");

/** Directories scanned for notification writers. */
const SOURCE_DIRS = ["app", "lib", "worker", "components"];
const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", ".git"]);

/**
 * Files that mention `linkUrl` as a COLUMN rather than writing one.
 * `lib/notifications/surface.ts` builds Prisma `where` fragments over the
 * linkUrl column (`{ linkUrl: `/${segment}` }`); those are query predicates,
 * not links a human ever clicks.
 */
const QUERY_BUILDER_FILES = new Set(["lib/notifications/surface.ts"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

// ── The real routes ────────────────────────────────────────────────────────

const CATCH_ALL = /^\[\[?\.\.\..+\]\]?$/;
const DYNAMIC = /^\[.+\]$/;

/**
 * Every renderable page route, as an array of pattern segments. Route groups
 * `(dashboard)` and parallel slots `@modal` are organisational only — Next
 * strips them from the URL, so we do too.
 */
function routePatterns(): string[][] {
  const patterns: string[][] = [];
  const visit = (dir: string, segs: string[]) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (SKIP_DIRS.has(entry) || entry === "api") continue;
        const invisible = /^\(.*\)$/.test(entry) || entry.startsWith("@");
        visit(full, invisible ? segs : [...segs, entry]);
      } else if (entry === "page.tsx" || entry === "page.ts") {
        patterns.push(segs);
      }
    }
  };
  visit(APP_DIR, []);
  return patterns;
}

const PATTERNS = routePatterns();

function segmentMatches(pattern: string, actual: string): boolean {
  if (CATCH_ALL.test(pattern)) return true;
  if (DYNAMIC.test(pattern)) return actual.length > 0;
  return pattern === actual;
}

/** Does `/a/b/c` land on a real page? */
export function routeExists(link: string): boolean {
  const pathOnly = link.split(/[?#]/, 1)[0] ?? "";
  const actual = pathOnly.split("/").filter((s) => s.length > 0);
  return PATTERNS.some((pattern) => {
    const catchAllAt = pattern.findIndex((s) => CATCH_ALL.test(s));
    if (catchAllAt >= 0) {
      if (actual.length < catchAllAt) return false;
    } else if (pattern.length !== actual.length) {
      return false;
    }
    return pattern.every((seg, i) => segmentMatches(seg, actual[i] ?? ""));
  });
}

// ── The links ──────────────────────────────────────────────────────────────

type LinkSite = { file: string; line: number; raw: string; links: string[] };

/** `const NAME = "/path"` anywhere in the scanned sources. */
function constantPaths(files: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(
      /(?:const|let)\s+([A-Z][A-Z0-9_]*)\s*(?::\s*string\s*)?=\s*["'`](\/[^"'`$]*)["'`]/g,
    )) {
      map.set(m[1], m[2]);
    }
  }
  return map;
}

/**
 * Every app path an expression can statically produce.
 *
 * ⚠️ A LIST, NOT A SINGLE VALUE — because the worst dead link in this codebase
 * was a FALLBACK: `params.linkUrl ?? "/creator/earnings"`, the default for
 * `notifyPayoutSent`. An "evaluate to one value, or give up" reader sees a
 * dynamic pass-through there and waves the whole line through, hiding the
 * literal 404 sitting next to it. So we validate every path literal the
 * expression mentions.
 *
 * A `${...}` interpolation becomes a placeholder segment — it is an id, so it
 * must land on a dynamic route.
 */
function candidatePaths(raw: string, consts: Map<string, string>): string[] {
  const expr = raw.trim().replace(/[,;]$/, "").trim();
  const found: string[] = [];
  // String and template literals that look like app paths.
  for (const m of expr.matchAll(/(["'`])(\/[^"'`]*)\1/g)) {
    found.push(
      m[2].replace(/\$\{([^}]*)\}/g, (_all, inner: string) =>
        consts.get(inner.trim()) ?? "__id__",
      ),
    );
  }
  // Bare SCREAMING_CASE identifiers that resolve to a known path constant.
  for (const m of expr.matchAll(/(?<![.\w])([A-Z][A-Z0-9_]{2,})(?![\w(])/g)) {
    const known = consts.get(m[1]);
    if (known) found.push(known);
  }
  return [...new Set(found)];
}

function collectLinkSites(): LinkSite[] {
  const files = SOURCE_DIRS.flatMap((d) => walk(path.join(REPO_ROOT, d)));
  const consts = constantPaths(files);
  const sites: LinkSite[] = [];
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    if (QUERY_BUILDER_FILES.has(rel)) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      // `linkUrl:` (an object property) or `linkUrl =` (a local, which is how
      // the `??` defaults above are written). `.linkUrl` is a READ, not a
      // write, so the lookbehind drops `params.linkUrl` and `permalinkUrl`.
      const m = line.match(
        /(?<![A-Za-z.])linkUrl\s*[:=]\s*(.+?)\s*[,;]?\s*(?:\/\/.*)?$/,
      );
      if (!m) return;
      const raw = m[1].trim();
      // Type declarations and Prisma selects/filters, not values.
      if (/^(string|true|false|null)\b/.test(raw) || raw.startsWith("{")) return;
      sites.push({ file: rel, line: i + 1, raw, links: candidatePaths(raw, consts) });
    });
  }
  return sites;
}

const SITES = collectLinkSites();

/** `file:line → /path` for every statically-known link that 404s. */
function deadLinks(): string[] {
  return SITES.flatMap((s) =>
    s.links
      .filter((link) => !routeExists(link))
      .map((link) => `${s.file}:${s.line} → ${link}`),
  );
}

/**
 * Links that genuinely cannot be resolved from source: a caller-supplied path
 * threaded through, or a helper that builds the URL from a row. ⚠️ Add to this
 * list only after checking the value really is a live route — it is not a way
 * to silence a dead link.
 */
const UNRESOLVABLE_EXPRESSIONS = [
  "params.linkUrl", // lib/notification-service.ts — caller-supplied pass-through
  "input.linkUrl", // lib/notify-admins.ts — caller-supplied pass-through
  "effect.linkUrl", // lib/payout/wise-webhook.ts — replays an effect built above
  // lib/editor/notifications.ts — `/posts/create?tab=planner&post=<id>`, or the
  // planner path when the row has no post. Both are live routes; covered by
  // lib/editor/__tests__ .
  "creatorEditRequestLink(row.scheduledPostId)",
  "creatorEditRequestLink(row?.scheduledPostId)",
];

/**
 * ⛔ DEAD LINKS THIS LANE WAS NOT ALLOWED TO TOUCH — a debt list, not a
 * pardon. Each entry is a REAL 404 that still ships. They are listed here
 * only so the guard can go green on the links it did fix while every NEW dead
 * link still fails, and a test below asserts each one is still dead, so the
 * entry must be DELETED the moment someone repoints it.
 *
 * `app/api/creator/editing-queue/request-editor/route.ts:100 → "/team"`
 *   There is no `/team` route. The team page exists twice, once per audience:
 *   `/brand/team` and `/community/team`. Owned by another lane.
 *
 * `lib/notification-service.ts:214,241 → "/creator/earnings"`
 *   The `params.linkUrl ?? "/creator/earnings"` DEFAULT of `notifyPayoutSent`
 *   and `notifyPayoutConfirmed` — the root cause of this whole class. LATENT,
 *   not live: nothing outside the tests calls either helper today, so no user
 *   has hit it. It should become `/finances` like the seventeen call sites
 *   already have. Owned by another lane.
 */
const KNOWN_DEAD_OUTSIDE_THIS_LANE = [
  "app/api/creator/editing-queue/request-editor/route.ts:100 → /team",
  "lib/notification-service.ts:214 → /creator/earnings",
  "lib/notification-service.ts:241 → /creator/earnings",
];

describe("notification linkUrl → real app-router route", () => {
  it("finds the app router's routes and the notification writers", () => {
    expect(PATTERNS.length).toBeGreaterThan(50);
    expect(SITES.length).toBeGreaterThan(30);
  });

  it("the route matcher agrees with the filesystem", () => {
    expect(routeExists("/finances")).toBe(true);
    expect(routeExists("/brand/payments")).toBe(true);
    expect(routeExists("/posts/abc")).toBe(true);
    expect(routeExists("/admin?tab=editors")).toBe(true);
    // Route groups are stripped from the URL by Next, so the page inside
    // app/(dashboard)/referrals is reachable at /referrals.
    expect(routeExists("/referrals")).toBe(true);
    // The four routes the payout notifications used to point at. None exists.
    expect(routeExists("/creator/earnings")).toBe(false);
    expect(routeExists("/creator/payments")).toBe(false);
    expect(routeExists("/creator/settings")).toBe(false);
    expect(routeExists("/brand/payments/pay_123")).toBe(false);
  });

  it("every statically-known linkUrl resolves to a real route", () => {
    expect(deadLinks().filter((d) => !KNOWN_DEAD_OUTSIDE_THIS_LANE.includes(d))).toEqual(
      [],
    );
  });

  it("the known-dead list has not rotted — every entry is still really dead", () => {
    // Once a listed link is repointed it stops being dead, and its entry must
    // be deleted rather than left to quietly pardon some future 404 that
    // happens to land on the same file and line.
    const dead = deadLinks();
    expect(KNOWN_DEAD_OUTSIDE_THIS_LANE.filter((k) => !dead.includes(k))).toEqual(
      [],
    );
  });

  it("repointing did not move any payout row to another surface", () => {
    // A notification's link also decides WHICH INBOX it appears in
    // (lib/notifications/surface.ts). Both the dead links and their
    // replacements are ordinary creator/brand rows, so nothing moved — assert
    // it rather than assume it, because a repoint onto `/admin` or `/editor`
    // would silently hide the row from the person it is addressed to.
    const before = ["/creator/earnings", "/creator/payments", "/creator/settings", "/brand/payments/pay_1"];
    const after = ["/finances", "/brand/payments"];
    for (const link of [...before, ...after]) {
      expect(notificationSurfaceFor(link)).toBe("creator");
    }
  });

  it("every non-static linkUrl is a known, deliberate exception", () => {
    const unknown = SITES.filter(
      (s) => s.links.length === 0 && !UNRESOLVABLE_EXPRESSIONS.includes(s.raw),
    ).map((s) => `${s.file}:${s.line} → ${s.raw}`);
    expect(unknown).toEqual([]);
  });
});
