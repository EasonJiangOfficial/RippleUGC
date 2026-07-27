/**
 * Guard test for `resolveInstagramUserId` (lib/scrape/looter2.ts) — a `ref:`
 * placeholder handle must never reach the network. Before this fix,
 * `resolveInstagramUserId` was handed the placeholder AS a username by
 * `scrapeInstagramViaRapidApiWithCutoff`, issuing
 * `/id?username=ref:instagram:<mediaId>` — a call that can never resolve
 * (the number in a `ref:instagram:<n>` handle is the MEDIA pk, not a user
 * id, and there is no id→username endpoint on this provider). Every refresh
 * attempt on an unresolved stub burned a metered RapidAPI call for a
 * guaranteed failure — visible in production as
 * "Looter2 user-id resolution failed: Looter2 /id returned status=false"
 * under every `ref:` row. The fix throws BEFORE the DB cache read and
 * before any network call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.fn();
const prismaFindUnique = vi.fn();
const prismaUpdateMany = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: (...args: unknown[]) => prismaFindUnique(...args),
      updateMany: (...args: unknown[]) => prismaUpdateMany(...args),
    },
  },
}));

vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

beforeEach(() => {
  mockAxiosGet.mockReset();
  prismaFindUnique.mockReset().mockResolvedValue(null);
  prismaUpdateMany.mockReset().mockResolvedValue({ count: 0 });
  process.env.RAPIDAPI_KEY = "test-key";
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("resolveInstagramUserId — placeholder handle guard", () => {
  it("throws for a ref: placeholder handle and issues ZERO HTTP + ZERO DB calls", async () => {
    const { resolveInstagramUserId } = await import("@/lib/scrape/looter2");

    await expect(
      resolveInstagramUserId("ref:instagram:3912269443870259022"),
    ).rejects.toThrow(/unresolved placeholder handle/);

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(prismaFindUnique).not.toHaveBeenCalled();
  });

  it("names the handle and points at the real fix in the error message", async () => {
    const { resolveInstagramUserId } = await import("@/lib/scrape/looter2");

    await expect(
      resolveInstagramUserId("ref:instagram:123"),
    ).rejects.toThrow(/ref:instagram:123.*not a real Instagram username/);
  });

  it("is case-insensitive on the prefix and tolerant of surrounding whitespace, matching isPlaceholderHandle", async () => {
    const { resolveInstagramUserId } = await import("@/lib/scrape/looter2");

    await expect(
      resolveInstagramUserId("  REF:instagram:123  "),
    ).rejects.toThrow(/unresolved placeholder handle/);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("still resolves a normal (non-placeholder) handle — the guard is not over-broad", async () => {
    prismaFindUnique.mockResolvedValue({ id: "c1", igUserId: "787132" });
    const { resolveInstagramUserId } = await import("@/lib/scrape/looter2");

    const id = await resolveInstagramUserId("natgeo");

    expect(id).toBe("787132");
    expect(prismaFindUnique).toHaveBeenCalledTimes(1);
    expect(mockAxiosGet).not.toHaveBeenCalled(); // cache hit, no network needed
  });

  it("still throws the pre-existing empty-handle error for a blank handle (guard order doesn't swallow it)", async () => {
    const { resolveInstagramUserId } = await import("@/lib/scrape/looter2");

    await expect(resolveInstagramUserId("   ")).rejects.toThrow(/empty handle/);
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(prismaFindUnique).not.toHaveBeenCalled();
  });
});
