/**
 * PATCH /api/campaigns/[id] — connectedAccount credential sentinel.
 *
 * The rename/recolor response serializes the campaign's `connectedAccounts`
 * (mirrored into client campaign state). A bare `include: { connectedAccounts:
 * { where: { disconnectedAt: null } } }` shipped EVERY ConnectedAccount column
 * into this browser-facing response — the AES-256-GCM ciphertexts (accessToken,
 * refreshToken, pageAccessToken, browserCookies), the residential proxyUrl, the
 * anti-detection fingerprintSeed, and the raw cookie / re-auth lifecycle
 * timestamps — a cross-tenant account-takeover primitive. The route now narrows
 * to an explicit response-safe projection (no secret / raw-timestamp column is
 * even queried).
 *
 * The prisma mock HONORS the connectedAccounts `select` (projects a full row
 * down to exactly the requested fields, and returns the FULL row for a bare /
 * where-only include with no select). So this sentinel fails RED on a
 * regression: drop the select → every forbidden field reappears in the
 * serialized body (and the select-shape assertion loses its narrow select).
 *
 * The forbidden-field lists are IMPORTED from the shared single source of truth
 * (lib/connected-account/forbidden-response-fields.ts) so this sentinel and the
 * post-detail sentinel can never drift apart.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { PATCH } from "@/app/api/campaigns/[id]/route";
import {
  CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS,
  CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
} from "@/lib/connected-account/forbidden-response-fields";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

/** Every credential/secret + raw cookie/re-auth lifecycle column that must NEVER
 *  be SERIALIZED to the client. Sourced from the ONE shared list. */
const CREDENTIAL_KEYS = CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS;

const CAMPAIGN = {
  id: CAMPAIGN_ID,
  userId: USER_ID,
  brandId: null,
  name: "My campaign",
  paymentPerVideo: new Prisma.Decimal(25),
  cpmRate: null,
};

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
  tokenExpiresAt: new Date("2026-08-01T00:00:00Z"),
  autoWarmup: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  disconnectedAt: null,
  // Non-null seeds so a response-body sentinel PROVES each field is stripped
  // (an absent-vs-null value would pass trivially).
  needsReauthAt: new Date("2026-07-01T00:00:00Z"),
  // ── secrets that must never be selected, let alone serialized ──
  accessToken: "ENC_ACCESS_TOKEN_ciphertext",
  refreshToken: "ENC_REFRESH_TOKEN_ciphertext",
  pageAccessToken: "ENC_PAGE_ACCESS_ciphertext",
  browserCookies: "ENC_BROWSER_COOKIES_json",
  proxyUrl: "http://user:secretpass@proxy.example:8080",
  fingerprintSeed: "fp-seed-uuid-secret",
  // ── raw cookie lifecycle metadata: must be stripped from any body ──
  cookieLinkedAt: new Date("2026-01-01T00:00:00Z"),
  cookieExpiresAt: new Date("2026-04-01T00:00:00Z"),
};

/** Project the full row down to the requested select — Prisma's `select`
 *  semantics. A bare / where-only include (no select) leaks the whole row. */
function projectConnectedAccount(caNode: unknown): Record<string, unknown> {
  const select = (caNode as { select?: Record<string, unknown> })?.select;
  if (!select) return { ...FULL_CONNECTED_ACCOUNT };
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

interface UpdateArgs {
  include?: { connectedAccounts?: { where?: unknown; select?: Record<string, unknown> } };
}
let lastUpdateArgs: UpdateArgs;

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

function patchReq(body: unknown) {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue(CAMPAIGN);
  mocks.prisma.campaign.update.mockImplementation((args: UpdateArgs) => {
    lastUpdateArgs = args;
    const caNode = args?.include?.connectedAccounts;
    return Promise.resolve({
      ...CAMPAIGN,
      name: "Renamed",
      // One fully-populated row to prove the projection strips forbidden fields.
      connectedAccounts: [projectConnectedAccount(caNode)],
    });
  });
});

describe("PATCH /api/campaigns/[id] — connectedAccount credential sentinel", () => {
  it("serializes NONE of the forbidden fields (secrets + raw cookie/reauth timestamps) anywhere in the response", async () => {
    const res = await PATCH(patchReq({ name: "Renamed" }), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    const serialized = JSON.stringify(body);

    for (const key of CREDENTIAL_KEYS) {
      expect(serialized).not.toContain(key);
    }
    // Deep-scan: no forbidden key at ANY nesting depth, not just top level.
    const keys = new Set<string>();
    collectKeys(body, keys);
    for (const key of CREDENTIAL_KEYS) {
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
    const res = await PATCH(patchReq({ name: "Renamed" }), params());
    const body = await res.json();
    const ca = body.connectedAccounts[0];
    expect(ca).toBeTruthy();
    for (const key of CREDENTIAL_KEYS) {
      expect(ca).not.toHaveProperty(key);
    }
  });

  it("never QUERIES a forbidden column — the connectedAccounts select requests no secret/raw-timestamp field", async () => {
    await PATCH(patchReq({ name: "Renamed" }), params());
    const select = lastUpdateArgs.include?.connectedAccounts?.select;
    expect(select).toBeTruthy();
    // PATCH derives NOTHING from the raw timestamps, so the ENTIRE response
    // superset (secrets + raw timestamps) must be absent from the query.
    for (const key of CREDENTIAL_KEYS) {
      expect(select![key]).toBeUndefined();
    }
    // And the secret list specifically (the mandatory contract).
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS) {
      expect(select![key]).toBeUndefined();
    }
  });

  it("still serializes the identity fields the campaign + connect views render", async () => {
    const res = await PATCH(patchReq({ name: "Renamed" }), params());
    const body = await res.json();
    const ca = body.connectedAccounts[0];
    expect(ca.id).toBe("acct-1");
    expect(ca.platform).toBe("INSTAGRAM");
    expect(ca.username).toBe("creator_ig");
    expect(ca.platformUserId).toBe("ig-1");
    expect(ca.provider).toBe("META_DIRECT");
    expect(ca.tokenExpiresAt).toBeDefined();
    // The campaign scalars the client reads survive `include` mode.
    expect(body.id).toBe(CAMPAIGN_ID);
    expect(body.name).toBe("Renamed");
  });
});
