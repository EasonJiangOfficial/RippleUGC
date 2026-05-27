/**
 * Tests for GET /api/proxy/thumbnail.
 *
 * Covers the contract documented in route.ts:
 *  - 200 for allowlisted hosts
 *  - 400 for missing / invalid / non-allowlisted hosts
 *  - 410 when upstream returns 4xx (e.g. expired Instagram signature)
 *  - Manual redirect handling: allowlisted hop is followed, off-allowlist hop
 *    becomes 410.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/proxy/thumbnail/route";

function makeReq(url: string | null): NextRequest {
  const search = url === null ? "" : `?url=${encodeURIComponent(url)}`;
  return new NextRequest(`http://localhost/api/proxy/thumbnail${search}`);
}

/** Build a minimal mock Response. */
function mockResponse(opts: {
  status: number;
  contentType?: string;
  body?: ArrayBuffer;
  location?: string;
}): Response {
  const headers = new Headers();
  if (opts.contentType) headers.set("content-type", opts.contentType);
  if (opts.location) headers.set("location", opts.location);
  // Cast: Response constructor doesn't accept 3xx without redirect, but a
  // plain object stub is enough for our route which only reads .status,
  // .headers, .ok, .arrayBuffer().
  return {
    status: opts.status,
    ok: opts.status >= 200 && opts.status < 300,
    headers,
    arrayBuffer: async () => opts.body ?? new ArrayBuffer(0),
  } as unknown as Response;
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("GET /api/proxy/thumbnail — input validation", () => {
  it("returns 400 when the url parameter is missing", async () => {
    const res = await GET(makeReq(null));
    expect(res.status).toBe(400);
  });

  it("returns 400 for a malformed url", async () => {
    const res = await GET(makeReq("not a url"));
    expect(res.status).toBe(400);
  });

  it("returns 400 when the host is not on the allowlist", async () => {
    const res = await GET(makeReq("https://evil.com/foo.jpg"));
    expect(res.status).toBe(400);
  });

  it("returns 400 for non-http(s) protocols", async () => {
    const res = await GET(makeReq("file:///etc/passwd"));
    expect(res.status).toBe(400);
  });

  it("rejects clever subdomain spoofing", async () => {
    const res = await GET(
      makeReq("https://fake-cdninstagram.com.attacker.io/x.jpg"),
    );
    expect(res.status).toBe(400);
  });
});

describe("GET /api/proxy/thumbnail — happy paths", () => {
  it("returns 200 with the upstream content-type for an allowlisted host", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockResponse({
        status: 200,
        contentType: "image/jpeg",
        body: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(
      makeReq("https://scontent.cdninstagram.com/v/t51.123/abc.jpg"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toContain("max-age=3600");
  });

  it("follows an allowlisted redirect, then returns 200", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockResponse({
          status: 302,
          location: "https://scontent-iad3-2.cdninstagram.com/v/t51/edge.jpg",
        }),
      )
      .mockResolvedValueOnce(
        mockResponse({
          status: 200,
          contentType: "image/webp",
          body: new ArrayBuffer(4),
        }),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(
      makeReq("https://scontent.cdninstagram.com/v/t51/original.jpg"),
    );
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("GET /api/proxy/thumbnail — upstream failure modes", () => {
  it("returns 410 when upstream returns 403 (expired signature)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(mockResponse({ status: 403 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(
      makeReq("https://scontent.cdninstagram.com/expired.jpg"),
    );
    expect(res.status).toBe(410);
  });

  it("returns 410 when upstream redirects off-allowlist", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockResponse({
        status: 302,
        location: "https://evil.com/swapped.jpg",
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(
      makeReq("https://scontent.cdninstagram.com/v/t51/something.jpg"),
    );
    expect(res.status).toBe(410);
    // Only the first hop happened — the off-allowlist redirect was rejected
    // before being followed.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns 502 on network / upstream 5xx", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockResponse({ status: 500 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(
      makeReq("https://scontent.cdninstagram.com/x.jpg"),
    );
    expect(res.status).toBe(502);
  });

  it("returns 400 when upstream serves a non-image content-type", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockResponse({
        status: 200,
        contentType: "text/html",
        body: new ArrayBuffer(0),
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(
      makeReq("https://scontent.cdninstagram.com/x.jpg"),
    );
    expect(res.status).toBe(400);
  });
});
