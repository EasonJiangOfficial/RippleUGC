/**
 * The middleware (edge) half of shutdown mode. See lib/shutdown.ts.
 *
 * The edge cannot reach Prisma, so it asks the app once per isolate per 30 s
 * (GET /api/public/shutdown). This layer is UX and belt-and-braces: the
 * authority is server-side (the NextAuth jwt/session callbacks drop a non-admin
 * session, and every non-session credential checks on its own). What only this
 * layer can do is stop the redirect loop a stale cookie would cause
 * (/login → "already signed in" → page sees no session → /login …): it clears
 * that cookie and sends the visitor to /shutdown.
 *
 * Edge-safe: imports only next/server and next-auth/jwt.
 */
import { NextResponse, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";

export const SHUTDOWN_MESSAGE = "Ripple has shut down.";
export const SHUTDOWN_PAGE_PATH = "/shutdown";
export const SHUTDOWN_STATUS_PATH = "/api/public/shutdown";

const EDGE_CACHE_MS = 30_000;
const EDGE_ERROR_RETRY_MS = 5_000;
const STATUS_TIMEOUT_MS = 2_500;

/** NextAuth session cookies, chunked or not, secure-prefixed or not. */
const SESSION_COOKIE = /^(?:__Secure-)?next-auth\.session-token(?:\.\d+)?$/;

/**
 * Open to everyone while shut down. NextAuth's own routes and the 2FA steps
 * must stay reachable or an admin cannot sign in (the sign-in callbacks refuse
 * everyone else). Webhooks, crons and internal service calls are not logins.
 * /api/mcp checks its own bearer token against the admin bar (lib/mcp/auth.ts).
 */
function isExempt(pathname: string): boolean {
  if (pathname === SHUTDOWN_PAGE_PATH || pathname === SHUTDOWN_STATUS_PATH) return true;
  if (pathname.startsWith("/api/auth/")) {
    // Signup is refused, not exempt.
    return pathname !== "/api/auth/register" && pathname !== "/api/auth/resend-verification";
  }
  return (
    pathname.startsWith("/api/webhooks/") ||
    pathname.startsWith("/api/stripe/webhook") ||
    pathname.startsWith("/api/resend/webhook") ||
    pathname.startsWith("/api/cron/") ||
    pathname.startsWith("/api/internal/") ||
    pathname === "/api/mcp" ||
    pathname.startsWith("/api/mcp-oauth/") ||
    pathname.startsWith("/.well-known/")
  );
}

/**
 * Reads that still grant something without a session: signup, invite and
 * review links, OAuth connect, Discord account linking. Blocked for a visitor
 * with no cookie too. Everything else a cookie-less visitor GETs (landing,
 * legal, public portfolios) stays up.
 */
const ANONYMOUS_BLOCKED: readonly RegExp[] = [
  /^\/register(?:\/|$)/,
  /^\/invites?(?:\/|$)/,
  /^\/team-invite(?:\/|$)/,
  /^\/review\/(?!harness(?:\/|$)|hall-proof(?:\/|$))[^/]+/,
  /^\/api\/oauth\//,
  /^\/api\/public\/review\//,
  /^\/api\/team-invite\//,
  /^\/api\/invites?\//,
  /^\/api\/discord\//,
];

export type ShutdownStatusFetcher = (req: NextRequest) => Promise<boolean>;

const fetchShutdownStatus: ShutdownStatusFetcher = async (req) => {
  // Never reach a real deployment from a unit test (middleware suites build
  // requests for the production origin).
  if (process.env.NODE_ENV === "test") return false;
  const res = await fetch(new URL(SHUTDOWN_STATUS_PATH, req.nextUrl.origin), {
    cache: "no-store",
    signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`shutdown status ${res.status}`);
  const body = (await res.json()) as { shutDown?: unknown };
  return body.shutDown === true;
};

/** `null` = never read successfully in this isolate (cold start + failed read). */
let cached: { value: boolean | null; expiresAt: number } | null = null;

async function edgeIsShutDown(
  req: NextRequest,
  fetcher: ShutdownStatusFetcher,
  now: number,
): Promise<boolean | null> {
  if (cached && now < cached.expiresAt) return cached.value;
  try {
    cached = { value: await fetcher(req), expiresAt: now + EDGE_CACHE_MS };
  } catch {
    cached = { value: cached?.value ?? null, expiresAt: now + EDGE_ERROR_RETRY_MS };
  }
  return cached.value;
}

/** Test seam. */
export function __resetShutdownEdgeCache(): void {
  cached = null;
}

/**
 * Returns the response for a shut-out request, or null to let the request
 * continue through the rest of middleware.
 */
export async function shutdownGate(
  req: NextRequest,
  fetcher: ShutdownStatusFetcher = fetchShutdownStatus,
  now: number = Date.now(),
): Promise<NextResponse | null> {
  const { pathname } = req.nextUrl;
  if (isExempt(pathname)) return null;
  // The flag first: while Ripple runs normally this costs no JWT decrypt.
  const state = await edgeIsShutDown(req, fetcher, now);
  if (state === false) return null;
  // state === null: a cold isolate whose status read failed. Fail CLOSED for
  // the requests this layer alone guards (non-admin cookies, mutations,
  // ANONYMOUS_BLOCKED); anonymous public reads and admins still pass.
  // ponytail: while Ripple runs, a failed cold read refuses non-admins for up
  // to EDGE_ERROR_RETRY_MS; move the flag to Edge Config if that ever bites.
  const known = state === true;

  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  // A hint, refreshed from the row every ~5 min (lib/auth.ts). The server-side
  // check reads the row itself.
  if (token?.adminRole === "ADMIN") return null;

  const mutating = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
  const relevant = !!token || mutating || ANONYMOUS_BLOCKED.some((re) => re.test(pathname));
  if (!relevant) return null;

  const res =
    pathname.startsWith("/api/") || mutating
      ? NextResponse.json({ error: SHUTDOWN_MESSAGE }, { status: 503 })
      : NextResponse.redirect(new URL(SHUTDOWN_PAGE_PATH, req.url), 302);
  // Only clear the cookie on a confirmed shutdown: an unknown state must never
  // sign a user out of a running Ripple.
  if (token && known) {
    for (const { name } of req.cookies.getAll()) {
      if (!SESSION_COOKIE.test(name)) continue;
      res.cookies.set(name, "", {
        path: "/",
        maxAge: 0,
        httpOnly: true,
        sameSite: "lax",
        secure: name.startsWith("__Secure-"),
      });
    }
  }
  return res;
}
