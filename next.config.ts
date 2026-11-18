import path from "node:path";
import type { NextConfig } from "next";
import { isQaWorktree } from "./scripts/qa/guard/qa-worktree";

/**
 * ⛔ `next dev` WAS THE ONE LAUNCHER WITH NO TREE-KEYED RAIL.
 *
 * `playwright.config.ts`, `vitest.setup.ts`, `integration/db.ts` and
 * `e2e/assert-local-database.ts` all key off the gitignored `.env.qa` at the
 * repo root; this file did not, while `package.json` ships `dev = next dev`.
 * A bare `npm run dev` in the sealed worktree therefore started an UNGUARDED
 * Next server — no egress deny, no child allow-list, no Prisma rail.
 *
 * Same key as the others, so it is inert in every other checkout (no `.env.qa`
 * exists on `v2/catchup`, on `main`, or on Vercel): in a QA worktree the guard
 * must actually be loaded, which `scripts/qa/infra/env.sh` and
 * `scripts/qa/infra/qa.sh` both do. `scripts/qa/infra/up.sh` goes through the
 * same door, so the documented way to boot a lane is unaffected.
 */
/**
 * ⛔ ROUND 4: THE PREDICATE IS THE GUARD ITSELF, NOT `QA_GUARD`'S PRESENCE.
 *
 * This line was `!process.env.QA_GUARD` — presence, exactly the mistake round 3
 * fixed for BASE_URL and repeated here. `env.sh` exports QA_GUARD, and a
 * caller's `NODE_OPTIONS=--max-old-space-size=9216` prefix REPLACES the
 * `--require` while leaving QA_GUARD behind, so the rail read "armed" for a
 * process with no guard in it. Measured: `QA_GUARD present = true` with
 * `guard installed = false`. `globalThis.__qaPreflightInstalled` is set by the
 * guard's own installEgressGuard(), so it cannot be true without the rails.
 */
if (isQaWorktree() && !(globalThis as { __qaPreflightInstalled?: boolean }).__qaPreflightInstalled) {
  throw new Error(
    [
      "next refused to start: this is a sealed QA worktree (.env.qa is present) and the egress",
      "guard is NOT installed in this process, so this server would reach the real internet.",
      `(QA_GUARD is ${process.env.QA_GUARD ? "set" : "unset"} — that variable is not the rail. A`,
      " NODE_OPTIONS= prefix replaces the --require that is.)",
      "",
      "  Boot a lane:            scripts/qa/infra/up.sh",
      "  Or one process by hand: scripts/qa/infra/qa.sh next dev",
      "  See docs/QA-ENV.md §7.",
    ].join("\n"),
  );
}

/** Every file lib/invoice/invoice-fonts.ts reads (its INVOICE_FONT_MODULES). */
const INVOICE_FONT_FILES = [
  "./node_modules/@fontsource/inter/files/inter-latin-400-normal.woff",
  "./node_modules/@fontsource/inter/files/inter-latin-700-normal.woff",
  "./node_modules/@fontsource/inter/files/inter-latin-900-normal.woff",
  "./node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff",
  "./node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff",
];

const nextConfig: NextConfig = {
  // ⛳ PREVIEW BUILDS DO NOT TYPE-CHECK; PRODUCTION DOES (2026-11-16, Vercel cost pass).
  // `Running TypeScript` was 82 s of a 177 s build (measured on
  // dpl_61mZ121GweSWJ4uUiK6R7x7XC1tD), billed per CPU-minute on an 8-vCPU
  // Enhanced machine, and it is the step that OOMed the build twice (see
  // __tests__/build-heap-config-guard.test.ts). Previews skip it: every push
  // already runs `tsc --noEmit` over the whole tree in the mandatory pre-push
  // gate (scripts/pre-push-ripple.mjs), and a red tsc refuses the push.
  // The production build still type-checks and fails safe. It is the only build
  // of main's merged tree (two green branches can merge into a red main), and
  // it also checks Next's generated route validator (<distDir>/types/validator.ts),
  // which a local `tsc` cannot. Vercel sets VERCEL_ENV in the build env. Pinned
  // by build-heap-config-guard.test.ts.
  typescript: { tsconfigPath: "tsconfig.build.json", ignoreBuildErrors: process.env.VERCEL_ENV !== "production" },
  // ⛔ PARALLEL QA LANES. Next 16 refuses a SECOND `next dev` started from the
  // same project DIRECTORY, whatever port it is given:
  //
  //     ⨯ Another next dev server is already running.
  //       - Local: http://localhost:3101   - PID: 87037
  //       - Dir:   …/.claude/worktrees/v2-qa
  //
  // The `turbopack.root` pin below fixes the CROSS-worktree case (one repo,
  // several worktrees); this is the SAME-worktree case, and the lock it trips
  // lives under the build directory. Giving each lane its own `distDir` is what
  // lets two hunters run at once out of one checkout.
  //
  // Unset everywhere else — `.next`, byte-for-byte what every other
  // environment (Vercel, the local gate, the owner's own dev server) uses. Only
  // `scripts/qa/infra/env.sh` sets it, and only when QA_LANE names a lane.
  distDir: process.env.QA_DIST_DIR || ".next",
  // Pin the Turbopack workspace root to THIS directory. Without this, Next
  // infers the root from the nearest shared lockfile — which, inside a git
  // worktree checked out alongside the main repo, is the PARENT repo's
  // package-lock.json. That makes Turbopack treat every worktree's `next dev`
  // as the SAME project instance and refuse to start a second one ("Another
  // next dev server is already running") even on a different port.
  turbopack: {
    root: path.join(__dirname),
  },
  // Dev-only allowlist. Next 16 blocks /_next/* asset + HMR requests from any
  // origin not listed here, and the failure mode is SILENT and very
  // misleading: the page still server-renders (HTML looks perfect, curl of the
  // route returns 200 with every field present) but React never hydrates, so
  // every button is inert. On /login that reads as "my password doesn't work"
  // — the Sign In click falls through to a native form submit and the browser
  // reloads to /login?, blank, with no error shown anywhere.
  //
  // The private LAN ranges are here so the dev server can be opened from a
  // phone on the same Wi-Fi (http://<your-lan-ip>:3200), which is the only way
  // to exercise the mobile layouts against real data.
  allowedDevOrigins: [
    "*.ngrok-free.dev",
    "192.168.*.*",
    "10.*.*.*",
    "172.16.*.*",
  ],
  serverExternalPackages: ["sharp", "@resvg/resvg-js"],
  // ⛔ SHARP'S LIBVIPS IS NOT TRACED, SO SHIP IT BY HAND (2026-10-25).
  //
  // Production threw on every hit of /api/videos/[id]/cover from 2026-09-07
  // (744 errors from 32 users in Vercel's report of 2026-10-25):
  //
  //     Could not load the "sharp" module using the linux-x64 runtime
  //     ERR_DLOPEN_FAILED: libvips-cpp.so.8.18.3: cannot open shared object file
  //
  // sharp 0.35 loads `@img/sharp-linux-x64/lib/sharp-linux-x64-<v>.node`, and
  // that binary links `libvips-cpp.so.<v>` from the sibling package
  // `@img/sharp-libvips-linux-x64/lib/` through its RPATH. No `require` names
  // the .so, so the build's file trace copies the .node and the libvips
  // package's index.js/package.json into the function, and NOT the 18MB library
  // the .node cannot start without. Measured in a local `next build`: the
  // route's .nft.json listed 390 files and no libvips-cpp.so.
  //
  // Not the `allowScripts` warning on the Vercel build: the sharp it names
  // (0.34.5) is the copy nested under `next`; the top-level 0.35.3 this route
  // loads has no install script at all.
  //
  // Two shapes here are load-bearing, both measured with Turbopack builds:
  //  · The key is `*`, not `[id]`. A literal `/api/videos/[id]/stream` key
  //    added nothing to that route's trace.
  //  · The path names the EXACT file. Turbopack matches include globs anywhere
  //    in a path, so `@img/sharp-libvips-linux-x64/lib/**/*` also shipped
  //    `next/node_modules/@img/.../libvips-cpp.so.8.17.3`, 16.6MB that nothing
  //    loads, and an outputFileTracingExcludes entry for it did not remove it.
  //    A sharp bump that moves libvips must update the version here.
  //
  // __tests__/sharp-libvips-trace-guard.test.ts walks the import graph from
  // every route and fails when one reaches sharp without this file, or when the
  // file named here is not the one the installed binding links.
  outputFileTracingIncludes: {
    "/api/videos/*/cover": ["./node_modules/@img/sharp-libvips-linux-x64/lib/libvips-cpp.so.8.18.3"],
    // ⛔ THE INVOICE PDF FONTS, SAME CLASS (2026-10-25). lib/invoice/invoice-fonts.ts
    // reads five @fontsource WOFFs by path for resvg. It used
    // `require.resolve(<variable>)`, which Turbopack compiles to an
    // unconditional "Cannot find module as expression is too dynamic" throw,
    // and no font was traced, so every invoice render on Vercel threw
    // InvoiceFontError. The module now reads them from
    // `process.cwd()/node_modules` (with turbopackIgnore, or the whole project
    // is traced into the function), and these keys ship them. Same two rules as
    // above: `*` for `[id]`, and exact file names. Matching is unanchored, so
    // even an exact `…-normal.woff` also ships its `.woff2` sibling (measured
    // 2026-10-25: the PDF route traces 308 files, 10 of them @fontsource, the
    // five WOFFs and their five WOFF2s). A glob would widen that further.
    // __tests__/invoice-fonts-trace-guard.test.ts pins the list to
    // INVOICE_FONT_MODULES and every route that reaches invoice-fonts.ts.
    "/api/admin/invoices/*/pdf": [...INVOICE_FONT_FILES],
    "/api/admin/invoices/*/issue": [...INVOICE_FONT_FILES],
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "5mb",
    },
  },
  async rewrites() {
    return [];
  },
  async headers() {
    const securityHeaders = [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      { key: "X-DNS-Prefetch-Control", value: "on" },
      { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
      // CSP is set dynamically in middleware.ts with per-request nonce
    ];
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      // Every API route is noindex/nofollow. Widened from /api/auth/* on
      // 2026-08-14 after Google Safe Browsing flagged the site a SECOND time
      // and the sample URLs included /api/oauth/google-drive/callback — an
      // OAuth callback outside the NextAuth namespace. robots.txt already
      // Disallows /api/, but Disallow only stops crawling, not indexing (a URL
      // learned from a link or from Chrome telemetry can still be indexed
      // URL-only); X-Robots-Tag is what actually forbids indexing.
      //
      // This does NOT by itself clear Safe Browsing — that system ignores both
      // robots.txt and noindex — but it costs nothing and keeps these URLs out
      // of any index. The real fix is the redirect shape (middleware.ts,
      // lib/oauth-callback.ts, lib/safe-redirect.ts).
      {
        source: "/api/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      // NextAuth API + OAuth callback additionally get `no-referrer`, so
      // Google's one-time `code` never leaks via the Referer header — even
      // same-origin. This entry is placed AFTER the "/(.*)" block so its
      // Referrer-Policy: no-referrer is the LAST value for /api/auth/* and
      // wins over the site-wide strict-origin-when-cross-origin per the
      // Referrer-Policy spec.
      {
        source: "/api/auth/:path*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
      // Belt-and-suspenders noindex on the auth/account pages alongside the
      // per-route layout `metadata.robots` (index:false). Response-header
      // X-Robots-Tag is honored by Googlebot even if the HTML meta tag is
      // missed. `follow` is left to each page's metadata (login/register
      // keep follow:true so link equity flows to indexable pages).
      {
        source: "/login",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
      {
        source: "/login/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
      {
        source: "/register",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
      {
        source: "/verify-email",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
      {
        source: "/settings",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
      {
        source: "/settings/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
    ];
  },
};

export default nextConfig;
