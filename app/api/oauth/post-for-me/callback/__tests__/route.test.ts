/**
 * Regression test for GET /api/oauth/post-for-me/callback.
 *
 * The callback signals the opener (postMessage + localStorage "oauth_signal")
 * with a platform value. It MUST send the canonical platform slug
 * (instagram / tiktok / youtube) — NOT the provider name "post-for-me".
 *
 * Bug history: it hardcoded "post-for-me", which the opener's
 * normalisePlatform() resolves to null → runConnectPolling() no-ops on its
 * platform guard → the "Connecting account…" spinner hangs forever and the
 * campaign never refetches. This locks the contract so it can't regress.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCampaignFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
  },
}));

const mockParsePfmCallbackParams = vi.fn();
vi.mock("@/lib/oauth-pfm-return", async () => {
  const actual = await vi.importActual<typeof import("@/lib/oauth-pfm-return")>(
    "@/lib/oauth-pfm-return",
  );
  return {
    ...actual,
    parsePfmCallbackParams: (...a: unknown[]) => mockParsePfmCallbackParams(...a),
  };
});

const mockReconcile = vi.fn();
vi.mock("@/lib/providers/pfm-reconcile", () => ({
  reconcilePfmAccounts: (...a: unknown[]) => mockReconcile(...a),
}));

// S4: the callback derives the just-connected identity from this marker when
// the redirect carries no accountIds. Default null → callback stays unscoped
// (today's behaviour), so every pre-existing test is unaffected.
const mockGetPfmLinkedAccount = vi.fn();
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  getPfmLinkedAccount: (...a: unknown[]) => mockGetPfmLinkedAccount(...a),
}));

import { GET } from "@/app/api/oauth/post-for-me/callback/route";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const ORIGINAL_NEXTAUTH_URL = process.env.NEXTAUTH_URL;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_URL = "https://app.example.com";
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockCampaignFindFirst.mockResolvedValue({ id: "c1" });
  mockReconcile.mockResolvedValue({ created: [{ id: "a1", platform: "INSTAGRAM", username: "u" }], updated: [], pfmCount: 1, requestedPlatformPresent: true });
  mockGetPfmLinkedAccount.mockResolvedValue(null);
});

afterEach(() => {
  process.env.NEXTAUTH_URL = ORIGINAL_NEXTAUTH_URL;
});

async function invoke(url?: string): Promise<string> {
  const req = new NextRequest(
    url ?? "https://app.example.com/api/oauth/post-for-me/callback",
  );
  const res = await GET(req);
  return await res.text();
}

describe("post-for-me/callback platform signal", () => {
  it.each([
    ["INSTAGRAM", "instagram"],
    ["TIKTOK", "tiktok"],
    ["YOUTUBE", "youtube"],
    ["FACEBOOK", "facebook"],
  ])("signals the canonical slug for %s (not 'post-for-me')", async (cookiePlatform, slug) => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: cookiePlatform,
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
    const body = await invoke();
    // The opener payload must carry the resolvable slug…
    expect(body).toContain(`"platform":"${slug}"`);
    // …and never the provider name (which normalisePlatform() rejects).
    expect(body).not.toContain('"platform":"post-for-me"');
  });

  it("signals success=true on the happy path", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
    const body = await invoke();
    expect(body).toContain('"success":true');
  });

  it("does NOT emit a boundElsewhere key when the reconcile reports none (byte-shape unchanged)", async () => {
    // The reconcile mock returns no boundElsewhere (the default). The signal
    // must stay byte-compatible with the pre-change shape — no stray key.
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
    const body = await invoke();
    expect(body).not.toContain("boundElsewhere");
    expect(body).not.toContain("be_reason");
  });
});

describe("post-for-me/callback bound-elsewhere threading (Finding 1)", () => {
  beforeEach(() => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
  });

  it("MUTATION SMOKE (a): threads a slot_occupied outcome onto BOTH the postMessage payload and the redirect URL", async () => {
    // The one-shot slot_occupied outcome (the row was orphaned server-side, so
    // the client poll can't re-derive it) MUST ride the completion signal. If
    // the route stops passing result.boundElsewhere to popupCloseOrRedirect,
    // every assertion here goes RED.
    mockReconcile.mockResolvedValue({
      created: [],
      updated: [{ id: "a1", platform: "INSTAGRAM", username: "u" }],
      pfmCount: 1,
      requestedPlatformPresent: true,
      boundElsewhere: [
        {
          platform: "INSTAGRAM",
          campaignId: "c1",
          campaignName: "Growth Push",
          reason: "slot_occupied",
        },
      ],
    });
    const body = await invoke();
    // postMessage/localStorage structured payload carries the outcome…
    expect(body).toContain('"reason":"slot_occupied"');
    expect(body).toContain('"campaignId":"c1"');
    expect(body).toContain("Growth Push");
    // …and the mobile full-page-redirect fallback carries the allow-listed
    // query params (the only channel with no opener to postMessage).
    expect(body).toContain("be_reason=slot_occupied");
    expect(body).toContain("be_platform=INSTAGRAM");
  });

  it("carries a case-(c) bound_elsewhere outcome too (idempotent case, still threaded)", async () => {
    mockReconcile.mockResolvedValue({
      created: [],
      updated: [{ id: "a1", platform: "INSTAGRAM", username: "u" }],
      pfmCount: 1,
      requestedPlatformPresent: true,
      boundElsewhere: [
        {
          platform: "INSTAGRAM",
          campaignId: "other-camp",
          campaignName: "Other Campaign",
        },
      ],
    });
    const body = await invoke();
    expect(body).toContain('"reason":"bound_elsewhere"');
    expect(body).toContain("be_reason=bound_elsewhere");
  });
});

/* ------------------------------------------------------------------ *
 * P2-2 — failure branches must route to the validated returnUrlBase, not a
 * hardcoded /accounts. A same-tab (mobile / popup-blocked) join-wizard connect
 * that fails otherwise gets EJECTED to /accounts, losing the persisted wizard
 * exactly when the creator needs to retry. The error code is preserved so the
 * wizard can render the failure inline.
 * ------------------------------------------------------------------ */
describe("post-for-me/callback P2-2 — failures route to returnUrlBase", () => {
  const WIZARD_RETURN = "/campaigns/join?master=m1";

  it("explicit PFM failure returns to the WIZARD (with error), not /accounts", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: null,
      returnUrlBase: WIZARD_RETURN,
      providerAccountIds: [],
      isExplicitFailure: true,
      providerError: "access_denied",
    });
    const body = await invoke();
    expect(body).toContain(
      "https://app.example.com/campaigns/join?master=m1&error=post_for_me_failed",
    );
    expect(body).not.toContain(`${ACCOUNTS_SURFACE_PATH}&error=`);
  });

  it("wrong-platform failure returns to the WIZARD (with error), not /accounts", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: null,
      returnUrlBase: WIZARD_RETURN,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
    // Clicked Instagram, PFM linked no instagram account → wrong_platform.
    mockReconcile.mockResolvedValue({
      created: [{ id: "yt1", platform: "YOUTUBE", username: "y" }],
      updated: [],
      pfmCount: 1,
      requestedPlatformPresent: false,
    });
    const body = await invoke();
    expect(body).toContain(
      "https://app.example.com/campaigns/join?master=m1&error=wrong_platform",
    );
    expect(body).toContain('"success":false');
    expect(body).not.toContain(`${ACCOUNTS_SURFACE_PATH}&error=`);
  });

  it("BACKWARD-COMPAT: with the default /accounts base, failures still land on /accounts?error", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: null,
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: true,
      providerError: null,
    });
    const body = await invoke();
    expect(body).toContain(
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&error=post_for_me_failed`,
    );
  });
});

/* ------------------------------------------------------------------ *
 * S4 — Quickstart bound-elsewhere gap: derive per-account scope server-side.
 *
 * PFM Quickstart redirects carry NO accountIds, so the reconcile ran unscoped
 * → reconnectIdentityConfirmed false → the #888 fence suppressed case-(c)
 * bound_elsewhere → an account bound to a DIFFERENT campaign spun forever with
 * no card. The callback now recovers the just-connected identity from the
 * webhook-recorded marker (getPfmLinkedAccount, keyed by the AUTHENTICATED
 * userId + platform) and scopes the reconcile to exactly that one account.
 * ------------------------------------------------------------------ */
describe("post-for-me/callback S4 — server-side account-scope derivation", () => {
  function noAccountIds(platform = "INSTAGRAM") {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: platform,
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
  }

  it("scopes the reconcile to EXACTLY the derived id when the marker resolves one", async () => {
    noAccountIds();
    mockGetPfmLinkedAccount.mockResolvedValue("pfm-sa-42");
    await invoke();
    expect(mockGetPfmLinkedAccount).toHaveBeenCalledWith("u1", "INSTAGRAM");
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    expect(mockReconcile.mock.calls[0]?.[0]).toMatchObject({
      userId: "u1",
      providerAccountIds: ["pfm-sa-42"],
    });
  });

  it("case (c) bound_elsewhere now reaches the client for the derived, just-connected account", async () => {
    // With the derived scope, reconcile is free to emit case (c); the callback
    // must thread it onto BOTH the postMessage payload and the be_* params.
    noAccountIds();
    mockGetPfmLinkedAccount.mockResolvedValue("pfm-sa-42");
    mockReconcile.mockResolvedValue({
      created: [],
      updated: [{ id: "a1", platform: "INSTAGRAM", username: "u" }],
      pfmCount: 1,
      requestedPlatformPresent: true,
      boundElsewhere: [
        { platform: "INSTAGRAM", campaignId: "camp-X", campaignName: "Campaign X" },
      ],
    });
    const body = await invoke();
    expect(body).toContain('"reason":"bound_elsewhere"');
    expect(body).toContain("be_reason=bound_elsewhere");
    expect(body).toContain("Campaign X");
  });

  it("NEGATIVE: marker absent → reconcile stays UNSCOPED (no providerAccountIds key), no false case (c)", async () => {
    noAccountIds();
    mockGetPfmLinkedAccount.mockResolvedValue(null);
    await invoke();
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    const arg = mockReconcile.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(arg).not.toHaveProperty("providerAccountIds");
  });

  it("NEGATIVE: a marker for the SAME user is looked up under the ACTUAL platform, never a different one", async () => {
    // Platform A connect must query the marker for platform A only — a TikTok
    // marker can never scope an Instagram reconcile.
    noAccountIds("TIKTOK");
    mockGetPfmLinkedAccount.mockResolvedValue("pfm-tt-7");
    await invoke();
    expect(mockGetPfmLinkedAccount).toHaveBeenCalledWith("u1", "TIKTOK");
    expect(mockGetPfmLinkedAccount).not.toHaveBeenCalledWith("u1", "INSTAGRAM");
    expect(mockReconcile.mock.calls[0]?.[0]).toMatchObject({
      providerAccountIds: ["pfm-tt-7"],
    });
  });

  it("AUTHZ: derivation is keyed by the SESSION user id, so it can never read another user's marker", async () => {
    // The marker lookup takes userId from requireSession (u1), not from any
    // client-supplied value — a forged request can't pivot to user u2.
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    noAccountIds();
    mockGetPfmLinkedAccount.mockResolvedValue("pfm-sa-42");
    await invoke();
    expect(mockGetPfmLinkedAccount).toHaveBeenCalledWith("u1", "INSTAGRAM");
    // Never called with any other user id.
    for (const call of mockGetPfmLinkedAccount.mock.calls) {
      expect(call[0]).toBe("u1");
    }
  });

  it("does NOT derive when PFM already supplied accountIds (explicit ids win, marker untouched)", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: ["explicit-1"],
      isExplicitFailure: false,
      providerError: null,
    });
    await invoke();
    expect(mockGetPfmLinkedAccount).not.toHaveBeenCalled();
    expect(mockReconcile.mock.calls[0]?.[0]).toMatchObject({
      providerAccountIds: ["explicit-1"],
    });
  });
});

/* ------------------------------------------------------------------ *
 * S4 Finding 1 — derived-marker fail-safe.
 *
 * The webhook marker is keyed only by userId+platform (last-writer-wins), so
 * for a multi-account creator it can be STALE — point at a now-removed account,
 * or a DIFFERENT account than the one this callback just walked through OAuth.
 * Scoping the reconcile to a stale marker used to (a) 500 a perfectly-good
 * connect on a false wrong_platform (the marked account is gone → the scope
 * filters the REAL just-connected account out → requestedPlatformPresent goes
 * false), and (b) thread a wrong-account bound_elsewhere. The callback now falls
 * back to today's UNSCOPED reconcile whenever a DERIVED-marker scope loses the
 * requested platform — but ONLY for the derived marker, never for PFM-supplied
 * ids (those keep the authoritative #844 wrong-platform signal).
 * ------------------------------------------------------------------ */
describe("post-for-me/callback S4 Finding 1 — derived-marker fail-safe", () => {
  function noAccountIds(platform = "INSTAGRAM") {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: platform,
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
  }

  it("FAIL-SAFE: a derived marker whose account is absent falls back to an UNSCOPED reconcile instead of erroring", async () => {
    noAccountIds();
    // Marker points at a stale/removed account: the scoped reconcile (and its
    // eventual-consistency retry) find it absent → requestedPlatformPresent
    // false. The unscoped fallback finds the REAL just-connected account.
    mockGetPfmLinkedAccount.mockResolvedValue("stale-gone-id");
    mockReconcile
      .mockResolvedValueOnce({
        created: [],
        updated: [],
        pfmCount: 0,
        requestedPlatformPresent: false,
      })
      .mockResolvedValueOnce({
        created: [],
        updated: [],
        pfmCount: 0,
        requestedPlatformPresent: false,
      })
      .mockResolvedValueOnce({
        created: [{ id: "b1", platform: "INSTAGRAM", username: "b" }],
        updated: [],
        pfmCount: 1,
        requestedPlatformPresent: true,
      });

    const body = await invoke();

    const calls = mockReconcile.mock.calls;
    // The scoped calls DID carry the derived id (proves this is a real
    // fallback, not the marker simply being ignored)…
    expect(calls[0]?.[0]).toMatchObject({ providerAccountIds: ["stale-gone-id"] });
    // …and the LAST call is UNSCOPED (no providerAccountIds key) — the fallback.
    const last = calls[calls.length - 1]?.[0] as Record<string, unknown>;
    expect(last).not.toHaveProperty("providerAccountIds");
    // A good connect completes — never the false wrong_platform error.
    expect(body).toContain('"success":true');
    expect(body).not.toContain("error=wrong_platform");
  });

  it("does NOT fall back for PFM-supplied ids: an explicit-id wrong-platform connect still returns wrong_platform (#844 preserved)", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: ["explicit-yt-id"],
      isExplicitFailure: false,
      providerError: null,
    });
    // Clicked Instagram, a YouTube channel came back → requestedPlatformPresent
    // false. A non-empty result skips the eventual-consistency retry.
    mockReconcile.mockResolvedValue({
      created: [{ id: "yt1", platform: "YOUTUBE", username: "y" }],
      updated: [],
      pfmCount: 1,
      requestedPlatformPresent: false,
    });

    const body = await invoke();

    // The marker was NEVER consulted (explicit ids win)…
    expect(mockGetPfmLinkedAccount).not.toHaveBeenCalled();
    // …and there was NO unscoped fallback — every reconcile call kept the ids.
    for (const call of mockReconcile.mock.calls) {
      expect(call[0]).toMatchObject({ providerAccountIds: ["explicit-yt-id"] });
    }
    // The #844 wrong-platform signal survives.
    expect(body).toContain('"success":false');
    expect(body).toContain("error=wrong_platform");
  });

  it("does NOT fall back when the derived marker correctly names a present account (bound_elsewhere still threads)", async () => {
    noAccountIds();
    mockGetPfmLinkedAccount.mockResolvedValue("pfm-sa-42");
    mockReconcile.mockResolvedValue({
      created: [],
      updated: [{ id: "a1", platform: "INSTAGRAM", username: "u" }],
      pfmCount: 1,
      requestedPlatformPresent: true,
      boundElsewhere: [
        { platform: "INSTAGRAM", campaignId: "camp-X", campaignName: "Campaign X" },
      ],
    });

    const body = await invoke();

    // Exactly one scoped reconcile — no unscoped fallback fired.
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    expect(mockReconcile.mock.calls[0]?.[0]).toMatchObject({
      providerAccountIds: ["pfm-sa-42"],
    });
    // The correctly-scoped bound_elsewhere still reaches the client.
    expect(body).toContain('"reason":"bound_elsewhere"');
    expect(body).toContain("Campaign X");
  });
});

/* ------------------------------------------------------------------ *
 * H1 — callback observability: the isExplicitFailure branch is the ONLY
 * place a "post_for_me_failed" toast originates (verified root cause,
 * 2026-07-20 prod-log investigation). Log the full PFM callback param set +
 * platform + userId so a future instance is diagnosable from Vercel logs
 * alone, and thread a bounded detail slug (never raw upstream text) through
 * the redirect/popup payload so the UI can render specific copy.
 * ------------------------------------------------------------------ */
describe("post-for-me/callback — H1 failure observability + detail slug", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs the FULL PFM callback param set (provider/projectId/accountIds/failedAccountIds/error) + platform + userId", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "FACEBOOK",
      campaignIdRaw: null,
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: ["sa_1", "sa_2"],
      isExplicitFailure: true,
      providerError: "No valid accounts found",
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await invoke(
      "https://app.example.com/api/oauth/post-for-me/callback" +
        "?provider=facebook&projectId=proj_1&failedAccountIds=sa_9" +
        "&error=No%20valid%20accounts%20found&isSuccess=false",
    );

    expect(warnSpy).toHaveBeenCalledWith(
      "[post-for-me/callback] PFM reported OAuth failure",
      expect.objectContaining({
        provider: "facebook",
        projectId: "proj_1",
        accountIds: ["sa_1", "sa_2"],
        failedAccountIds: "sa_9",
        error: "No valid accounts found",
        platform: "FACEBOOK",
        userId: "u1",
      }),
    );
  });

  it("maps 'No valid accounts found' -> detail=no_valid_accounts and threads platform, never the raw upstream text", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "FACEBOOK",
      campaignIdRaw: null,
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: true,
      providerError: "No valid accounts found",
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const body = await invoke();

    expect(body).toContain("detail=no_valid_accounts");
    expect(body).toContain("platform=facebook");
    expect(body).not.toContain("No valid accounts found");
    expect(body).not.toContain("No%20valid%20accounts%20found");
  });

  it("maps 'No code provided' -> detail=cancelled", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: null,
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: true,
      providerError: "No code provided",
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const body = await invoke();

    expect(body).toContain("detail=cancelled");
  });

  it("maps an unrecognized upstream error -> detail=generic (never echoed raw)", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: null,
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: true,
      providerError: "Some unrelated upstream prose",
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const body = await invoke();

    expect(body).toContain("detail=generic");
    expect(body).not.toContain("Some unrelated upstream prose");
  });
});

/* ------------------------------------------------------------------ *
 * H3 secondary — the catch branch (any unhandled exception, e.g. a
 * reconcilePfmAccounts axios throw that survived its bounded retry) used to
 * log ONLY err.message, discarding the upstream status + body that actually
 * explains a 429/5xx. Log both for an axios error; keep the exact prior
 * behavior for a non-axios error.
 * ------------------------------------------------------------------ */
describe("post-for-me/callback — H3 catch-branch axios status+body logging", () => {
  beforeEach(() => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs status + a bounded response body for an axios error (not just err.message)", async () => {
    const axiosErr = Object.assign(
      new Error("Request failed with status code 429"),
      {
        isAxiosError: true,
        response: { status: 429, data: { error: "rate limited" } },
      },
    );
    mockReconcile.mockRejectedValue(axiosErr);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const body = await invoke();

    expect(errorSpy).toHaveBeenCalledWith(
      "[post-for-me/callback] error:",
      expect.objectContaining({
        status: 429,
        body: expect.stringContaining("rate limited"),
      }),
    );
    // Still redirects the user through the existing failure path.
    expect(body).toContain("error=post_for_me_failed");
  });

  it("truncates an oversized response body rather than logging it verbatim", async () => {
    const hugeBody = "x".repeat(5_000);
    const axiosErr = Object.assign(new Error("Request failed"), {
      isAxiosError: true,
      response: { status: 500, data: hugeBody },
    });
    mockReconcile.mockRejectedValue(axiosErr);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await invoke();

    const call = errorSpy.mock.calls.find(
      (c) => c[0] === "[post-for-me/callback] error:",
    );
    const loggedBody = (call?.[1] as { body?: string } | undefined)?.body;
    expect(loggedBody).toBeDefined();
    expect(loggedBody!.length).toBeLessThan(hugeBody.length);
  });

  it("falls back to err.message for a non-axios error (unchanged behavior)", async () => {
    mockReconcile.mockRejectedValue(new Error("boom"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const body = await invoke();

    expect(errorSpy).toHaveBeenCalledWith(
      "[post-for-me/callback] error:",
      "boom",
    );
    expect(body).toContain("error=post_for_me_failed");
  });
});

/* ------------------------------------------------------------------ *
 * Session-absent: this is the single largest silent-failure surface. The PFM
 * callback is the path EVERY non-reviewer takes, and it used to `return error`
 * verbatim — a bare JSON 401 that leaves the tab on `{"error":"Unauthorized"}`
 * ("nothing happens"). It must now degrade gracefully, transport-aware.
 * ------------------------------------------------------------------ */
describe("post-for-me/callback — session absent degrades gracefully (no bare 401)", () => {
  function sessionAbsent() {
    return {
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  function reqWithCookie(cookie: string): NextRequest {
    return new NextRequest(
      "https://app.example.com/api/oauth/post-for-me/callback",
      { headers: { cookie } },
    );
  }

  beforeEach(() => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "camp_9",
      returnUrlBase: ACCOUNTS_SURFACE_PATH,
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("redirect transport → 302 to /auth/notice, resuming the SAME connect (campaignId + transport)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRequireSession.mockResolvedValueOnce(sessionAbsent());
    const res = await GET(reqWithCookie("oauth_transport=redirect"));
    expect(res.status).not.toBe(401);
    expect([302, 303, 307]).toContain(res.status);
    const loc = res.headers.get("location")!;
    // Safe Browsing: an OAuth callback carrying `code`/`state` must not land
    // on a page with a password field. /auth/notice links to /login with the
    // same callbackUrl, so re-auth still resumes this connect.
    expect(loc).toContain("/auth/notice");
    // callbackUrl resumes /api/oauth/instagram with the campaign + transport it
    // carried, not a bare account-level restart.
    const callbackUrl = decodeURIComponent(
      new URL(loc).searchParams.get("callbackUrl") ?? "",
    );
    expect(callbackUrl).toContain("/api/oauth/instagram");
    expect(callbackUrl).toContain("campaignId=camp_9");
    expect(callbackUrl).toContain("transport=redirect");
  });

  it("popup transport → HTML bridge posting session_expired (NOT a bare JSON 401)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRequireSession.mockResolvedValueOnce(sessionAbsent());
    const res = await GET(reqWithCookie("oauth_transport=popup"));
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain("session_expired");
    expect(body).not.toContain('"error":"Unauthorized"');
  });

  it("logs evt=oauth_failure branch=session_absent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRequireSession.mockResolvedValueOnce(sessionAbsent());
    await GET(reqWithCookie("oauth_transport=redirect"));
    const logged = warn.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("oauth_failure");
    expect(logged).toContain("session_absent");
  });
});
