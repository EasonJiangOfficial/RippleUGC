/**
 * GET /api/posts/[id] — connectedAccount credential sentinel (R2-3).
 *
 * The post-detail response serializes `targets: enrichedTargets`, and each target
 * carries its `connectedAccount`. A bare `include: { connectedAccount: true }`
 * shipped EVERY ConnectedAccount column to the browser — including the
 * AES-256-GCM ciphertexts (accessToken, refreshToken, pageAccessToken,
 * browserCookies), the residential proxyUrl, and the anti-detection fingerprint
 * seed. This route is impersonation-readable ("View as"), so a leaked token is a
 * cross-tenant account-takeover primitive.
 *
 * The prisma mock HONORS the connectedAccount `select` (it projects a full row
 * down to exactly the requested fields, and returns the FULL row — credentials
 * included — for a bare `connectedAccount: true`). So this test fails RED if the
 * route ever reverts to the full include: the response would then carry the
 * ciphertexts. It ALSO asserts the query shape directly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const scheduledPostFindFirstMock = vi.fn();
const platformPostFindManyMock = vi.fn();
const trendingFormatFindUniqueMock = vi.fn();

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => ({ userId: "member-M", error: null }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findFirst: (a: unknown) => scheduledPostFindFirstMock(a) },
    platformPost: { findMany: (a: unknown) => platformPostFindManyMock(a) },
    trendingFormat: {
      findUnique: (a: unknown) => trendingFormatFindUniqueMock(a),
    },
  },
}));

// Deterministic + no import-time side effects (mirrors __tests__/api/posts-id-route).
vi.mock("@/lib/posts/warmup-gate", () => ({
  isBrandSponsoredCampaign: () => false,
}));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn() }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  postQueue: { getJob: vi.fn(), add: vi.fn() },
  engagementQueue: { getJob: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: () => "FREE",
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn().mockResolvedValue("https://signed/url"),
  deleteStorageObject: vi.fn(),
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/money", async () => {
  const actual = await vi.importActual<typeof import("@/lib/money")>("@/lib/money");
  return actual;
});

import { GET } from "@/app/api/posts/[id]/route";
import {
  CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS,
  CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
} from "@/lib/connected-account/forbidden-response-fields";

const MEMBER = "member-M";

/**
 * Every credential/secret + raw-cookie/re-auth-lifecycle column that must NEVER be
 * SERIALIZED to the client (the response superset). Sourced from the ONE shared
 * list so this sentinel and the campaign sentinels can never drift apart (codex
 * F4/F5).
 */
const CREDENTIAL_KEYS = CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS;

/** A full ConnectedAccount row as Postgres would return it (secrets included). */
const FULL_CONNECTED_ACCOUNT: Record<string, unknown> = {
  id: "ca-1",
  userId: MEMBER,
  platform: "INSTAGRAM",
  platformUserId: "ig-123",
  username: "creator_ig",
  displayName: "Creator IG",
  profilePictureUrl: "https://cdn/pic.jpg",
  provider: "META_DIRECT",
  providerAccountId: null,
  fbPageId: null,
  fbPageName: null,
  tokenExpiresAt: null,
  // Non-null seed so a response-body sentinel PROVES needsReauthAt is stripped
  // (an absent-vs-null value would pass trivially) — codex F5-r4.
  needsReauthAt: new Date("2026-07-01T00:00:00Z"),
  disconnectedAt: null,
  // ── secrets that must never be serialized ──
  accessToken: "ENC_ACCESS_TOKEN_ciphertext",
  refreshToken: "ENC_REFRESH_TOKEN_ciphertext",
  pageAccessToken: "ENC_PAGE_ACCESS_ciphertext",
  browserCookies: "ENC_BROWSER_COOKIES_json",
  proxyUrl: "http://user:secretpass@proxy.example:8080",
  fingerprintSeed: "fp-seed-uuid-secret",
  cookieLinkedAt: new Date("2026-01-01T00:00:00Z"),
  cookieExpiresAt: new Date("2026-04-01T00:00:00Z"),
};

/** Project the full row down to the requested select — Prisma's `select` semantics. */
function projectConnectedAccount(caNode: unknown): Record<string, unknown> {
  if (caNode === true) return { ...FULL_CONNECTED_ACCOUNT }; // full include: leaks
  const select = (caNode as { select?: Record<string, unknown> })?.select;
  if (!select) return { ...FULL_CONNECTED_ACCOUNT };
  const out: Record<string, unknown> = {};
  for (const [k, want] of Object.entries(select)) {
    if (want) out[k] = FULL_CONNECTED_ACCOUNT[k];
  }
  return out;
}

let lastFindFirstArgs: {
  include: { targets: { include: { connectedAccount: unknown } } };
};

function req(): NextRequest {
  return new NextRequest("http://localhost/api/posts/post-1");
}
const params = { params: Promise.resolve({ id: "post-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  platformPostFindManyMock.mockResolvedValue([]);
  trendingFormatFindUniqueMock.mockResolvedValue(null);
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: MEMBER,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  scheduledPostFindFirstMock.mockImplementation(
    (args: typeof lastFindFirstArgs) => {
      lastFindFirstArgs = args;
      const caNode = args.include.targets.include.connectedAccount;
      return Promise.resolve({
        id: "post-1",
        userId: MEMBER,
        status: "SCHEDULED",
        description: "hello",
        scheduledAt: new Date("2026-12-01T12:00:00Z"),
        trendingFormatId: null,
        campaignId: null,
        videoId: null,
        video: null,
        campaign: null,
        approvalRecords: [],
        logs: [],
        engagementSessions: [],
        targets: [
          {
            id: "t-1",
            platformPostId: null,
            connectedAccountId: "ca-1",
            viewCount: 0,
            status: "SCHEDULED",
            connectedAccount: projectConnectedAccount(caNode),
          },
        ],
      });
    },
  );
});

describe("GET /api/posts/[id] — connectedAccount credential sentinel", () => {
  it("serializes NO credential/cookie/proxy/fingerprint column into the response", async () => {
    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    const serialized = JSON.stringify(body);

    for (const key of CREDENTIAL_KEYS) {
      expect(serialized).not.toContain(key);
    }
    // Belt-and-suspenders: the secret VALUES must be absent too.
    expect(serialized).not.toContain("ENC_ACCESS_TOKEN_ciphertext");
    expect(serialized).not.toContain("ENC_REFRESH_TOKEN_ciphertext");
    expect(serialized).not.toContain("ENC_PAGE_ACCESS_ciphertext");
    expect(serialized).not.toContain("ENC_BROWSER_COOKIES_json");
    expect(serialized).not.toContain("secretpass");
    expect(serialized).not.toContain("fp-seed-uuid-secret");
  });

  it("still serializes the identity/display fields the UI renders", async () => {
    const res = await GET(req(), params);
    const body = await res.json();
    const ca = body.targets[0].connectedAccount;

    expect(ca.platform).toBe("INSTAGRAM");
    expect(ca.username).toBe("creator_ig");
    expect(ca.id).toBe("ca-1");
  });

  it("selects the connectedAccount with an explicit response-safe field set (no credentials queried)", async () => {
    await GET(req(), params);
    const caNode = lastFindFirstArgs.include.targets.include.connectedAccount as {
      select?: Record<string, unknown>;
    };
    // A bare `connectedAccount: true` (the leaky shape) has no `select`.
    expect(caNode.select).toBeTruthy();
    const select = caNode.select!;
    // Select-shape sentinel → iterate the SELECT (secret) list. Post-detail
    // derives no cookie/re-auth status, so it also selects none of the raw
    // timestamps, but the mandatory contract this sentinel guards is the secrets.
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS) {
      expect(select[key]).toBeUndefined();
    }
    expect(select.platform).toBe(true);
    expect(select.username).toBe(true);
    expect(select.id).toBe(true);
  });
});
