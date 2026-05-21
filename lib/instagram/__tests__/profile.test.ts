/**
 * Unit tests for lib/instagram/profile.ts
 *
 * Tests fetchInstagramBusinessProfile (Graph API call) and
 * syncProfileForAccount (DB lookup + decrypt + fetch + update).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AxiosResponse } from "axios";

// ── Mock axios ─────────────────────────────────────────────────────────────
const mockAxiosGet = vi.fn();
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      isAxiosError: actual.isAxiosError,
    },
    isAxiosError: actual.isAxiosError,
  };
});

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockFindUnique = vi.fn();
const mockUpdate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      update: (...args: unknown[]) => mockUpdate(...args),
    },
  },
}));

// ── Mock encrypt ───────────────────────────────────────────────────────────
const mockDecrypt = vi.fn((x: string) => x.replace("encrypted:", ""));

vi.mock("@/lib/encrypt", () => ({
  encrypt: (x: string) => `encrypted:${x}`,
  decrypt: (x: string) => mockDecrypt(x),
}));

// Import after mocks are set up
import {
  fetchInstagramBusinessProfile,
  syncProfileForAccount,
} from "@/lib/instagram/profile";

// ── Helpers ────────────────────────────────────────────────────────────────

function makeAxiosResponse<T>(data: T): AxiosResponse<T> {
  return {
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config: { headers: {} as AxiosResponse["config"]["headers"] },
  };
}

function makeAxiosError(status: number, data: unknown = {}): Error {
  const err = new Error("Request failed") as Error & {
    isAxiosError: boolean;
    response: { status: number; data: unknown };
    config: { params: Record<string, string> };
  };
  err.isAxiosError = true;
  err.response = { status, data };
  err.config = { params: {} };
  // Make axios.isAxiosError work by setting the right prototype property
  Object.defineProperty(err, "isAxiosError", { value: true });
  return err;
}

// ─── fetchInstagramBusinessProfile ─────────────────────────────────────────

describe("fetchInstagramBusinessProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("happy path — returns full InstagramProfile", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({
        id: "ig-123",
        username: "testuser",
        name: "Test User",
        biography: "A bio",
        profile_picture_url: "https://example.com/pic.jpg",
        followers_count: 500,
        follows_count: 100,
        media_count: 42,
        website: "https://example.com",
      })
    );

    const result = await fetchInstagramBusinessProfile("ig-123", "token-abc");

    expect(result).toEqual({
      id: "ig-123",
      username: "testuser",
      displayName: "Test User",
      biography: "A bio",
      profilePictureUrl: "https://example.com/pic.jpg",
      followersCount: 500,
      followsCount: 100,
      mediaCount: 42,
      website: "https://example.com",
    });
  });

  it("returns null when API responds with 400", async () => {
    const err = makeAxiosError(400, { error: { message: "Bad request" } });
    mockAxiosGet.mockRejectedValueOnce(err);

    const result = await fetchInstagramBusinessProfile("ig-123", "bad-token");
    expect(result).toBeNull();
  });

  it("returns null when response is missing id", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({ username: "testuser", followers_count: 100 })
    );

    const result = await fetchInstagramBusinessProfile("ig-123", "token-abc");
    expect(result).toBeNull();
  });

  it("returns null when response is missing username", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({ id: "ig-123", followers_count: 100 })
    );

    const result = await fetchInstagramBusinessProfile("ig-123", "token-abc");
    expect(result).toBeNull();
  });

  it("returns null on network timeout", async () => {
    const err = new Error("timeout of 10000ms exceeded");
    mockAxiosGet.mockRejectedValueOnce(err);

    const result = await fetchInstagramBusinessProfile("ig-123", "token-abc");
    expect(result).toBeNull();
  });

  it("returns null for partial fields — present fields are null", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({
        id: "ig-123",
        username: "testuser",
        // name, biography, etc. all missing
      })
    );

    const result = await fetchInstagramBusinessProfile("ig-123", "token-abc");
    expect(result).not.toBeNull();
    expect(result!.displayName).toBeNull();
    expect(result!.biography).toBeNull();
    expect(result!.profilePictureUrl).toBeNull();
    expect(result!.followersCount).toBeNull();
    expect(result!.followsCount).toBeNull();
    expect(result!.mediaCount).toBeNull();
    expect(result!.website).toBeNull();
  });

  it("returns null for followers_count when API returns a string value", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({
        id: "ig-123",
        username: "testuser",
        followers_count: "1234", // string — should be treated as null by asNumber
      })
    );

    const result = await fetchInstagramBusinessProfile("ig-123", "token-abc");
    expect(result).not.toBeNull();
    expect(result!.followersCount).toBeNull();
  });

  it("returns valid numeric fields when counts are proper numbers", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({
        id: "ig-123",
        username: "testuser",
        followers_count: 999,
        follows_count: 50,
        media_count: 7,
      })
    );

    const result = await fetchInstagramBusinessProfile("ig-123", "token-abc");
    expect(result!.followersCount).toBe(999);
    expect(result!.followsCount).toBe(50);
    expect(result!.mediaCount).toBe(7);
  });

  it("passes the access_token and fields as query params", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({ id: "ig-456", username: "user456" })
    );

    await fetchInstagramBusinessProfile("ig-456", "my-access-token");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      expect.stringContaining("ig-456"),
      expect.objectContaining({
        params: expect.objectContaining({
          access_token: "my-access-token",
          fields: expect.stringContaining("followers_count"),
        }),
      })
    );
  });
});

// ─── syncProfileForAccount ─────────────────────────────────────────────────

describe("syncProfileForAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns false when account is not found", async () => {
    mockFindUnique.mockResolvedValueOnce(null);

    const result = await syncProfileForAccount("nonexistent-id");
    expect(result).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("returns false when account has no accessToken", async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: "acc-1",
      platform: "INSTAGRAM",
      platformUserId: "ig-123",
      accessToken: null,
    });

    const result = await syncProfileForAccount("acc-1");
    expect(result).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("returns false when decrypt throws", async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: "acc-1",
      platform: "INSTAGRAM",
      platformUserId: "ig-123",
      accessToken: "corrupted-token",
    });
    mockDecrypt.mockImplementationOnce(() => {
      throw new Error("Decryption failed");
    });

    const result = await syncProfileForAccount("acc-1");
    expect(result).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("returns false when profile fetch returns null", async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: "acc-1",
      platform: "INSTAGRAM",
      platformUserId: "ig-123",
      accessToken: "encrypted:valid-token",
    });
    mockAxiosGet.mockRejectedValueOnce(new Error("API down"));

    const result = await syncProfileForAccount("acc-1");
    expect(result).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("happy path — updates DB with all profile fields and profileSyncedAt", async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: "acc-1",
      platform: "INSTAGRAM",
      platformUserId: "ig-123",
      accessToken: "encrypted:valid-token",
    });
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({
        id: "ig-123",
        username: "synceduser",
        name: "Synced User",
        biography: "Bio here",
        profile_picture_url: "https://example.com/pic.jpg",
        followers_count: 1000,
        follows_count: 200,
        media_count: 55,
        website: "https://synced.com",
      })
    );
    mockUpdate.mockResolvedValueOnce({ id: "acc-1" });

    const result = await syncProfileForAccount("acc-1");

    expect(result).toBe(true);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "acc-1" },
        data: expect.objectContaining({
          displayName: "Synced User",
          profilePictureUrl: "https://example.com/pic.jpg",
          followersCount: 1000,
          followsCount: 200,
          mediaCount: 55,
          biography: "Bio here",
          website: "https://synced.com",
          profileSyncedAt: expect.any(Date),
        }),
      })
    );
  });

  it("decrypts the stored token before passing to API", async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: "acc-1",
      platform: "INSTAGRAM",
      platformUserId: "ig-999",
      accessToken: "encrypted:raw-user-token",
    });
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse({ id: "ig-999", username: "decryptcheck" })
    );
    mockUpdate.mockResolvedValueOnce({ id: "acc-1" });

    await syncProfileForAccount("acc-1");

    // mockDecrypt strips "encrypted:" prefix — so the API should get "raw-user-token"
    expect(mockDecrypt).toHaveBeenCalledWith("encrypted:raw-user-token");
    expect(mockAxiosGet).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        params: expect.objectContaining({
          access_token: "raw-user-token",
        }),
      })
    );
  });
});
