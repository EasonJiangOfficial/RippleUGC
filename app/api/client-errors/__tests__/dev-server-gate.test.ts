/**
 * Regression: a `next dev` server must never file a PRODUCTION SystemAlert.
 *
 * This repo's .env.local points at the production database, so before the guard
 * in app/api/client-errors/route.ts every developer's dev server beaconed its
 * own crashes into the live alert table. In the production snapshot taken
 * 2026-08-23 that was 9 of 11 open CLIENT_RENDER_CRASH rows and 4 of 6 open
 * CLIENT_UNHANDLED_ERROR rows — ReferenceErrors from unmerged branch code
 * (`batchHandsOff`, `planItems`, `ACCENT`, `ImageWithFallback`, …) with
 * `http://localhost:3477/_next/static/chunks/...` in the stack.
 *
 * The gate is NODE_ENV === "development" specifically, so that vitest
 * (NODE_ENV="test") and Vercel preview deploys (NODE_ENV="production") both
 * still ingest real crashes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockRecordAlert = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => {}),
);

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (input: unknown) => mockRecordAlert(input),
  }),
);
vi.mock("next-auth", () => ({ getServerSession: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));

import { POST } from "../route";

/** A payload that the route WOULD ingest: a real render crash on a real route. */
function crashRequest() {
  return new Request("http://localhost:3477/api/client-errors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "render",
      name: "ReferenceError",
      message: "batchHandsOff is not defined",
      route: "/posts/create",
      stack:
        "ReferenceError: batchHandsOff is not defined\n    at NewVideoComposer (http://localhost:3477/_next/static/chunks/composer.js:2610:5)",
    }),
    // NextRequest accepts a plain Request shape for our purposes.
  }) as unknown as import("next/server").NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** process.env rejects defineProperty, so use vitest's env stubbing. */
function setNodeEnv(v: string) {
  vi.stubEnv("NODE_ENV", v);
}

describe("POST /api/client-errors — dev-server gate", () => {
  it("DROPS a report from a local dev server (NODE_ENV=development)", async () => {
    setNodeEnv("development");
    const res = await POST(crashRequest());
    expect(res.status).toBe(204);
    // The whole point: no production alert row is written.
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("still INGESTS when not a dev server (NODE_ENV=production)", async () => {
    setNodeEnv("production");
    const res = await POST(crashRequest());
    expect(res.status).toBe(204); // the route always 204s
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    const arg = mockRecordAlert.mock.calls[0]?.[0] as { code?: string };
    expect(arg?.code).toBe("CLIENT_RENDER_CRASH");
  });
});
