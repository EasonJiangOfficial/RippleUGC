import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";

/**
 * Edge-compatible rate limiter for the NextAuth credentials login endpoint.
 * Limits to 10 attempts per IP per 15-minute window.
 *
 * Note: In-memory — same limitation as lib/rate-limit.ts.
 * Replace with @upstash/ratelimit for production at scale.
 */
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

const isDev = process.env.NODE_ENV !== "production";
const MAX_LOGIN_ATTEMPTS = isDev ? 500 : 10;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function getIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // ── Login rate limiting ────────────────────────────────────────────────────
  if (
    pathname === "/api/auth/callback/credentials" &&
    req.method === "POST"
  ) {
    const ip = getIp(req);
    const key = `login:${ip}`;
    const now = Date.now();
    const entry = loginAttempts.get(key);

    if (!entry || entry.resetAt < now) {
      loginAttempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
    } else if (entry.count >= MAX_LOGIN_ATTEMPTS) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      return NextResponse.json(
        { error: `Too many login attempts. Try again in ${retryAfter} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    } else {
      entry.count += 1;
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
  ],
};
