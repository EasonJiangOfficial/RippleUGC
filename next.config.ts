import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Point the BUILD's type-check at a tsconfig that excludes tests — see
  // tsconfig.build.json for why (Vercel OOM-killed the build worker while
  // checking 2,117 test files that are not in the bundle). CI and the
  // pre-merge gate still type-check EVERYTHING via tsconfig.json.
  typescript: { tsconfigPath: "tsconfig.build.json" },

  allowedDevOrigins: ["*.ngrok-free.dev"],
  serverExternalPackages: ["sharp", "@resvg/resvg-js"],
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
