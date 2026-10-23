/**
 * GUARD: no App Router route may touch Postgres during `next build`.
 *
 * WHY THIS EXISTS (2026-09-03)
 * ────────────────────────────
 * Two changes combined into a broken build:
 *
 *   1. #1595 removed `headers()` from the root layout so routes stop being
 *      forced dynamic. This also broke nonce-based CSP on static pages. The
 *      side effect is that Next now PRERENDERS every route it believes it can.
 *   2. `DATABASE_URL` / `DIRECT_URL` / `REDIS_URL` / `STRIPE_SECRET_KEY` were
 *      removed from the Vercel *Preview* scope, because V2 previews were
 *      running against production data.
 *
 * Together: any route whose layout or page reaches the database is now
 * evaluated during `next build`, and Preview has no database. Every preview
 * build of `main` failed with:
 *
 *     Invalid `prisma.referralProgramSettings.upsert()` invocation:
 *     error: Environment variable not found: DATABASE_URL.
 *     Error occurred prerendering page "/referrals".
 *     Export encountered an error on /(dashboard)/referrals/page: /referrals
 *
 * Production builds "survived" only by querying the PRODUCTION database from a
 * build box, which is wrong on its own terms. The rule is therefore absolute
 * and independent of which env a build runs in:
 *
 *     ⛔ NO ROUTE MAY TOUCH THE DATABASE AT BUILD TIME.
 *
 * The root now awaits connection() for nonce-based CSP. Keep this database
 * guard too: page-local markers protect build-time queries independently.
 *
 * WHY A MARKER AND NOT "NEXT WILL FIGURE IT OUT"
 * ──────────────────────────────────────────────
 * Next bails out of prerendering when it sees a dynamic request API
 * (`cookies()`, `headers()`, `getServerSession`). Most of these routes DO call
 * one — but only because the auth guard happens to run before the query. That
 * ordering is an implementation detail: `/referrals` read the admin toggle from
 * Postgres BEFORE `getServerSession`, so Next never got the chance to bail out.
 * An explicit `export const dynamic` is the only version of this that a
 * refactor cannot silently undo.
 *
 * ⚠️ FIXING A FAILURE HERE
 * ────────────────────────
 * Add `export const dynamic = "force-dynamic"` to the offending route file.
 * Do NOT:
 *   - restore `DATABASE_URL` to the Preview scope (that re-opens previews
 *     writing to production data),
 *   - or set a fake/dummy `DATABASE_URL` for builds (that hides the whole
 *     class of bug rather than fixing it).
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const PRISMA = "@/lib/prisma";

/**
 * Strip comments so a fully commented-out implementation does not read as live
 * code. Two real files depend on this: `app/marketplace/page.tsx` and
 * `app/video-feedback/page.tsx` are both disabled features whose original
 * bodies (imports included) are preserved commented-out for restoration.
 *
 * Deliberately line-oriented rather than a real tokenizer: it removes `/* … *\/`
 * blocks and any line whose first non-space character is `//` or `*`, so a `//`
 * inside a string literal (`"https://…"`) is never touched.
 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*)/.test(line))
    .join("\n");
}

function read(abs: string): string {
  return stripComments(readFileSync(abs, "utf8"));
}

/** Module specifiers this file imports from (live code only). */
function importsOf(abs: string): string[] {
  return [...read(abs).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
}

/** Resolve a `@/…` or relative specifier to a file on disk, or null. */
function resolveSpec(spec: string, fromFile: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(ROOT, path.dirname(fromFile), spec);
  else return null; // bare package — cannot be our prisma client

  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Does this route file reach the Prisma client directly, or one hop away?
 *
 * One hop is where the real bugs live: `/referrals` imported
 * `@/lib/referral/settings`, which imports `@/lib/prisma`. Nothing in the app
 * imported the client into a route file directly. Returns the path that
 * reaches it, for a readable failure message.
 */
function reachesPrisma(abs: string): string | null {
  const specs = importsOf(abs);
  if (specs.includes(PRISMA)) return "imports @/lib/prisma directly";
  for (const spec of specs) {
    const hop = resolveSpec(spec, path.relative(ROOT, abs));
    if (hop && importsOf(hop).includes(PRISMA)) return `imports ${spec}, which imports @/lib/prisma`;
  }
  return null;
}

/**
 * Tracked files under `app/` whose basename is one of `names`.
 *
 * Deliberately NOT `git ls-files "app/** /layout.tsx"`: git's wildmatch needs at
 * least one directory for `**`, so that pattern silently skips the ROOT layout
 * `app/layout.tsx` — the single most important file this guard covers, and the
 * one #1595 edited. Filtering basenames in JS has no such hole.
 */
function appFilesNamed(...names: string[]): string[] {
  const set = new Set(names);
  return execFileSync("git", ["ls-files", "app"], { cwd: ROOT, encoding: "utf8" })
    .trim()
    .split("\n")
    .filter((rel) => rel && set.has(path.basename(rel)));
}

const isClientComponent = (abs: string) => /^\s*["']use client["']/.test(readFileSync(abs, "utf8"));

describe("no route touches the database at build time", () => {
  it("every server layout/page that reaches Prisma declares a dynamic/revalidate marker", () => {
    const offenders: string[] = [];

    for (const rel of appFilesNamed("layout.tsx", "page.tsx")) {
      const abs = path.join(ROOT, rel);
      // A client component runs in the browser; it cannot execute Prisma, and
      // its module graph is not evaluated during prerender the way a server
      // component's is.
      if (isClientComponent(abs)) continue;

      const why = reachesPrisma(abs);
      if (!why) continue;

      // `export const revalidate = …` is accepted here (and only here): a route
      // segment with a marker has made a deliberate caching decision. Note it is
      // NOT accepted for route handlers — see the second test.
      if (/export\s+const\s+(dynamic|revalidate)\s*=/.test(read(abs))) continue;

      offenders.push(`${rel} — ${why}`);
    }

    expect(
      offenders,
      `These App Router files reach Postgres but let Next prerender them, so the query runs during \`next build\`.\n` +
        `Add \`export const dynamic = "force-dynamic"\` to each:\n  ${offenders.join("\n  ")}\n`,
    ).toEqual([]);
  });

  it("no Prisma-backed route handler is frozen into the build by a non-zero revalidate", () => {
    // This is the OTHER half of the same outage, and the half that stayed
    // invisible. `app/api/portfolio/brands/route.ts` carried
    // `export const revalidate = 300`, which makes Next prerender the handler at
    // build time. Its `catch` turned the missing-DATABASE_URL crash into a
    // 500-with-`{brands: []}` — and ISR then froze THAT into the build output,
    // so every caller got an empty brand library for the first 5 minutes of the
    // deployment. A CDN `Cache-Control` header gives the identical cache
    // without ever reading the database from a build box.
    const offenders: string[] = [];

    for (const rel of appFilesNamed("route.ts")) {
      const abs = path.join(ROOT, rel);
      if (!reachesPrisma(abs)) continue;

      const match = read(abs).match(/export\s+const\s+revalidate\s*=\s*([^;\n]+)/);
      if (!match) continue;
      if (match[1].trim() === "0") continue; // `revalidate = 0` means dynamic

      offenders.push(`${rel} — export const revalidate = ${match[1].trim()}`);
    }

    expect(
      offenders,
      `A non-zero \`revalidate\` on a Prisma-backed route handler makes Next run the query during \`next build\`.\n` +
        `Use \`export const dynamic = "force-dynamic"\` plus a \`Cache-Control\` header instead:\n  ${offenders.join("\n  ")}\n`,
    ).toEqual([]);
  });

  it("the two routes this guard was written for stay marked", () => {
    // Regression pins: these are the exact files whose build-time queries broke
    // every Vercel Preview build. A future edit that drops the marker must fail
    // loudly here, not three weeks later in a red preview.
    expect(read(path.join(ROOT, "app/(dashboard)/referrals/layout.tsx"))).toMatch(
      /export const dynamic = "force-dynamic"/,
    );
    const brands = read(path.join(ROOT, "app/api/portfolio/brands/route.ts"));
    expect(brands).toMatch(/export const dynamic = "force-dynamic"/);
    expect(brands).not.toMatch(/export\s+const\s+revalidate/);
  });
});
