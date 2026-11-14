/**
 * MCP spec SR-11: a signed-out GET of the Claude / ChatGPT consent page gets a
 * real HTTP redirect to /login carrying only the opaque request id. The page's
 * own redirect() streams behind app/loading.tsx as a 200 + meta refresh.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({ getToken: (...args: unknown[]) => mockGetToken(...args) }));

import { middleware } from "@/middleware";

const RID = "AAAAAAAAAAAAAAAAAAAAAA";
const get = (search: string) => new NextRequest(new Request(`https://app.test/connect/ai${search}`));

beforeEach(() => {
  vi.clearAllMocks();
  mockGetToken.mockResolvedValue(null);
});

describe("/connect/ai signed out", () => {
  it("307s to /login with the request id only", async () => {
    const res = await middleware(get(`?req=${RID}`));
    expect(res?.status).toBe(307);
    const loc = new URL(res!.headers.get("location")!);
    expect(`${loc.pathname}${loc.search}`).toMatch(/^\/login\?callbackUrl=%2Fconnect%2Fai%3Freq%3D[A-Za-z0-9_-]+$/);
    expect(loc.search).toContain(RID);
  });

  it("drops a malformed id and every other parameter from the callback", async () => {
    const res = await middleware(get(`?req=https://evil.example&next=https://evil.example`));
    const loc = new URL(res!.headers.get("location")!);
    expect(loc.searchParams.get("callbackUrl")).toBe("/connect/ai?req=");
  });

  it("a signed-in visitor reaches the page", async () => {
    mockGetToken.mockResolvedValue({ id: "u1", role: "CREATOR" });
    const res = await middleware(get(`?req=${RID}`));
    expect(res?.headers.get("location") ?? "").not.toContain("/login");
  });
});
