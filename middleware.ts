import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";

/**
 * In-memory sliding window rate limiter for Edge runtime.
 * Works without external Redis — suitable for single-instance deployments.
 */
const isDev = process.env.NODE_ENV !== "production";
const LOGIN_MAX = isDev ? 500 : 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

const loginAttempts = new Map<string, number[]>();

function checkLoginRate(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowStart = now - LOGIN_WINDOW_MS;
  const attempts = (loginAttempts.get(ip) ?? []).filter((t) => t > windowStart);
  if (attempts.length >= LOGIN_MAX) {
    const oldestInWindow = attempts[0];
    const retryAfterSec = Math.ceil((oldestInWindow + LOGIN_WINDOW_MS - now) / 1000);
    return { allowed: false, retryAfterSec };
  }
  attempts.push(now);
  loginAttempts.set(ip, attempts);
  // Cleanup old entries periodically
  if (loginAttempts.size > 10000) {
    for (const [key, times] of loginAttempts) {
      const filtered = times.filter((t) => t > windowStart);
      if (filtered.length === 0) loginAttempts.delete(key);
      else loginAttempts.set(key, filtered);
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

function getIp(req: NextRequest): string {
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "unknown";
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // ── CORS for extension API routes ─────────────────────────────────────────
  if (pathname.startsWith("/api/engagement")) {
    if (req.method === "OPTIONS") {
      return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
    }
    const response = NextResponse.next();
    for (const [key, value] of Object.entries(CORS_HEADERS)) {
      response.headers.set(key, value);
    }
    return response;
  }

  // ── Login rate limiting ────────────────────────────────────────────────────
  if (
    pathname === "/api/auth/callback/credentials" &&
    req.method === "POST"
  ) {
    const ip = getIp(req);
    const { allowed, retryAfterSec } = checkLoginRate(ip);
    if (!allowed) {
      return NextResponse.json(
        { error: `Too many login attempts. Try again in ${retryAfterSec} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfterSec) } },
      );
    }
  }

  // ── Admin route protection ─────────────────────────────────────────────────
  const isAdminPage = pathname === "/admin" || pathname.startsWith("/admin/");
  const isAdminApi = pathname.startsWith("/api/admin");

  if (isAdminPage || isAdminApi) {
    const token = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
    });

    // Not logged in at all — redirect page requests to login, 401 for API
    if (!token) {
      if (isAdminPage) {
        const loginUrl = new URL("/login", req.url);
        loginUrl.searchParams.set("callbackUrl", req.url);
        return NextResponse.redirect(loginUrl);
      }
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Logged in but not an admin — redirect to dashboard (page) or 403 (API)
    if ((token.adminRole as string | undefined) !== "ADMIN") {
      if (isAdminPage) {
        return NextResponse.redirect(new URL("/dashboard", req.url));
      }
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/auth/callback/credentials",
    "/admin",
    "/admin/:path*",
    "/api/admin/:path*",
    "/api/engagement/:path*",
  ],
};
