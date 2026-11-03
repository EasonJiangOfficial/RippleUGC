/**
 * POST /api/campaigns — connectedAccount credential sentinel.
 *
 * The create response serializes the new campaign's `connectedAccounts`. A bare
 * `include: { connectedAccounts: true }` shipped EVERY ConnectedAccount column
 * (the AES-256-GCM ciphertexts accessToken / refreshToken / pageAccessToken /
 * browserCookies, the residential proxyUrl, the anti-detection fingerprintSeed,
 * and the raw cookie / re-auth lifecycle timestamps) into this browser-facing
 * response — the same latent token-leak footgun the campaign GET/PATCH +
 * post-detail sentinels close. A freshly created campaign has zero linked
 * accounts, so today the array is empty, but the bare include violates the
 * forbidden-response-fields contract. The route now narrows to the response-safe
 * projection the GET handler uses (id / platform / username / tokenExpiresAt /
 * provider).
 *
 * The prisma mock HONORS the connectedAccounts `select` (projects a full row
 * down to exactly the requested fields, and returns the FULL row for a bare
 * `connectedAccounts: true`). So this sentinel fails RED on the regression:
 * revert the select to a bare include → every forbidden field reappears in the
 * serialized body (and the select-shape assertion loses its narrow select).
 *
 * NOTE: the forbidden-field lists are defined LOCALLY here and MIRROR
 * lib/connected-account/forbidden-response-fields.ts, which currently lives ONLY
 * in the unmerged view-as lane (fix/impersonation-viewas-scope) and is NOT on
 * main yet. When that lane lands, replace these two consts with an import from
 * the shared lib so this sentinel and the view-as sentinels share one source of
 * truth.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Mirrors CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS — the AES-256-GCM secret
// columns that must never even be SELECTED into a browser-facing response.
const CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS = [
  "accessToken",
  "refreshToken",
  "pageAccessToken",
  "browserCookies",
  "proxyUrl",
  "fingerprintSeed",
] as const;

// Mirrors CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS — the secrets PLUS the raw
// cookie / re-auth lifecycle timestamps. NONE of these may reach the response.
const CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS = [
  ...CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
  "cookieLinkedAt",
  "cookieExpiresAt",
  "needsReauthAt",
] as const;

const requireSessionMock = vi.fn();
const canCreateCampaignMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const campaignCreateMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => ({ actingUserId: "user-1", error: null }),
}));

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (...a: unknown[]) => canCreateCampaignMock(...a),
  incrementCampaignUsage: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      create: (a: unknown) => campaignCreateMock(a),
    },
    // The cap check, name check and create run in ONE transaction under the
    // creator's deal-cap advisory lock (lib/campaigns/deal-write.ts).
    $executeRaw: vi.fn(),
    $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});

import { POST } from "../route";

const USER_ID = "user-1";

/** A full ConnectedAccount row as Postgres would return it (secrets included). */
const FULL_CONNECTED_ACCOUNT: Record<string, unknown> = {
  id: "acct-1",
  userId: USER_ID,
  platform: "INSTAGRAM",
  platformUserId: "ig-1",
  username: "creator_ig",
  displayName: "Creator IG",
  profilePictureUrl: "https://cdn/pic.jpg",
  provider: "META_DIRECT",
  providerAccountId: null,
  fbPageId: null,
  fbPageName: null,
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
  // ── raw cookie lifecycle metadata: must be stripped from any body ──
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

/** Recursively collect every object key in a JSON tree (deep scan). */
function collectKeys(value: unknown, acc: Set<string>): void {
  if (Array.isArray(value)) {
    for (const v of value) collectKeys(v, acc);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      acc.add(k);
      collectKeys(v, acc);
    }
  }
}

interface CreateArgs {
  include?: { connectedAccounts?: { select?: Record<string, unknown> } };
}
let lastCreateArgs: CreateArgs;

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/campaigns", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  canCreateCampaignMock.mockResolvedValue({ allowed: true });
  campaignFindFirstMock.mockResolvedValue(null); // no name conflict → create proceeds
  campaignCreateMock.mockImplementation((args: CreateArgs) => {
    lastCreateArgs = args;
    const caSelect = args?.include?.connectedAccounts?.select;
    // A real fresh campaign has zero accounts; we seed ONE fully-populated row
    // to prove the projection strips forbidden fields even if accounts existed.
    return Promise.resolve({
      id: "new-camp-1",
      name: "Summer Push",
      color: "#2563eb",
      description: null,
      brandId: null,
      defaultHashtags: null,
      dailyVideos: 1,
      paymentPerVideo: null,
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmMinViews: null,
      connectedAccounts: [projectConnectedAccount(caSelect)],
    });
  });
});

describe("POST /api/campaigns — connectedAccount credential sentinel", () => {
  it("serializes NONE of the forbidden fields (secrets + raw cookie/reauth timestamps) anywhere in the response", async () => {
    const res = await POST(postReq({ name: "Summer Push", color: "#2563eb" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    const serialized = JSON.stringify(body);

    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(serialized).not.toContain(key);
    }
    // Deep-scan: no forbidden key at ANY nesting depth, not just top level.
    const keys = new Set<string>();
    collectKeys(body, keys);
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(keys.has(key)).toBe(false);
    }
    // Belt-and-suspenders: the secret VALUES are absent too.
    expect(serialized).not.toContain("ENC_ACCESS_TOKEN_ciphertext");
    expect(serialized).not.toContain("ENC_REFRESH_TOKEN_ciphertext");
    expect(serialized).not.toContain("ENC_PAGE_ACCESS_ciphertext");
    expect(serialized).not.toContain("ENC_BROWSER_COOKIES_json");
    expect(serialized).not.toContain("secretpass");
    expect(serialized).not.toContain("fp-seed-uuid-secret");
  });

  it("strips every forbidden prop off the serialized connectedAccount object", async () => {
    const res = await POST(postReq({ name: "Summer Push", color: "#2563eb" }));
    const body = await res.json();
    const ca = body.connectedAccounts[0];
    expect(ca).toBeTruthy();
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(ca).not.toHaveProperty(key);
    }
  });

  it("never QUERIES a forbidden column — the connectedAccounts select requests no secret/raw-timestamp field", async () => {
    await POST(postReq({ name: "Summer Push", color: "#2563eb" }));
    const select = lastCreateArgs.include?.connectedAccounts?.select;
    expect(select).toBeTruthy();
    // This verb derives NOTHING from the raw timestamps, so the ENTIRE response
    // superset (secrets + raw timestamps) must be absent from the query — a
    // stricter bar than the GET route, which selects the timestamps to derive
    // status booleans.
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(select![key]).toBeUndefined();
    }
  });

  it("still serializes the identity + campaign fields the UI renders", async () => {
    const res = await POST(postReq({ name: "Summer Push", color: "#2563eb" }));
    const body = await res.json();
    // The connectedAccounts projection keeps the fields a campaign card reads.
    const ca = body.connectedAccounts[0];
    expect(ca.id).toBe("acct-1");
    expect(ca.platform).toBe("INSTAGRAM");
    expect(ca.username).toBe("creator_ig");
    expect(ca.tokenExpiresAt).toBeDefined();
    expect(ca.provider).toBe("META_DIRECT");
    // The Campaign scalars parseWizardCampaign reads survive — `include` mode
    // keeps every scalar column; only the nested relation is narrowed.
    expect(body.id).toBe("new-camp-1");
    expect(body.name).toBe("Summer Push");
    expect(body.color).toBe("#2563eb");
    expect(body).toHaveProperty("paymentPerVideo");
    expect(body).toHaveProperty("dailyVideos");
    expect(body).toHaveProperty("cpmRate");
  });
});
