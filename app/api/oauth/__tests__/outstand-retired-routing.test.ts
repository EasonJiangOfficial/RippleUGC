/**
 * Connect start routes must never hand off to /api/oauth/outstand/*.
 *
 * NON_ADMIN_PROVIDER=OUTSTAND used to redirect every platform connect into
 * the Outstand start route. The owner cancelled that subscription; the env
 * var is now ignored, and the start/callback files are deleted. This pins
 * both: the routes no longer contain the hand-off, and even with the env
 * var set they do not redirect there.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const ROOT = path.resolve(__dirname, "../../../..");

const ROUTE_FILES = [
  "app/api/oauth/facebook/route.ts",
  "app/api/oauth/instagram/route.ts",
  "app/api/oauth/tiktok/route.ts",
  "app/api/oauth/youtube/route.ts",
] as const;

describe("platform connect routes contain no Outstand hand-off", () => {
  it.each(ROUTE_FILES)("%s does not mention outstand", (rel) => {
    const src = readFileSync(path.join(ROOT, rel), "utf8");
    expect(src.toLowerCase()).not.toContain("outstand");
  });
});

const USER_ID = "creator-1";

const { requireSessionMock, prismaMock, getProviderMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  prismaMock: {
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn() },
    connectedAccount: { findMany: vi.fn(), count: vi.fn() },
    oAuthConnectAttempt: { create: vi.fn(), upsert: vi.fn() },
  },
  getProviderMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/providers/registry", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/providers/registry")>();
  return {
    ...real,
    getProvider: (...a: unknown[]) => getProviderMock(...a),
  };
});

import { GET as tiktokGET } from "@/app/api/oauth/tiktok/route";
import { GET as instagramGET } from "@/app/api/oauth/instagram/route";
import { GET as youtubeGET } from "@/app/api/oauth/youtube/route";
import { GET as facebookGET } from "@/app/api/oauth/facebook/route";

function makeReq(path: string): NextRequest {
  return new NextRequest(`https://www.rippleugc.com${path}`);
}

const ORIGINAL_PROVIDER = process.env.NON_ADMIN_PROVIDER;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NON_ADMIN_PROVIDER = "OUTSTAND";
  requireSessionMock.mockResolvedValue({
    userId: USER_ID,
    session: { user: { id: USER_ID, email: "creator@example.com", adminRole: null } },
    error: null,
  });
  prismaMock.campaign.findFirst.mockResolvedValue(null);
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.connectedAccount.count.mockResolvedValue(0);
  prismaMock.oAuthConnectAttempt.create.mockResolvedValue({});
  prismaMock.oAuthConnectAttempt.upsert.mockResolvedValue({});
  getProviderMock.mockResolvedValue({
    name: "POST_FOR_ME",
    buildAuthRedirectUrl: vi.fn().mockResolvedValue("https://app.postforme.dev/auth/x"),
  });
});

afterEach(() => {
  if (ORIGINAL_PROVIDER === undefined) delete process.env.NON_ADMIN_PROVIDER;
  else process.env.NON_ADMIN_PROVIDER = ORIGINAL_PROVIDER;
});

const CASES: ReadonlyArray<
  readonly [string, (req: NextRequest) => Promise<Response>]
> = [
  ["tiktok", tiktokGET],
  ["instagram", instagramGET],
  ["youtube", youtubeGET],
  ["facebook", facebookGET],
];

describe("platform connect routes never redirect to Outstand", () => {
  for (const [label, GET] of CASES) {
    it(`${label} does not redirect to /api/oauth/outstand/start even if NON_ADMIN_PROVIDER=OUTSTAND`, async () => {
      const res = await GET(makeReq(`/api/oauth/${label}`));
      const location = res.headers.get("location") ?? "";
      expect(location).not.toContain("/api/oauth/outstand");
      expect(res.status).not.toBe(500);
    });
  }
});
