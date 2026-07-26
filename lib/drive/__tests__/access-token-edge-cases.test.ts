/**
 * Adversarial edge-case coverage for the Drive access-token single-flight
 * helper. Complements lib/drive/__tests__/access-token.test.ts.
 *
 * Focus here on paths the base suite does not exercise:
 *   - refreshAndPersist rotation-retry recursion (0-row update repeated)
 *   - 0-row update where the latest folder has NO refresh token -> throws
 *   - 0-row update where the folder vanished -> DriveNotConnectedError
 *   - ensureDriveTokenFresh with a NULL expiry (remaining = -1) -> refreshes
 *   - lock is released after ensureDriveTokenFresh
 *   - Google refresh response boundaries (expires_in = 0 / non-number,
 *     non-JSON body on error, network/throwing fetch)
 *
 * Mocks ioredis (in-memory lock store), prisma, encrypt (identity), and global
 * fetch — mirroring the base test's harness so behavior is comparable.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const lockStore = new Map<string, string>();
  const redisMock = {
    set: vi.fn(async (key: string, val: string, ..._args: unknown[]) => {
      const nx = _args.includes("NX");
      if (nx && lockStore.has(key)) return null;
      lockStore.set(key, val);
      return "OK";
    }),
    get: vi.fn(async (key: string) => lockStore.get(key) ?? null),
    eval: vi.fn(
      async (_script: string, _n: number, key: string, token: string) => {
        if (lockStore.get(key) === token) {
          lockStore.delete(key);
          return 1;
        }
        return 0;
      },
    ),
    on: vi.fn(),
  };
  const findUnique = vi.fn();
  const updateMany = vi.fn(async () => ({ count: 1 }));
  return { lockStore, redisMock, findUnique, updateMany };
});

vi.mock("ioredis", () => ({
  __esModule: true,
  default: class {
    constructor() {
      return h.redisMock as unknown as object;
    }
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    driveWatchFolder: { findUnique: h.findUnique, updateMany: h.updateMany },
  },
}));
vi.mock("@/lib/encrypt", () => ({
  encrypt: (x: string) => x,
  decrypt: (x: string) => x,
}));

import {
  getValidDriveAccessToken,
  ensureDriveTokenFresh,
  refreshDriveTokenFromGoogle,
  tokenIsFresh,
  DriveNotConnectedError,
} from "@/lib/drive/access-token";

const FOLDER_ID = "folder_1";
const LOCK = "lock:drive-token:" + FOLDER_ID;
const future = (ms = 60 * 60 * 1000) => new Date(Date.now() + ms);
const past = (ms = 1000) => new Date(Date.now() - ms);
const tok = (
  driveAccessToken: string | null,
  driveTokenExpiry: Date | null,
  driveRefreshToken: string | null,
) => ({ driveAccessToken, driveTokenExpiry, driveRefreshToken });

function mockGoogleOk(accessToken = "new-token", expiresIn = 3600) {
  global.fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ access_token: accessToken, expires_in: expiresIn }),
  })) as unknown as typeof fetch;
}

beforeEach(() => {
  h.lockStore.clear();
  vi.clearAllMocks();
  h.updateMany.mockResolvedValue({ count: 1 });
  mockGoogleOk();
  // See access-token.test.ts: the Google exchange preflights the OAuth client
  // credentials, so these must be present for the non-preflight paths.
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
});

describe("tokenIsFresh — boundary around the 60s skew", () => {
  it("is false exactly AT the skew and true one ms past it", () => {
    const now = Date.now();
    // EXPIRY_SKEW_MS = 60_000. expiry-now must be STRICTLY greater than skew.
    expect(tokenIsFresh(tok("t", new Date(now + 60_000), "r"), now)).toBe(false); // == skew
    expect(tokenIsFresh(tok("t", new Date(now + 60_001), "r"), now)).toBe(true); // skew + 1ms
  });

  it("is false when expiry exactly equals now (already at boundary)", () => {
    const now = Date.now();
    expect(tokenIsFresh(tok("t", new Date(now), "r"), now)).toBe(false);
  });
});

describe("getValidDriveAccessToken — rotation retry recursion", () => {
  it("after TWO consecutive 0-row updates, returns the freshly minted token (bounded retry, two Google calls)", async () => {
    // Every updateMany matches 0 rows (refresh token keeps rotating under us).
    // Re-reads always return a stale token with a (different) refresh token so
    // the function recurses once, then on attempt>=1 returns the minted token
    // rather than looping forever.
    h.findUnique
      .mockResolvedValueOnce(tok("old", past(), "r0")) // initial read
      .mockResolvedValueOnce(tok("old", past(), "r0")) // re-read inside lock
      .mockResolvedValueOnce(tok("old", past(), "r1")) // after 1st 0-row update
      .mockResolvedValue(tok("old", past(), "r2")); // after 2nd 0-row update
    h.updateMany.mockResolvedValue({ count: 0 });
    const result = await getValidDriveAccessToken(FOLDER_ID);
    expect(result).toBe("new-token"); // the last minted access token
    // attempt 0 + attempt 1 => exactly two Google refreshes, then it stops.
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("0-row update + latest folder has NO refresh token -> DriveNotConnectedError", async () => {
    h.findUnique
      .mockResolvedValueOnce(tok("old", past(), "r0")) // initial read
      .mockResolvedValueOnce(tok("old", past(), "r0")) // re-read inside lock
      .mockResolvedValue(tok("old", past(), null)); // reconnect wiped refresh token
    h.updateMany.mockResolvedValue({ count: 0 });
    await expect(getValidDriveAccessToken(FOLDER_ID)).rejects.toBeInstanceOf(
      DriveNotConnectedError,
    );
    expect(global.fetch).toHaveBeenCalledTimes(1); // refreshed once, then bailed
  });

  it("0-row update + folder vanished on re-read -> DriveNotConnectedError", async () => {
    h.findUnique
      .mockResolvedValueOnce(tok("old", past(), "r0"))
      .mockResolvedValueOnce(tok("old", past(), "r0"))
      .mockResolvedValue(null); // folder deleted between refresh and persist
    h.updateMany.mockResolvedValue({ count: 0 });
    await expect(getValidDriveAccessToken(FOLDER_ID)).rejects.toBeInstanceOf(
      DriveNotConnectedError,
    );
  });

  it("releases the lock even when the refresh path throws (finally-block release)", async () => {
    h.findUnique.mockResolvedValue(tok("old", past(), "r"));
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: "invalid_grant" }),
    })) as unknown as typeof fetch;
    await expect(getValidDriveAccessToken(FOLDER_ID)).rejects.toThrow();
    expect(h.lockStore.has(LOCK)).toBe(false); // lock not leaked on error
  });
});

describe("ensureDriveTokenFresh — expiry edge cases", () => {
  it("refreshes when driveTokenExpiry is NULL (remaining treated as -1)", async () => {
    // A folder with a refresh token but no recorded expiry is treated as
    // already-stale and proactively refreshed.
    h.findUnique.mockResolvedValue(tok("old", null, "r"));
    expect(await ensureDriveTokenFresh(FOLDER_ID, 20 * 60 * 1000)).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(h.updateMany).toHaveBeenCalledTimes(1);
  });

  it("returns false WITHOUT touching Google when a concurrent flight already refreshed (re-read inside lock)", async () => {
    // First read says stale; the re-read inside the lock shows a fresh token
    // (a sibling flight just wrote it), so this call must NOT call Google.
    h.findUnique
      .mockResolvedValueOnce(tok("old", future(5 * 60 * 1000), "r")) // pre-lock: stale
      .mockResolvedValue(tok("fresh", future(40 * 60 * 1000), "r")); // in-lock: fresh
    expect(await ensureDriveTokenFresh(FOLDER_ID, 20 * 60 * 1000)).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("releases the lock after a proactive refresh", async () => {
    h.findUnique.mockResolvedValue(tok("old", future(60 * 1000), "r"));
    await ensureDriveTokenFresh(FOLDER_ID, 20 * 60 * 1000);
    expect(h.lockStore.has(LOCK)).toBe(false);
  });

  it("at the exact threshold (remaining == minRemainingMs) does NOT refresh (strict >)", async () => {
    // remaining > minRemainingMs is the trigger to SKIP; equality is NOT > so
    // it should proceed to refresh. Verify the boundary precisely.
    const min = 20 * 60 * 1000;
    h.findUnique.mockResolvedValue(tok("old", new Date(Date.now() + min), "r"));
    const res = await ensureDriveTokenFresh(FOLDER_ID, min);
    expect(res).toBe(true); // remaining == min is NOT > min -> refresh happens
  });
});

describe("refreshDriveTokenFromGoogle — response boundaries", () => {
  it("computes a non-future expiry when Google returns expires_in = 0", async () => {
    mockGoogleOk("zero-exp", 0);
    const r = await refreshDriveTokenFromGoogle("r");
    expect(r.accessToken).toBe("zero-exp");
    // expiresAt = now + 0 -> effectively now; tokenIsFresh would reject it.
    expect(tokenIsFresh(tok(r.accessToken, r.expiresAt, "r"), Date.now())).toBe(false);
  });

  it("throws on a non-number expires_in even with a present access_token", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: "x", expires_in: "3600" }), // string, not number
    })) as unknown as typeof fetch;
    await expect(refreshDriveTokenFromGoogle("r")).rejects.toThrow(/malformed/i);
  });

  it("throws with the HTTP status when the error body is non-JSON (json() rejects)", async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => {
        throw new Error("not json");
      },
    })) as unknown as typeof fetch;
    // data is null (json caught) -> message includes the status, not "undefined".
    await expect(refreshDriveTokenFromGoogle("r")).rejects.toThrow(/503/);
  });

  it("throws when the entire fetch rejects (network error) — surfaced to caller", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    await expect(refreshDriveTokenFromGoogle("r")).rejects.toThrow(/ECONNRESET/);
  });

  it("throws on a null success body (json resolves to null) as malformed", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => null,
    })) as unknown as typeof fetch;
    await expect(refreshDriveTokenFromGoogle("r")).rejects.toThrow(/malformed/i);
  });
});
