import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

/**
 * Redis-backed rate limiter for the login endpoint.
 * Edge-compatible via @upstash/ratelimit.
 */
const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.UPSTASH_REDIS_REST_TOKEN!,
});

const isDev = process.env.NODE_ENV !== "production";
const loginLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(isDev ? 500 : 10, "15 m"),
  analytics: false,
  prefix: "rl:login",
});

function getIp(req: NextRequest): string {
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "unknown";
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // ── Login rate limiting ────────────────────────────────────────────────────
  if (
    pathname === "/api/auth/callback/credentials" &&
    req.method === "POST"
  ) {
    try {
      const ip = getIp(req);
      const result = await loginLimiter.limit(`login:${ip}`);
      if (!result.success) {
        const retryAfter = Math.ceil((result.reset - Date.now()) / 1000);
        return NextResponse.json(
          { error: `Too many login attempts. Try again in ${retryAfter} seconds.` },
          { status: 429, headers: { "Retry-After": String(retryAfter) } },
        );
      }
    } catch {
      // Redis down — fail open, allow the request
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
