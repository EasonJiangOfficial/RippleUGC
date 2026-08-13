/**
 * GET /api/campaigns/[id] — connectedAccount credential + cookie-lifecycle
 * sentinel (codex F4 round-2).
 *
 * The campaign-detail response serializes `connectedAccounts`. The route SELECTS
 * `cookieLinkedAt` / `cookieExpiresAt` / `needsReauthAt` because it DERIVES status
 * fields from them (cookieLinked / cookieExpired / cookieExpiresInDays /
 * tokenExpired), then must STRIP the raw timestamps before responding — the prior
 * `...rest` spread leaked both cookie timestamps (the same class as the PATCH leak
 * F4 closed). The AES-256-GCM ciphertexts, proxyUrl and fingerprintSeed are never
 * selected at all.
 *
 * The prisma mock HONORS the connectedAccount `select` (projects a full row down
 * to exactly the requested fields, and returns the FULL row for a bare
 * `connectedAccount: true`). So this sentinel fails RED on EITHER regression:
 *   - a `...rest` strip removed → the raw cookie timestamp reappears in the body;
 *   - the select widened to a secret → that ciphertext reappears in the body.
 * It asserts against the ONE shared forbidden-field list, so a future drift on
 * this verb (like the PATCH one it mirrors) can never slip a sentinel that omits a
 * key.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS,
  CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
} from "@/lib/connected-account/forbidden-response-fields";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    // Whole-campaign "Scheduled" stat count (the tile no longer derives it
    // from the paginated scheduledPosts slice). Resolves 0 by default.
    // `findMany` (2026-08-02): the post LIST is no longer a relation include —
    // it is two capped legs (actionable rows first, finished rows with the
    // leftover budget) run after the tenant guard. See
    // lib/campaigns/scheduled-post-window.ts. Empty here; the window itself is
    // covered by scheduled-post-window.test.ts.
    scheduledPost: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...args: unknown[]) => mocks.resolveActingUserId(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { GET } from "@/app/api/campaigns/[id]/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function req() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`);
}

/** A full ConnectedAccount row as Postgres would return it (secrets included). */
const FULL_CONNECTED_ACCOUNT: Record<string, unknown> = {
  id: "acct-1",
  userId: USER_ID,
  platform: "INSTAGRAM",
  platformUserId: "ig-1",
  username: "creator_ig",
  displayName: "Creator IG",
  profilePictureUrl: "https://cdn/pic.jpg",
  provider: "INSTAGRAM",
  providerAccountId: null,
  fbPageId: null,
  fbPageName: null,
  // Future expiry → not expired (a derived-field positive control).
  tokenExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30),
  needsReauthAt: new Date("2026-07-01T00:00:00Z"),
  disconnectedAt: null,
  autoWarmup: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  // ── secrets that must never be selected, let alone serialized ──
  accessToken: "ENC_ACCESS_TOKEN_ciphertext",
  refreshToken: "ENC_REFRESH_TOKEN_ciphertext",
  pageAccessToken: "ENC_PAGE_ACCESS_ciphertext",
  browserCookies: "ENC_BROWSER_COOKIES_json",
  proxyUrl: "http://user:secretpass@proxy.example:8080",
  fingerprintSeed: "fp-seed-uuid-secret",
  // ── raw cookie lifecycle metadata: SELECTED for derivation, STRIPPED from body ──
  // linked (non-null) → cookieLinked true; expiry 30d out → cookieExpired false.
  cookieLinkedAt: new Date("2026-01-01T00:00:00Z"),
  cookieExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30),
};

/** Project the full row down to the requested select — Prisma's `select` semantics. */
function projectConnectedAccount(
  select: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!select) return { ...FULL_CONNECTED_ACCOUNT }; // bare include: leaks everything
  const out: Record<string, unknown> = {};
  for (const [k, want] of Object.entries(select)) {
    if (want) out[k] = FULL_CONNECTED_ACCOUNT[k];
  }
  return out;
}

interface FindFirstArgs {
  include?: {
    connectedAccounts?: { select?: Record<string, unknown> };
  };
}
let lastFindFirstArgs: FindFirstArgs;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER_ID,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  mocks.prisma.campaign.findFirst.mockImplementation((args: FindFirstArgs) => {
    lastFindFirstArgs = args;
    const caSelect = args?.include?.connectedAccounts?.select;
    return Promise.resolve({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      logo: null,
      masterCampaignId: null,
      brand: null,
      connectedAccounts: [projectConnectedAccount(caSelect)],
      scheduledPosts: [],
      _count: { scheduledPosts: 0, connectedAccounts: 1 },
      paymentPerVideo: null,
      cpmRate: null,
    });
  });
});

describe("GET /api/campaigns/[id] — connectedAccount credential/cookie sentinel", () => {
  it("serializes NONE of the shared forbidden fields (secrets + raw cookie timestamps) into the response", async () => {
    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    const serialized = JSON.stringify(body);

    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(serialized).not.toContain(key);
    }
    // Belt-and-suspenders: the secret VALUES are absent too.
    expect(serialized).not.toContain("ENC_ACCESS_TOKEN_ciphertext");
    expect(serialized).not.toContain("ENC_REFRESH_TOKEN_ciphertext");
    expect(serialized).not.toContain("ENC_PAGE_ACCESS_ciphertext");
    expect(serialized).not.toContain("ENC_BROWSER_COOKIES_json");
    expect(serialized).not.toContain("secretpass");
    expect(serialized).not.toContain("fp-seed-uuid-secret");
    // needsReauthAt is selected (drives tokenExpired) but stripped from the body.
    expect(body.connectedAccounts[0]).not.toHaveProperty("needsReauthAt");
  });

  it("still serializes the derived status + identity fields the UI renders (raw timestamps gone)", async () => {
    const res = await GET(req(), params());
    const body = await res.json();
    const ca = body.connectedAccounts[0];

    expect(ca.id).toBe("acct-1");
    expect(ca.platform).toBe("INSTAGRAM");
    expect(ca.username).toBe("creator_ig");
    // Derived cookie status is what the client reads — present; raw metadata gone.
    expect(ca.cookieLinked).toBe(true);
    expect(ca.cookieExpired).toBe(false); // cookieExpiresAt is 30 days out
    expect(ca).not.toHaveProperty("cookieLinkedAt");
    expect(ca).not.toHaveProperty("cookieExpiresAt");
  });

  it("never QUERIES a secret column — the connectedAccounts select requests no ciphertext/proxy/fingerprint field", async () => {
    await GET(req(), params());
    const select = lastFindFirstArgs.include?.connectedAccounts?.select;
    expect(select).toBeTruthy();
    // The route legitimately selects the cookie timestamps + needsReauthAt to
    // DERIVE status, so only the SECRET subset (the SELECT list) must be absent
    // from the query — NOT the full response superset.
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS) {
      expect(select![key]).toBeUndefined();
    }
    expect(select!.id).toBe(true);
    expect(select!.platform).toBe(true);
    expect(select!.username).toBe(true);
  });
});
