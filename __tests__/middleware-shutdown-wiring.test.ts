/**
 * middleware.ts wires shutdownGate (lib/shutdown-edge.ts) in FIRST: a
 * non-admin cookie is sent to /shutdown before the /login "already signed in"
 * bounce (the redirect loop the edge layer exists to stop), and before the
 * ENABLE_SUBDOMAINS rewrite. Under NODE_ENV=test the real status fetch always
 * answers "running", so this suite injects "shut down".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({ getToken: (...args: unknown[]) => mockGetToken(...args) }));
vi.mock("@/lib/shutdown-edge", async (orig) => {
  const real = await orig<typeof import("@/lib/shutdown-edge")>();
  return { ...real, shutdownGate: (req: NextRequest) => real.shutdownGate(req, async () => true) };
});

import { middleware } from "@/middleware";
import { __resetShutdownEdgeCache } from "@/lib/shutdown-edge";

const COOKIE = "__Secure-next-auth.session-token=abc";

function reqFor(url: string): NextRequest {
  return new NextRequest(new Request(url, { headers: { cookie: COOKIE } }));
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetShutdownEdgeCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("middleware while shut down", () => {
  it("sends a non-admin cookie on /login to /shutdown, not into the signed-in bounce", async () => {
    mockGetToken.mockResolvedValue({ id: "u1", role: "CREATOR", adminRole: "USER" });
    const res = await middleware(reqFor("https://www.rippleugc.com/login"));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/shutdown");
    expect(res.headers.get("set-cookie") ?? "").toMatch(/next-auth\.session-token=;/);
  });

  it("runs before the subdomain rewrite", async () => {
    vi.stubEnv("ENABLE_SUBDOMAINS", "true");
    mockGetToken.mockResolvedValue({ id: "u1", role: "BRAND", adminRole: "USER" });
    const res = await middleware(reqFor("https://acme.rippleugc.com/dashboard"));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/shutdown");
  });

  it("lets a full admin through to the normal gates", async () => {
    mockGetToken.mockResolvedValue({ id: "a1", role: "CREATOR", adminRole: "ADMIN" });
    const res = await middleware(reqFor("https://www.rippleugc.com/admin"));
    expect(res.headers.get("location") ?? "").not.toContain("/shutdown");
  });
});
