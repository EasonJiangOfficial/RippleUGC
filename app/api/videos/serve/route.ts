/**
 * GET /api/videos/serve?path=xxx
 *
 * Proxies a video from Supabase Storage so that external services
 * (Instagram, TikTok) can download it without being blocked by
 * Supabase's Cloudflare Bot Management.
 *
 * Uses Edge runtime for streaming support (no 4.5MB body limit).
 */
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getToken } from "next-auth/jwt";

export const runtime = "edge";

const BUCKET = "videos";

export async function GET(req: NextRequest) {
  // Authenticate: verify JWT token (Edge-compatible)
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (!token?.sub) {
    return new Response("Unauthorized", { status: 401 });
  }
  const userId = token.sub;

  const path = req.nextUrl.searchParams.get("path");
  if (!path) {
    return new Response("Missing path parameter", { status: 400 });
  }

  // Enforce ownership: path must start with the authenticated user's ID
  if (!path.startsWith(`${userId}/`)) {
    return new Response("Forbidden", { status: 403 });
  }

  const supabase = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const { data, error } = await supabase.storage.from(BUCKET).download(path);

  if (error || !data) {
    return new Response(error?.message ?? "Not found", { status: 404 });
  }

  const arrayBuffer = await data.arrayBuffer();

  return new Response(arrayBuffer, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(arrayBuffer.byteLength),
      "Cache-Control": "public, max-age=3600",
      "Accept-Ranges": "bytes",
    },
  });
}
