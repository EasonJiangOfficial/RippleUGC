/**
 * GET /api/proxy/thumbnail?url=<encoded> — Forward an image from an allowlisted
 * CDN (Instagram, TikTok, etc.) so the client never depends on a short-lived
 * signed URL that may have already expired by the time the browser asks for
 * it. The proxy itself does NOT re-sign — if upstream returns 4xx we surface
 * 410 (Gone) and the UI swaps to a placeholder.
 *
 * Hard guarantees:
 *  - Host MUST match `isAllowlistedThumbnailHost` (else 400).
 *  - Redirects are NOT followed automatically (`redirect: "manual"`). If
 *    upstream returns a 3xx, we re-check the `Location` against the allowlist
 *    and follow up to MAX_REDIRECTS — anything else becomes a 410.
 *  - 4xx upstream → 410 (so the client can swap to a placeholder cheaply).
 *  - 5xx / network → 502 (transient — client may retry).
 *  - Cache-Control: `public, max-age=3600, stale-while-revalidate=86400`.
 */
import { NextRequest, NextResponse } from "next/server";
import { isAllowlistedThumbnailHost } from "@/lib/inspiration/thumbnail-proxy";

// Defensive cap — IG occasionally 302s to a fresh CDN edge.
const MAX_REDIRECTS = 2;
// Upstream timeout. CDNs serve in <500ms; anything over 5s is broken.
const UPSTREAM_TIMEOUT_MS = 5000;
// Max thumbnail size we'll forward. Thumbnails from IG/TikTok/YouTube are
// almost always under 500KB; 5MB leaves headroom for a poorly compressed
// outlier without letting a compromised or malicious CDN exhaust worker
// memory. Both checked pre-fetch (via Content-Length) and post-fetch
// (defence-in-depth, since Content-Length can be missing or lie).
const MAX_BYTES = 5 * 1024 * 1024;

function badRequest(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 400 });
}

function gone(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 410 });
}

function parseAllowlistedUrl(raw: string | null): URL | { error: NextResponse } {
  if (!raw) return { error: badRequest("Missing url parameter") };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { error: badRequest("Invalid url parameter") };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { error: badRequest("Only http(s) URLs are supported") };
  }
  if (!isAllowlistedThumbnailHost(parsed.hostname)) {
    return { error: badRequest("Host is not on the thumbnail allowlist") };
  }
  return parsed;
}

/**
 * Follow up to `MAX_REDIRECTS` redirects manually, re-checking the host of
 * each `Location` against the allowlist. Returns the final fetched Response,
 * or null if the chain led off-allowlist / exceeded the cap.
 */
async function fetchAllowlistedChain(
  url: URL,
  signal: AbortSignal,
): Promise<Response | null> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(current.toString(), {
      redirect: "manual",
      signal,
      headers: {
        // Some IG/FB edges 403 when no UA is sent.
        "User-Agent": "RippleUGC-Thumbnail-Proxy/1.0",
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) return res; // 3xx with no Location — caller treats as 410.
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return null;
      }
      if (!isAllowlistedThumbnailHost(next.hostname)) return null;
      current = next;
      continue;
    }
    return res;
  }
  return null; // exceeded MAX_REDIRECTS
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const raw = req.nextUrl.searchParams.get("url");
  const result = parseAllowlistedUrl(raw);
  if (!(result instanceof URL)) {
    return result.error;
  }
  const upstream = result;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const res = await fetchAllowlistedChain(upstream, controller.signal);
    if (!res) {
      return gone("Upstream redirect chain rejected");
    }

    if (res.status >= 400 && res.status < 500) {
      // Signed URL likely expired — tell the client to swap to a placeholder.
      return gone("Upstream returned a client error");
    }

    if (!res.ok) {
      return NextResponse.json(
        { error: "Upstream error" },
        { status: 502 },
      );
    }

    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    // Defence-in-depth: refuse to forward anything that isn't an image.
    if (!contentType.toLowerCase().startsWith("image/")) {
      return badRequest("Upstream returned a non-image content-type");
    }

    // Pre-fetch size cap: if upstream advertised a content-length, refuse
    // before reading the body so a malicious or compromised CDN can't
    // exhaust worker memory by streaming a giant payload.
    const contentLength = res.headers.get("content-length");
    if (contentLength && Number(contentLength) > MAX_BYTES) {
      return badRequest("Upstream image exceeds maximum allowed size");
    }

    const body = await res.arrayBuffer();
    // Post-fetch cap: Content-Length can be missing or lie. Bytes are already
    // in memory, but rejecting here still prevents us from caching / re-serving
    // an over-sized payload further down the response pipeline.
    if (body.byteLength > MAX_BYTES) {
      return badRequest("Upstream image exceeds maximum allowed size");
    }
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
        // Defence-in-depth: refuse content-type sniffing.
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    return NextResponse.json(
      { error: isAbort ? "Upstream timeout" : "Upstream fetch failed" },
      { status: 502 },
    );
  } finally {
    clearTimeout(timeout);
  }
}
