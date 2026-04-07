/**
 * GET /api/videos/serve?path=xxx
 *
 * Proxies a video from S3 so the frontend can stream it
 * without exposing direct S3 URLs to the client.
 *
 * Uses Edge runtime for streaming support (no 4.5MB body limit).
 */
import { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";

export const runtime = "edge";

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

  const bucket = process.env.S3_BUCKET_NAME;
  const region = process.env.AWS_REGION ?? "us-east-1";
  if (!bucket) {
    return new Response("Storage not configured", { status: 500 });
  }

  const s3Url = `https://${bucket}.s3.${region}.amazonaws.com/${path}`;
  const response = await fetch(s3Url);

  if (!response.ok) {
    return new Response("Not found", { status: 404 });
  }

  const arrayBuffer = await response.arrayBuffer();

  return new Response(arrayBuffer, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(arrayBuffer.byteLength),
      "Cache-Control": "public, max-age=3600",
      "Accept-Ranges": "bytes",
    },
  });
}
