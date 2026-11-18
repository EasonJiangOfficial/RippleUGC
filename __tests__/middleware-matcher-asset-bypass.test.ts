/**
 * middleware.ts `config.matcher` — the asset exclusion must never span a "/".
 *
 * THE BUG (authz bypass, whole class): the matcher excluded
 *   `.*\.(?:svg|png|jpg|jpeg|gif|webp)$`
 * and in a JS regex "." matches "/" too, so that lookahead matched WHOLE PATHS,
 * not just a filename. `GET /campaigns/x.png` (and /posts/…, /editor/…, /va/…,
 * /brand/creators/…, /admin/…, /api/admin/…) therefore never entered the
 * middleware, while Next still routed it to the real dynamic page — a dynamic
 * segment matches any non-slash string, dots included.
 *
 * Middleware is the ONLY server-side gate on those pages (their layouts are
 * "use client" defence-in-depth), so appending ".png" to a URL skipped all of
 * it at once: the anonymous-visitor wall on creator pages, the editor/VA
 * confinement, the brand and admin walls, the read-only impersonation non-GET
 * wall, and the CSP header. Every control in that file inherited the hole.
 *
 * These tests compile the REAL exported matcher with the SAME path-to-regexp
 * Next uses to build the middleware manifest, so they fail against the old
 * pattern and pass against the segment-anchored one.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { config } from "@/middleware";

const require_ = createRequire(import.meta.url);
const { pathToRegexp } = require_(
  "next/dist/compiled/path-to-regexp",
) as { pathToRegexp: (path: string) => RegExp };

/** True when middleware ACTUALLY runs for `pathname` in production. */
function middlewareRuns(pathname: string): boolean {
  return config.matcher.some((m) => pathToRegexp(m).test(pathname));
}

describe("middleware matcher: asset extensions cannot skip the route gates", () => {
  // The attack: a real, guarded page path whose LAST SEGMENT ends in an asset
  // extension. Every one of these was SKIPPED before the fix.
  it.each([
    "/campaigns/x.png",
    "/posts/x.png",
    "/dashboard/x.webp",
    "/settings/x.jpg",
    "/editor/x.png",
    "/editor/creator-id.svg",
    "/va/x.png",
    "/brand/creators/x.png",
    "/brand/team/editors/x.jpeg",
    "/admin/x.png",
    "/admin/escrow/x.gif",
    "/api/admin/x.png",
    "/api/brand/x.png",
    "/api/editor/x.png",
    "/api/va/x.png",
    "/community/creators/x.webp",
  ])("runs middleware for %s", (pathname) => {
    expect(middlewareRuns(pathname)).toBe(true);
  });

  it("runs middleware for ordinary app routes", () => {
    for (const p of ["/dashboard", "/campaigns/abc123", "/api/admin/foo", "/editor"]) {
      expect(middlewareRuns(p)).toBe(true);
    }
  });

  // The exclusion still has to do its original job: no middleware (and so no
  // 307 / no header rewriting) on genuine static files.
  it.each([
    "/favicon.ico",
    "/icon.png",
    "/robots.txt",
    "/og-image.png",
    "/logo-black.webp",
    "/profile-picture.jpeg",
    "/_next/static/chunks/main.js",
    "/_next/image",
    "/features/batch-upload.webp",
    // Regression pin: a 307 here makes the browser report "Failed to decode
    // downloaded font" and says nothing about middleware (app/globals.css
    // loads this face). The carve-out is a DIRECTORY, not an extension rule.
    "/fonts/noto-nastaliq-urdu-arabic.woff2",
    "/slider/ape-logo.png",
    "/models/brain.glb",
    "/images/paypal-wizard/step-1.png",
    // The landing page's public/landing/ assets: 17% of sampled middleware runs.
    "/landing/inspiration/tiles/1x/12.webp",
    "/landing/devices/iphone-air/model.gltf",
  ])("skips middleware for the static asset %s", (pathname) => {
    expect(middlewareRuns(pathname)).toBe(false);
  });

  it("never excludes a pattern that can cross a path separator", () => {
    for (const m of config.matcher) {
      // `.*\.ext$` (or any unbounded `.*` before an end-anchored suffix) is the
      // exact shape of the bug: it lets one filename rule swallow whole paths.
      expect(m).not.toMatch(/\.\*\\\.[^)]*\)?\$/);
    }
  });

  // The directory carve-outs are safe only while nothing in app/ answers on
  // those names. If a route is ever added there it would inherit the bypass,
  // so fail loudly at that moment instead of shipping a silent hole. Route
  // groups `(name)` and parallel slots `@name` are not URL segments, so
  // app/(marketing)/landing answers on /landing: they are stripped first.
  it("has no app route under any excluded static directory", () => {
    const dirs = config.matcher
      .flatMap((m) => m.split("|"))
      .filter((part) => /^[a-z0-9-]+\/$/.test(part))
      .map((part) => part.slice(0, -1));
    expect(dirs).toContain("landing");
    const offenders: string[] = [];
    const walk = (rel: string[]) => {
      const first = rel.find((seg) => !/^\(.+\)$/.test(seg) && !seg.startsWith("@"));
      if (first && dirs.includes(first)) offenders.push(`app/${rel.join("/")}`);
      for (const e of readdirSync(join(process.cwd(), "app", ...rel), { withFileTypes: true })) {
        if (e.isDirectory()) walk([...rel, e.name]);
      }
    };
    walk([]);
    expect(
      offenders,
      "the middleware matcher excludes these first URL segments as static directories — a route there would have no server-side gate",
    ).toEqual([]);
  });
});
