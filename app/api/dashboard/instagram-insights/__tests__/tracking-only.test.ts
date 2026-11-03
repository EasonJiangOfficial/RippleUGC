/**
 * GET /api/dashboard/instagram-insights picks API-rail rows only. A user whose
 * only Instagram is tracking-only (provider PUBLIC_HANDLE, accessToken "")
 * gets the plain no-account answer — not the 500 "Could not decrypt access
 * token" that decrypt("") used to produce.
 *
 * The Prisma double filters on every where key the route sends, including
 * `accessToken`, so dropping the rail filter fails this suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  userId: string;
  platform: string;
  provider: string;
  accessToken: string;
  disconnectedAt: Date | null;
  username: string;
  profilePictureUrl: string | null;
  platformUserId: string;
  campaignId: string | null;
}

const mocks = vi.hoisted(() => ({
  rows: [] as Row[],
  fetchAccountInsights: vi.fn(),
  decrypt: vi.fn((v: string) => {
    if (!v) throw new Error("Invalid ciphertext");
    return `plain-${v}`;
  }),
}));

function matches(r: Row, where: Record<string, unknown>): boolean {
  for (const [key, want] of Object.entries(where)) {
    const have = (r as unknown as Record<string, unknown>)[key];
    if (want && typeof want === "object") {
      const f = want as { in?: unknown[]; notIn?: unknown[]; not?: unknown };
      if (f.in && !f.in.includes(have)) return false;
      if (f.notIn && f.notIn.includes(have)) return false;
      if ("not" in f && have === f.not) return false;
      continue;
    }
    if (have !== want) return false;
  }
  return true;
}

vi.mock("@/lib/community", () => ({
  resolveActingUserId: async () => ({
    actingUserId: "student",
    sessionUserId: "student",
    scopeOrgId: null,
    impersonating: false,
    error: null,
  }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        mocks.rows.find((r) => matches(r, where)) ?? null,
      count: async ({ where }: { where: Record<string, unknown> }) =>
        mocks.rows.filter((r) => matches(r, where)).length,
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        mocks.rows.filter((r) => matches(r, where)),
    },
  },
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => mocks.decrypt(v) }));
vi.mock("@/lib/instagram/insights", () => ({
  fetchAccountInsights: (...a: unknown[]) => mocks.fetchAccountInsights(...a),
}));

import { GET } from "@/app/api/dashboard/instagram-insights/route";

const base: Row = {
  userId: "student",
  platform: "INSTAGRAM",
  provider: "PUBLIC_HANDLE",
  accessToken: "",
  disconnectedAt: null,
  username: "maya.posts",
  profilePictureUrl: null,
  platformUserId: "handle:maya.posts",
  campaignId: "deal-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchAccountInsights.mockResolvedValue({ reach: 10 });
});

describe("instagram-insights with a tracking-only Instagram", () => {
  it("a PUBLIC_HANDLE-only user gets the no-account answer, not a 500", async () => {
    mocks.rows = [base];
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accountInsights: null, account: null });
    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(mocks.fetchAccountInsights).not.toHaveBeenCalled();
  });

  it("skips the tracking-only row and serves the login row beside it", async () => {
    mocks.rows = [
      base,
      { ...base, provider: "META_DIRECT", accessToken: "ENC", platformUserId: "ig-1", username: "maya.login" },
    ];
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.account.username).toBe("maya.login");
    expect(mocks.decrypt).toHaveBeenCalledWith("ENC");
  });
});
