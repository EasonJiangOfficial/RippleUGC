/**
 * Drive access-token single-flight helper.
 *
 * Mocks ioredis (in-memory lock store), prisma (folder read + conditional
 * updateMany), encrypt (identity so tokens pass through), and global fetch
 * (Google exchange).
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
  // refreshDriveTokenFromGoogle preflights the OAuth client credentials and
  // refuses to POST without them (a missing GOOGLE_CLIENT_ID used to be sent
  // to Google as the literal string "undefined"). Every real deployment has
  // these set; stub them so the happy paths below exercise the Google
  // exchange rather than the preflight. The preflight has its own test.
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
});

describe("tokenIsFresh", () => {
  it("is true only when a token exists and expiry is comfortably ahead", () => {
    const now = Date.now();
    expect(tokenIsFresh(tok("t", future(), "r"), now)).toBe(true);
    expect(tokenIsFresh(tok("t", past(), "r"), now)).toBe(false);
    expect(tokenIsFresh(tok("t", new Date(now + 30_000), "r"), now)).toBe(false); // within 60s skew
    expect(tokenIsFresh(tok(null, future(), "r"), now)).toBe(false);
    expect(tokenIsFresh(tok("t", null, "r"), now)).toBe(false);
  });
});

describe("getValidDriveAccessToken", () => {
  it("returns the stored token without refreshing when it is still fresh", async () => {
    h.findUnique.mockResolvedValue(tok("fresh", future(), "r"));
    expect(await getValidDriveAccessToken(FOLDER_ID)).toBe("fresh");
    expect(global.fetch).not.toHaveBeenCalled();
    expect(h.updateMany).not.toHaveBeenCalled();
  });

  it("refreshes + conditionally persists when the token is expired", async () => {
    h.findUnique.mockResolvedValue(tok("old", past(), "renc"));
    expect(await getValidDriveAccessToken(FOLDER_ID)).toBe("new-token");
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(h.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FOLDER_ID, driveRefreshToken: "renc" },
        data: expect.objectContaining({ driveAccessToken: "new-token" }),
      }),
    );
  });

  it("does not clobber a reconnect: 0-row update re-resolves to the newer token (one Google call)", async () => {
    h.findUnique
      .mockResolvedValueOnce(tok("old", past(), "renc-old")) // initial read
      .mockResolvedValueOnce(tok("old", past(), "renc-old")) // re-read inside lock
      .mockResolvedValue(tok("reconnected", future(), "renc-new")); // re-read after 0-row update
    h.updateMany.mockResolvedValue({ count: 0 }); // refresh token rotated under us
    expect(await getValidDriveAccessToken(FOLDER_ID)).toBe("reconnected");
    expect(global.fetch).toHaveBeenCalledTimes(1); // did NOT loop hammering Google
  });

  it("uses a token another flight wrote between the first read and the lock (no Google call)", async () => {
    h.findUnique
      .mockResolvedValueOnce(tok("old", past(), "renc"))
      .mockResolvedValue(tok("fresh-by-other", future(), "renc"));
    expect(await getValidDriveAccessToken(FOLDER_ID)).toBe("fresh-by-other");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("waits for the lock holder to publish a fresh token, then returns it (no Google call)", async () => {
    h.lockStore.set(LOCK, "held-by-other");
    h.findUnique
      .mockResolvedValueOnce(tok("old", past(), "renc"))
      .mockResolvedValue(tok("leader-token", future(), "renc"));
    expect(
      await getValidDriveAccessToken(FOLDER_ID, { pollMs: 5, maxWaitMs: 100 }),
    ).toBe("leader-token");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("fails open and refreshes itself if the lock holder never publishes", async () => {
    h.lockStore.set(LOCK, "held-by-other");
    h.findUnique.mockResolvedValue(tok("old", past(), "renc"));
    expect(
      await getValidDriveAccessToken(FOLDER_ID, { pollMs: 5, maxWaitMs: 25 }),
    ).toBe("new-token");
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("fails open and refreshes directly when Redis errors on lock acquire", async () => {
    h.findUnique.mockResolvedValue(tok("old", past(), "renc"));
    h.redisMock.set.mockRejectedValueOnce(new Error("redis down"));
    expect(await getValidDriveAccessToken(FOLDER_ID)).toBe("new-token");
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("releases the lock after refreshing (token-checked del)", async () => {
    h.findUnique.mockResolvedValue(tok("old", past(), "renc"));
    await getValidDriveAccessToken(FOLDER_ID);
    expect(h.lockStore.has(LOCK)).toBe(false);
  });

  it("throws DriveNotConnectedError when the folder has no refresh token", async () => {
    h.findUnique.mockResolvedValue(tok("old", past(), null));
    await expect(getValidDriveAccessToken(FOLDER_ID)).rejects.toBeInstanceOf(DriveNotConnectedError);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("throws DriveNotConnectedError when the folder is missing", async () => {
    h.findUnique.mockResolvedValue(null);
    await expect(getValidDriveAccessToken(FOLDER_ID)).rejects.toBeInstanceOf(DriveNotConnectedError);
  });
});

describe("ensureDriveTokenFresh", () => {
  it("refreshes when the token expires within the threshold", async () => {
    h.findUnique.mockResolvedValue(tok("old", future(10 * 60 * 1000), "renc")); // 10 min left
    expect(await ensureDriveTokenFresh(FOLDER_ID, 20 * 60 * 1000)).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(h.updateMany).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when the token is still fresh enough", async () => {
    h.findUnique.mockResolvedValue(tok("good", future(40 * 60 * 1000), "renc")); // 40 min left
    expect(await ensureDriveTokenFresh(FOLDER_ID, 20 * 60 * 1000)).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("skips (returns false) when another flight holds the lock", async () => {
    h.lockStore.set(LOCK, "held-by-other");
    h.findUnique.mockResolvedValue(tok("old", future(5 * 60 * 1000), "renc"));
    expect(await ensureDriveTokenFresh(FOLDER_ID, 20 * 60 * 1000)).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("is a no-op when the folder has no refresh token", async () => {
    h.findUnique.mockResolvedValue(tok("old", past(), null));
    expect(await ensureDriveTokenFresh(FOLDER_ID, 20 * 60 * 1000)).toBe(false);
  });
});

describe("refreshDriveTokenFromGoogle", () => {
  it("returns the access token + computed expiry on success", async () => {
    mockGoogleOk("g-token", 3600);
    const r = await refreshDriveTokenFromGoogle("renc");
    expect(r.accessToken).toBe("g-token");
    expect(r.expiresAt.getTime()).toBeGreaterThan(Date.now() + 3000 * 1000);
  });

  it("throws when Google returns a non-2xx", async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "invalid_grant", error_description: "bad" }),
    })) as unknown as typeof fetch;
    await expect(refreshDriveTokenFromGoogle("renc")).rejects.toThrow(/invalid_grant|refresh failed/i);
  });

  it("throws on a malformed 2xx body (missing access_token)", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ expires_in: 3600 }), // no access_token
    })) as unknown as typeof fetch;
    await expect(refreshDriveTokenFromGoogle("renc")).rejects.toThrow(/malformed/i);
  });
});
