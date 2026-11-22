/**
 * GET /api/videos/serve?path=xxx
 *
 * Proxies a video from storage so the frontend can stream it
 * without exposing direct S3 URLs to the client.
 *
 * Uses Edge runtime for streaming support (no 4.5MB body limit).
 *
 * ── WHY THE URL COMES FROM `getPublicUrl` AND NOT A HAND-BUILT S3 HOST ────
 * This route used to build `https://<bucket>.s3.<region>.amazonaws.com/<path>`
 * itself and fetch it UNSIGNED, which only worked because the bucket carried an
 * unconditional `Allow s3:GetObject` to `Principal: "*"`. The moment that
 * statement is removed every request here 403s — and, worse, the old code
 * mapped ANY non-ok response to a 404, so the failure would have been silent.
 *
 * `getPublicUrl` prefers `MEDIA_CDN_URL` (CloudFront), which reaches the bucket
 * through an Origin Access Control grant and therefore keeps serving after the
 * bucket blocks public access. It is imported from `@/lib/storage-url`, NOT
 * `@/lib/storage`: the latter imports `@aws-sdk/client-s3`, whose transitive
 * deps require `node:fs` / `node:http2` / `node:https` / `crypto` and cannot be
 * bundled for the Edge runtime at all.
 *
 * Signing the request server-side instead (presigned GET) was considered and
 * rejected: the AWS SDK cannot run here for the reason above, hand-rolling
 * SigV4 over Web Crypto would require shipping `AWS_SECRET_ACCESS_KEY` into the
 * Edge runtime, and moving this route to the Node runtime would reimpose the
 * 4.5 MB response-body cap that the Edge runtime exists here to avoid.
 */
import { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { getPublicUrl } from "@/lib/storage-url";
import { storageKeyIsOwnedBy } from "@/lib/storage-object-key";

export const runtime = "edge";

export async function GET(req: NextRequest) {
  // Authenticate: verify JWT token (Edge-compatible)
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  // `shutDown` is stamped by the jwt callback (lib/auth.ts) on a non-admin
  // cookie while Ripple is shut down; getToken alone skips that callback.
  if (!token?.sub || token.shutDown) {
    return new Response("Unauthorized", { status: 401 });
  }
  const userId = token.sub;

  const path = req.nextUrl.searchParams.get("path");
  if (!path) {
    return new Response("Missing path parameter", { status: 400 });
  }

  // Enforce ownership: the key's FIRST SEGMENT must be the authenticated
  // user's id. NORMALISE, THEN COMPARE — `path.startsWith(`${userId}/`)` on the
  // raw string was not an ownership proof: `encodeObjectPath` leaves `..`
  // untouched (dots are unreserved) and `fetch`'s WHATWG URL parser then
  // collapses it, so `<myId>/../<victimId>/clip.mp4` passed the prefix test and
  // fetched somebody else's object. See lib/storage-object-key.ts.
  if (!storageKeyIsOwnedBy(path, userId)) {
    return new Response("Forbidden", { status: 403 });
  }

  // Throws when neither MEDIA_CDN_URL nor S3_BUCKET_NAME is configured.
  let mediaUrl: string;
  try {
    mediaUrl = getPublicUrl(path);
  } catch {
    return new Response("Storage not configured", { status: 500 });
  }

  const response = await fetch(mediaUrl);

  if (!response.ok) {
    // A genuinely absent object is a 404. Anything else — 403 (the bucket or
    // the CDN refusing us), 5xx, a CloudFront error page — is an UPSTREAM
    // failure and must not be laundered into "not found": that is precisely
    // how a bucket-policy change would have taken video playback down without
    // producing a single error signal.
    if (response.status === 404) {
      return new Response("Not found", { status: 404 });
    }
    console.error(
      `[videos/serve] upstream fetch failed: status=${response.status} host=${new URL(mediaUrl).host}`,
    );
    return new Response("Upstream media fetch failed", { status: 502 });
  }

  const arrayBuffer = await response.arrayBuffer();

  return new Response(arrayBuffer, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(arrayBuffer.byteLength),
      // `private`, NOT `public`: this response is gated by the JWT above and by
      // `storageKeyIsOwnedBy`, so a SHARED cache (a CDN, a corporate proxy) that
      // stored it would go on serving one user's video to unauthenticated
      // requests for the same `?path=` — the origin's 401 never runs again.
      // Browser caching is deliberately KEPT: the URL embeds the owner's id as
      // the key's first segment, so one viewer's cache entry can only ever be
      // their own object, and dropping it would re-download whole videos on
      // every replay.
      "Cache-Control": "private, max-age=3600",
      "Accept-Ranges": "bytes",
    },
  });
}
