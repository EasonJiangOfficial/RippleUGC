/**
 * Shared JSON error boundary for App Router route handlers.
 *
 * Extracted from the fix in app/api/posts/[id]/route.ts (PR #800): a user hit
 * "Failed to execute 'json' on 'Response': Unexpected end of JSON input"
 * scheduling a post because an uncaught throw mid-handler (a Prisma call, a
 * CAS callback rethrow, `req.json()` on a malformed body, ...) produced a
 * response with NO body. The client's blind `res.json()` call then exploded
 * with a raw parser SyntaxError instead of surfacing a real error message.
 *
 * `withJsonErrorBoundary` guarantees every response out of a wrapped handler
 * has a JSON body: existing explicit `return`s (401/403/404/409/422/...) are
 * completely untouched — this only intercepts what would otherwise escape
 * uncaught. `parseJsonBody` is the matching helper for reading the request
 * body: it throws `InvalidJsonBodyError` on a malformed or empty body, which
 * the boundary recognizes and maps to 400 instead of falling through to the
 * generic 500.
 */
import { NextRequest, NextResponse } from "next/server";
// ⚠️ FROM THE LEAF, NOT FROM `@/lib/storage`. ~130 test files mock that barrel
// with a partial factory; importing from it here would resolve to `undefined`
// inside every one of them and make this boundary throw while handling a throw.
// See lib/storage-errors.ts.
import {
  isStorageNotConfiguredError,
  STORAGE_NOT_CONFIGURED_MESSAGE,
} from "@/lib/storage-errors";

/**
 * Thrown by parseJsonBody when the request body is missing, empty, or not
 * valid JSON. withJsonErrorBoundary special-cases this type and returns a
 * 400 with a generic client-facing message; every other thrown error maps
 * to a 500.
 */
export class InvalidJsonBodyError extends Error {
  constructor(cause?: unknown) {
    super("Invalid JSON body");
    this.name = "InvalidJsonBodyError";
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * Parse a request body as JSON, throwing InvalidJsonBodyError instead of
 * letting `req.json()`'s SyntaxError (or the empty-body case) escape
 * uncaught. Callers should not wrap this in their own try/catch — let
 * withJsonErrorBoundary handle the 400 response.
 *
 * Typed on the base `Request` (not `NextRequest`) since only `.json()` is
 * used — this keeps it callable from the handful of routes whose handler
 * still declares the plain web-standard `Request` type.
 */
export async function parseJsonBody<T = unknown>(req: Request): Promise<T> {
  let raw: string;
  try {
    raw = await req.text();
  } catch (err) {
    throw new InvalidJsonBodyError(err);
  }

  // ═══ AN EMPTY BODY ON A DELETE IS NOT AN ERROR — editing-assignment-01 ═══
  //
  // `fetch(url, { method: "DELETE" })` sends no body, which is the ordinary way
  // to write a delete and is what BOTH withdraw call sites send
  // (components/posts/use-awaiting-editor.ts,
  // components/posts/PostEditRequestSection.tsx). `req.json()` throws on that,
  // `routeHandler` turned it into 400 {"error":"Invalid JSON body"}, and the
  // creator could not withdraw an edit request from EITHER UI: the card
  // swallowed the error and re-read, the post panel toasted the raw string, and
  // the 4 credits stayed spent until the 24h claim-timeout sweep. The route's
  // own docblock had promised the opposite in as many words — "An absent or
  // unparseable body is treated as 'no reason given', never as an error".
  //
  // ⚠️ SCOPED TO DELETE, AND ONLY DELETE. On a POST or a PATCH an empty body is
  // very often a real client bug, and the 400 is the right answer; widening
  // this would silently turn those into whatever the handler's zod schema makes
  // of `undefined`. A DELETE names its target in the URL, so a body is by
  // construction optional there.
  //
  // ⚠️ ONLY the EMPTY case. Malformed JSON on a DELETE still throws — "you sent
  // nothing" and "you sent rubbish" are different mistakes and only the first
  // is legitimate. Handlers already spell the optional read as
  // `schema.safeParse((await parseJsonBody(req)) ?? {})`.
  if (!raw.trim()) {
    if ((req.method ?? "").toUpperCase() === "DELETE") {
      return undefined as T;
    }
    throw new InvalidJsonBodyError();
  }

  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new InvalidJsonBodyError(err);
  }
}

// The handler param type is deliberately NextRequest (not the wider `Request`):
// a handler declaring the wider `Request` type is still assignable here (a
// function that can handle any Request can handle a NextRequest), but the
// reverse isn't true — so NextRequest is the type that accepts handlers
// written either way.
type RouteHandler<Ctx> = (req: NextRequest, ctx: Ctx) => Promise<NextResponse>;

/**
 * Route-param names whose VALUE is a bearer credential rather than a resource
 * id, matched case-insensitively on the exact key.
 *
 * `[token]` is the live one: `/api/public/review/[token]/{approve,deny,feedback}`
 * accepts no session at all — the segment IS the key that approves a post and
 * publishes irreversibly to a real social account. Four other routes
 * (`invites/[token]`, `team-invite/[token]`, `ultra/va-invites/[token]`,
 * `va/calendar/[token]`) use the same segment name for the same reason, and
 * `invite/[code]` is the campaign join code.
 *
 * A leaked capability in a log line is a leaked capability: Vercel runtime logs
 * are retained, shipped to whatever integrations are attached, and pasted into
 * support tickets. Redaction is by KEY and not wholesale, because `[id]` params
 * are what make this label worth logging in the first place.
 */
const SENSITIVE_PARAM_KEYS = new Set([
  "token",
  "code",
  "secret",
  "password",
  "apikey",
  "key",
]);

/**
 * Replace credential-valued params with a fixed marker, preserving every other
 * key verbatim. Redacts on the KEY, never on the value's shape — a heuristic
 * like "looks like 32 hex chars" would fail open the moment the token format
 * changed, and failing open is not an option for a credential.
 */
function redactParams(params: unknown): unknown {
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    return params;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    out[key] = SENSITIVE_PARAM_KEYS.has(key.toLowerCase())
      ? "[redacted]"
      : value;
  }
  return out;
}

/**
 * Best-effort extraction of dynamic route params for server-side error logs.
 * Next 15 App Router handlers receive `{ params: Promise<Record<string,
 * string>> }` as their second argument — if present, await and stringify it
 * so the log line names which resource was being operated on. Never throws;
 * falls back to an empty label.
 *
 * Credential-named params are redacted first — see `SENSITIVE_PARAM_KEYS`. The
 * public review routes each carry a "NEVER LOGS THE TOKEN" docblock, and this
 * boundary was the one place in the request path contradicting it.
 */
async function describeRouteCtx(ctx: unknown): Promise<string> {
  if (
    ctx &&
    typeof ctx === "object" &&
    "params" in ctx &&
    (ctx as { params?: unknown }).params instanceof Promise
  ) {
    try {
      const params = await (ctx as { params: Promise<unknown> }).params;
      return ` (params ${JSON.stringify(redactParams(params))})`;
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * Wrap an App Router route handler so no throw can escape as a bodyless
 * response. `routeLabel` identifies the route in server logs, e.g.
 * `"posts/[id] PATCH"`.
 *
 * The RETURNED function's parameters are deliberately looser than the
 * wrapped handler's own signature:
 *   - `req` is typed as the base `Request` (not `NextRequest`) and is
 *     optional, and `ctx` is optional too. Routes with no dynamic segment
 *     (no `[id]`) often have single-arg or zero-arg handlers (`(req) => ...`
 *     or `() => ...`), and their existing tests call the exported handler as
 *     `POST(req)` or bare `POST()`; a couple of handlers even declare the
 *     plain `Request` type instead of `NextRequest` and their tests
 *     construct a raw `new Request(...)`. Requiring `NextRequest` and both
 *     arguments here would break type-checking on every one of those
 *     already-passing call sites. Next.js always invokes the real route
 *     handler with a real `NextRequest` and both arguments in production, so
 *     this looseness only matters for test ergonomics.
 */
export function withJsonErrorBoundary<Ctx = unknown>(
  routeLabel: string,
  handler: RouteHandler<Ctx>,
): (req?: Request, ctx?: Ctx) => Promise<NextResponse> {
  return async (req?: Request, ctx?: Ctx) => {
    try {
      return await handler(req as NextRequest, ctx as Ctx);
    } catch (err: unknown) {
      if (err instanceof InvalidJsonBodyError) {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      const ctxLabel = await describeRouteCtx(ctx);

      // ── STORAGE MISCONFIGURATION IS NOT A CRASH (owner, 2026-08-08) ─────
      // *"also make sure upload works right now im getting a internal server
      // error"* — it was one, and it was the truthful-but-useless kind. A
      // missing AWS key, an expired credential, a bucket name nobody set: all
      // reached this line and became `{"error":"Internal server error"}` 500.
      // The creator learned nothing, the operator learned nothing, and retrying
      // could never help.
      //
      // 503, not 500, and not 4xx: the request was fine, the SERVER is not
      // ready, and `Retry-After` is absent on purpose because there is no
      // interval at which this fixes itself. The log line NAMES THE SETTING —
      // that is the operator's half — and the body carries no env var, no
      // bucket and no credential, which is the user's half.
      if (isStorageNotConfiguredError(err)) {
        console.error(
          `[${routeLabel}]${ctxLabel} storage misconfigured: ${err.setting} is missing or empty. ` +
            `No S3 operation can succeed until it is set.`,
        );
        return NextResponse.json(
          { error: STORAGE_NOT_CONFIGURED_MESSAGE, reason: "STORAGE_NOT_CONFIGURED" },
          { status: 503 },
        );
      }

      console.error(`[${routeLabel}]${ctxLabel} error:`, err);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
  };
}

/**
 * Route-arity variant of `withJsonErrorBoundary`, for `export const GET/POST/
 * .../route.ts` ONLY. Same behavior, but the RETURNED function's arity is
 * tightened to whatever Next's generated `.next/dev/types` route-export check
 * actually demands:
 *   - the first param is always REQUIRED — `ParamCheck<Request | NextRequest>`
 *     rejects an optional first param (TS2344) on every route, dynamic or not.
 *   - the second param (`ctx`) is REQUIRED only when the route has a dynamic
 *     segment. `ParamCheck<RouteContext>` rejects an OPTIONAL ctx exactly
 *     like it rejects an optional req — `{params:...} | undefined` is not
 *     assignable to `{params:...}` — so a dynamic route (community/creators/
 *     [id] DELETE, etc.) needs ctx required. A route with NO dynamic segment
 *     has `Ctx` default to `unknown`, and Next's own check collapses
 *     `unknown` (with or without `| undefined`) to "any" either way — so for
 *     THOSE routes ctx must NOT be required, because a large chunk of their
 *     existing tests import the exported handler and call it `GET()` /
 *     `POST(req)` with no ctx at all (a real Next invocation always passes
 *     both args in production; this is purely a test-ergonomics distinction
 *     the type checker enforces and production never exercises).
 *
 * `unknown extends Ctx` is the compile-time test for "this route has no
 * dynamic segment" — inference gives `Ctx` a concrete object type from the
 * handler's second parameter when one exists, and falls back to the default
 * `unknown` when the handler only declares `req`. The two return-type
 * branches are exactly the two hand-written shapes already proven correct:
 * `app/api/campaigns/route.ts` (no dynamic segment, single required `req`)
 * and the dynamic-segment routes Next itself demands `(req, ctx)` on.
 *
 * The first param stays typed as the WIDE `Request` (not `NextRequest`) —
 * matching `RouteHandler`'s own param type below — because Next's constraint
 * is `Request | NextRequest` (either satisfies it) and a chunk of existing
 * tests construct a raw `new Request(...)` instead of a `NextRequest`; typing
 * this narrower than `withJsonErrorBoundary` would break every one of them
 * for a distinction only the type checker cares about.
 *
 * `withJsonErrorBoundary` itself stays untouched, optional-params and all:
 * ~176 route modules share this defect, and a chunk of their test files
 * import the exported handler and call it with fewer arguments than a real
 * Next invocation ever would. Tightening the shared wrapper's signature
 * would ripple into every one of those call sites — Next always calls the
 * real route with both arguments in production. This wrapper narrows the
 * arity ONLY on the route-facing export, so route modules typecheck
 * correctly while every existing test keeps calling the handler however it
 * already does.
 */
export function routeHandler<Ctx = unknown>(
  routeLabel: string,
  handler: RouteHandler<Ctx>,
): unknown extends Ctx
  ? (req: Request, ctx?: unknown) => Promise<NextResponse>
  : (req: Request, ctx: Ctx) => Promise<NextResponse> {
  const wrapped = withJsonErrorBoundary(routeLabel, handler);
  // The conditional return type above isn't something the implementation
  // body can satisfy structurally (TS can't narrow a generic conditional
  // from inside its own function) — this cast is the ONE contained place
  // that bridges it, not a per-route-call-site `as`. `wrapped` already
  // tolerates being called with 1 or 2 arguments identically at runtime.
  return ((req: Request, ctx?: Ctx) => wrapped(req, ctx)) as unknown extends Ctx
    ? (req: Request, ctx?: unknown) => Promise<NextResponse>
    : (req: Request, ctx: Ctx) => Promise<NextResponse>;
}
