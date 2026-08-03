/**
 * POST /api/telemetry/oauth — the client-side OAuth-failure beacon sink.
 *
 * It exists to make the browser-only failure branches (popup_blocked_fallback,
 * opener_null_selfnav) show up in the same `evt=oauth_failure` grep as the
 * server branches. It must: log ONLY allow-listed branches (never a
 * client-forged string), bound free-text fields, always answer 204, and expose
 * NO GET handler (so middleware's non-GET block covers it under a view-as
 * cookie).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import * as route from "@/app/api/telemetry/oauth/route";

const { POST } = route;

function beacon(body: unknown): NextRequest {
  return new NextRequest("https://app.example.com/api/telemetry/oauth", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("telemetry sink — allow-listed branch", () => {
  it("logs a valid branch and returns 204", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(
      beacon({ branch: "opener_null_selfnav", platform: "instagram", transport: "popup" }),
    );
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(1);
    const [, json] = warn.mock.calls[0] as [string, string];
    const parsed = JSON.parse(json);
    expect(parsed.evt).toBe("oauth_failure");
    expect(parsed.branch).toBe("opener_null_selfnav");
    expect(parsed.platform).toBe("instagram");
  });

  it("accepts popup_blocked_fallback too", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(beacon({ branch: "popup_blocked_fallback", platform: "tiktok" }));
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  // connect_timeout is beaconed by the 90s spinner cap on /accounts and
  // /campaigns/[id]. If the sink ever stopped allow-listing it, the branch
  // would go silently dead exactly the way popup_blocked_fallback did.
  it("accepts connect_timeout (the 90s spinner-cap branch)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(
      beacon({ branch: "connect_timeout", platform: "instagram", transport: "popup" }),
    );
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(1);
    const [, json] = warn.mock.calls[0] as [string, string];
    expect(JSON.parse(json).branch).toBe("connect_timeout");
  });

  it("accepts start_no_callback (emitted server-side, allow-listed for parity)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(
      beacon({ branch: "start_no_callback", platform: "instagram" }),
    );
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("telemetry sink — forged / invalid input is rejected but still 204", () => {
  it("does NOT log a forged branch (not in the closed set) — still 204", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(beacon({ branch: "totally_made_up", platform: "x" }));
    expect(res.status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does NOT log when branch is missing — still 204", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(beacon({ platform: "instagram" }));
    expect(res.status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
  });

  it("never throws on a malformed / non-JSON body — still 204", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const req = new NextRequest("https://app.example.com/api/telemetry/oauth", {
      method: "POST",
      body: "}{ not json",
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("telemetry sink — field bounding", () => {
  it("truncates an oversized platform and reason before logging", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await POST(
      beacon({
        branch: "opener_null_selfnav",
        platform: "p".repeat(500),
        reason: "r".repeat(1000),
      }),
    );
    const [, json] = warn.mock.calls[0] as [string, string];
    const parsed = JSON.parse(json);
    expect(parsed.platform.length).toBeLessThanOrEqual(32);
    expect(parsed.reason.length).toBeLessThanOrEqual(128);
  });
});

describe("telemetry sink — POST-only", () => {
  it("exports no GET handler (middleware blocks non-GET under a view-as cookie)", () => {
    expect((route as Record<string, unknown>).GET).toBeUndefined();
    expect(typeof POST).toBe("function");
  });
});
