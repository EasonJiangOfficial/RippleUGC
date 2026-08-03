/**
 * app/api/videos/serve/__tests__/route.test.ts
 *
 * GET /api/videos/serve?path=… is the only route that fetched a storage object
 * by a hand-built `<bucket>.s3.<region>.amazonaws.com` URL, UNSIGNED, from the
 * Edge runtime — and mapped every non-ok response to 404. That combination made
 * it the keystone blocker for locking the bucket down: the moment anonymous
 * `s3:GetObject` is removed, it would have 403ed upstream and reported "Not
 * found" to every user, with no error signal anywhere.
 *
 * These tests assert the EXACT URL the route fetches (not just that it fetched
 * something), so a regression back to the bare-bucket host fails loudly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { GET } from "../route";

const ORIGINAL_ENV = { ...process.env };
const USER = "cmq30t3kh007ui804vdmjn2fb";
const CDN = "https://media.rippleugc.com";
const BARE = "https://auto-ugc-test.s3.us-east-1.amazonaws.com";

/** Capture the URL the route fetches, and control the upstream response. */
function stubFetch(res: { status: number; body?: string }) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: unknown) => {
    calls.push(String(input));
    return new Response(res.status === 200 ? (res.body ?? "bytes") : null, {
      status: res.status,
    });
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

function req(path: string | null): NextRequest {
  const url = new URL("https://app.rippleugc.com/api/videos/serve");
  if (path !== null) url.searchParams.set("path", path);
  return new NextRequest(url);
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.S3_BUCKET_NAME = "auto-ugc-test";
  process.env.AWS_REGION = "us-east-1";
  process.env.MEDIA_CDN_URL = CDN;
  mockGetToken.mockResolvedValue({ sub: USER });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe("GET /api/videos/serve — which host it fetches", () => {
  it("fetches the CDN, and the object streams back 200", async () => {
    const calls = stubFetch({ status: 200, body: "video-bytes" });
    const res = await GET(req(`${USER}/clip.mp4`));

    expect(calls).toEqual([`${CDN}/${USER}/clip.mp4`]);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("video/mp4");
    expect(res.headers.get("Accept-Ranges")).toBe("bytes");
    expect(await res.text()).toBe("video-bytes");
  });

  it("REGRESSION GUARD: never fetches an amazonaws.com host while the CDN is configured", async () => {
    // This is the assertion that must fail if anyone reintroduces the bare
    // bucket construction. A private bucket + a bare-bucket fetch = a silent
    // outage on every video in the app.
    const calls = stubFetch({ status: 200 });
    await GET(req(`${USER}/clip.mp4`));

    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("amazonaws.com");
    expect(calls[0]).not.toContain(process.env.S3_BUCKET_NAME!);
    expect(new URL(calls[0]).hostname).toBe("media.rippleugc.com");
  });

  it("percent-encodes the key, so a Drive-imported filename with spaces resolves", async () => {
    const calls = stubFetch({ status: 200 });
    await GET(req(`${USER}/lowkey both??.mp4`));
    expect(calls[0]).toBe(`${CDN}/${USER}/lowkey%20both%3F%3F.mp4`);
  });

  it("falls back to the bare bucket ONLY when MEDIA_CDN_URL is unset", async () => {
    // Vercel Development / local .env.local have no MEDIA_CDN_URL. That branch
    // must still behave sanely — it just depends on the bucket still being
    // anonymously readable, which is why it is dev-only.
    delete process.env.MEDIA_CDN_URL;
    const calls = stubFetch({ status: 200 });
    const res = await GET(req(`${USER}/clip.mp4`));

    expect(calls).toEqual([`${BARE}/${USER}/clip.mp4`]);
    expect(res.status).toBe(200);
  });
});

describe("GET /api/videos/serve — upstream failure is no longer laundered into 404", () => {
  it("returns 404 only for a genuine upstream 404", async () => {
    stubFetch({ status: 404 });
    const res = await GET(req(`${USER}/missing.mp4`));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
  });

  it("returns 502, NOT 404, when the upstream refuses us with 403", async () => {
    // The exact signature of a bucket/CDN access-policy problem. Reporting it
    // as 404 is what would have hidden a lockdown regression in production.
    stubFetch({ status: 403 });
    const res = await GET(req(`${USER}/clip.mp4`));
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("Upstream media fetch failed");
  });

  it("returns 502 for upstream 5xx", async () => {
    stubFetch({ status: 503 });
    expect((await GET(req(`${USER}/clip.mp4`))).status).toBe(502);
  });
});

describe("GET /api/videos/serve — auth and input guards are unchanged", () => {
  it("401s an unauthenticated request without fetching anything", async () => {
    mockGetToken.mockResolvedValue(null);
    const calls = stubFetch({ status: 200 });
    const res = await GET(req(`${USER}/clip.mp4`));
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("400s a missing path", async () => {
    stubFetch({ status: 200 });
    expect((await GET(req(null))).status).toBe(400);
  });

  it("403s a path outside the caller's own prefix, without fetching", async () => {
    const calls = stubFetch({ status: 200 });
    const res = await GET(req("someone-else/clip.mp4"));
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("403s a prefix-collision attempt (userId as a mere string prefix)", async () => {
    const calls = stubFetch({ status: 200 });
    // `${USER}x/` shares the id as a prefix but is a different owner segment.
    const res = await GET(req(`${USER}x/clip.mp4`));
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  // ── C11: the ownership check is a NORMALISED segment compare ──────────────
  //
  // `path.startsWith(`${userId}/`)` on the raw string was not an ownership
  // proof. `encodeObjectPath` (lib/storage-url.ts) runs each segment through
  // encodeURIComponent, and `.` is UNRESERVED — so `..` survives encoding
  // untouched — and `fetch` then parses the result with the WHATWG URL parser,
  // which COLLAPSES dot segments. The traversal therefore defeated the check
  // INSIDE this process, with no upstream misconfiguration required.
  //
  // Each of these asserts BOTH the 403 and that nothing was fetched: a 403 that
  // still issued the request would have leaked the object to the CDN log.

  it("C11: 403s a `..` traversal out of the caller's own prefix", async () => {
    const calls = stubFetch({ status: 200 });
    const victim = "cmqOTHERUSER00000000000000";
    const res = await GET(req(`${USER}/../${victim}/clip.mp4`));

    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("C11: the pre-fix payload really did resolve to the victim's object", async () => {
    // Proof the traversal was not theoretical: the URL the OLD code would have
    // fetched normalises to the victim's key. If this ever stops holding, the
    // guard above is testing nothing.
    const victim = "cmqOTHERUSER00000000000000";
    const traversal = `${USER}/../${victim}/clip.mp4`;
    expect(traversal.startsWith(`${USER}/`)).toBe(true); // old check PASSED
    expect(new URL(`${CDN}/${traversal}`).pathname).toBe(
      `/${victim}/clip.mp4`, // …and the fetch went somewhere else entirely
    );
  });

  it("C11: 403s a deeper traversal that climbs out mid-key", async () => {
    const calls = stubFetch({ status: 200 });
    const res = await GET(req(`${USER}/videos/../../victim/clip.mp4`));
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("C11: 403s a `.` segment (same normalisation mismatch, benign direction)", async () => {
    const calls = stubFetch({ status: 200 });
    const res = await GET(req(`${USER}/./clip.mp4`));
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("C11: 403s an absolute path, a `//` run and a bare owner segment", async () => {
    const calls = stubFetch({ status: 200 });
    expect((await GET(req(`/${USER}/clip.mp4`))).status).toBe(403);
    expect((await GET(req(`${USER}//clip.mp4`))).status).toBe(403);
    expect((await GET(req(`${USER}`))).status).toBe(403);
    expect((await GET(req(`${USER}/`))).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("C11: an ordinary nested key under the caller's prefix still serves", async () => {
    // The guard must not break the normal case it wraps.
    const calls = stubFetch({ status: 200, body: "ok" });
    const res = await GET(req(`${USER}/videos/2026/clip.mp4`));
    expect(res.status).toBe(200);
    expect(calls).toEqual([`${CDN}/${USER}/videos/2026/clip.mp4`]);
  });

  it("500s when NEITHER MEDIA_CDN_URL NOR S3_BUCKET_NAME is configured", async () => {
    delete process.env.MEDIA_CDN_URL;
    delete process.env.S3_BUCKET_NAME;
    const calls = stubFetch({ status: 200 });
    const res = await GET(req(`${USER}/clip.mp4`));
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Storage not configured");
    expect(calls).toHaveLength(0);
  });
});
