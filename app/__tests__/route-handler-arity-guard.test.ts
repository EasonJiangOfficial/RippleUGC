/**
 * No `route.ts`/`route.tsx` module may export `withJsonErrorBoundary(...)`
 * directly on an HTTP-verb export.
 *
 * ═══ THE BUG ═══════════════════════════════════════════════════════════════
 * `withJsonErrorBoundary` returns `(req?: Request, ctx?: Ctx) => Promise<
 * NextResponse>` — BOTH params optional, on purpose (lib/api/json-boundary.ts
 * explains why: ~176 route modules' test files call the exported handler
 * with fewer arguments than a real Next invocation ever would). Next's App
 * Router requires a route export whose first param is `Request | NextRequest`
 * (never optional) and, on a route with a dynamic segment, a required second
 * `ctx` param too. `export const POST = withJsonErrorBoundary(...)` fails
 * that check with TS2344 — but ONLY inside the generated
 * `.next/dev/types/**` / `.next/types/**` files a `next dev` or `next build`
 * run produces, which `tsconfig.json` deliberately includes. All 176 routes
 * shared this defect; only the ones a dev/build run had actually compiled
 * would show it, which is exactly why it looked intermittent.
 *
 * `routeHandler` (same file) is the fix: identical runtime behavior, but its
 * returned type has the REQUIRED arity Next demands — first param always
 * required, second param required too when the route's handler declares a
 * concrete (non-`unknown`) context type. Every route module must go through
 * `routeHandler`, not `withJsonErrorBoundary`, for its verb exports.
 *
 * ═══ WHY THIS IS A SOURCE-LEVEL GUARD, NOT A GENERATED-TYPES CHECK ═════════
 * A guard that asserts against `.next/dev/types`/`.next/types` inherits the
 * exact nondeterminism this bug is named for: those directories are
 * regenerated per `next dev`/`next build` invocation, and — measured while
 * fixing this bug — a given Next.js dev server run is not even guaranteed to
 * emit the same generated-type SHAPE from one run to the next (a fully
 * consolidated `validator.ts` some runs; incremental per-route `ParamCheck`
 * files added alongside it on others), let alone cover every route. A guard
 * that reads SOURCE has no such dependency: it fails identically on every
 * machine, cold or warm, `next dev` running or not.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import { NextResponse, type NextRequest } from "next/server";
import { routeHandler } from "@/lib/api/json-boundary";

const ROOT = process.cwd();
const HTTP_VERBS = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "DELETE", "PATCH"];

/** Same fs-walk idiom as app/__tests__/page-module-export-surface.test.ts. */
function collectRouteModules(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRouteModules(full));
    } else if (entry.name === "route.ts" || entry.name === "route.tsx") {
      out.push(relative(ROOT, full));
    }
  }
  return out;
}

const ROUTE_MODULES = collectRouteModules(join(ROOT, "app"));

/**
 * True if `withJsonErrorBoundary(` (or `<Ctx>(` generic form) is assigned
 * DIRECTLY to an exported HTTP-verb const — the exact shape that fails
 * Next's route-export type check. A route is still allowed to import
 * `withJsonErrorBoundary` for some OTHER reason (none currently do) as long
 * as no verb export binds to it directly.
 */
function directlyExportsTolerantBoundary(src: string): string[] {
  const violations: string[] = [];
  for (const verb of HTTP_VERBS) {
    const re = new RegExp(
      `^\\s*export\\s+const\\s+${verb}\\s*=\\s*withJsonErrorBoundary\\s*[<(]`,
      "m",
    );
    if (re.test(src)) violations.push(verb);
  }
  return violations;
}

describe("route.ts modules never export withJsonErrorBoundary's tolerant form directly", () => {
  it("found route modules to check (guards the glob)", () => {
    expect(ROUTE_MODULES.length).toBeGreaterThan(20);
  });

  it("every withJsonErrorBoundary-wrapped route module uses it through routeHandler, never directly", () => {
    const violations: string[] = [];

    for (const rel of ROUTE_MODULES) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      if (!src.includes("withJsonErrorBoundary")) continue;
      const verbs = directlyExportsTolerantBoundary(src);
      for (const verb of verbs) {
        violations.push(`${rel.split(sep).join("/")}:${verb}`);
      }
    }

    expect(
      violations,
      `These route modules export withJsonErrorBoundary's optional-first-param ` +
        `return type directly on an HTTP-verb export, which fails Next's route ` +
        `type check the moment a dev/build run compiles that route (TS2344, ` +
        `\`ParamCheck<Request | NextRequest>\`). Use \`routeHandler\` from ` +
        `@/lib/api/json-boundary instead — same behavior, correct arity — or, ` +
        `for the rare route with its own wrapping need, mirror the pattern in ` +
        `app/api/campaigns/route.ts (a private const holding the tolerant ` +
        `wrapper, re-exported through a required-param arrow).\n  ${violations.join("\n  ")}`,
    ).toEqual([]);
  });

  it("the parser actually sees a direct tolerant export (guards the guard)", () => {
    expect(
      directlyExportsTolerantBoundary(
        `export const POST = withJsonErrorBoundary("x", postHandler);`,
      ),
    ).toEqual(["POST"]);
    expect(
      directlyExportsTolerantBoundary(
        `export const POST = withJsonErrorBoundary<Ctx>(\n  "x",\n  postHandler,\n);`,
      ),
    ).toEqual(["POST"]);
    // routeHandler is fine — not a violation.
    expect(
      directlyExportsTolerantBoundary(
        `export const POST = routeHandler("x", postHandler);`,
      ),
    ).toEqual([]);
    // The campaigns precedent — a private const, re-exported via an arrow —
    // is fine: the tolerant form is never bound to the EXPORTED name.
    expect(
      directlyExportsTolerantBoundary(
        `const campaignsPost = withJsonErrorBoundary("x", postHandler);\nexport const POST = (req: NextRequest) => campaignsPost(req);`,
      ),
    ).toEqual([]);
  });
});

describe("routeHandler's return type has the arity Next's route-export check demands", () => {
  // These call the REAL routeHandler with REAL handler shapes — this file
  // failing to typecheck (a live `tsc` run, not a mock) IS the assertion.
  // Verified against the actual mechanism Next generates: see the
  // route-handler-arity unit's proof, a hand-built ParamCheck/FirstArg/
  // SecondArg validator copied verbatim from a real `next dev`-generated
  // file, run against routeHandler-wrapped exports both with and without a
  // dynamic segment (both passed; a deliberately-broken negative control
  // using the pre-fix tolerant shape correctly failed the same check).

  async function noCtxHandler(_req: NextRequest) {
    return NextResponse.json({});
  }

  async function withCtxHandler(
    _req: NextRequest,
    _ctx: { params: Promise<{ id: string }> },
  ) {
    return NextResponse.json({});
  }

  it("a route with no dynamic segment can be called with just `req`", () => {
    const exported = routeHandler("guard-test", noCtxHandler);
    // Compiles with ONE argument — Ctx defaulted to `unknown`, so ctx isn't
    // required (this is what keeps zero/one-arg test calls elsewhere working).
    void exported(new Request("http://localhost"));
    expect(true).toBe(true);
  });

  it("a route WITH a dynamic segment requires a real ctx second argument", () => {
    const exported = routeHandler("guard-test", withCtxHandler);
    void exported(new Request("http://localhost"), {
      params: Promise.resolve({ id: "x" }),
    });
    // @ts-expect-error — ctx is required once the handler declares a concrete
    // context type; if this stops erroring, routeHandler silently regressed
    // to the exact optional-ctx shape Next's dynamic-route check rejects.
    exported(new Request("http://localhost"));
    expect(true).toBe(true);
  });
});
