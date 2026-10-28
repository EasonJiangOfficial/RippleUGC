import { afterEach, describe, expect, it, vi } from "vitest";
import { upsertPfmAccount } from "@/lib/providers/pfm-account-write";

const key = { userId: "creator", platform: "YOUTUBE" as const, platformUserId: "UCaaaaaaaaaaaaaaaaaaaaaa" };
const pfm = { ...key, username: "A channel", provider: "POST_FOR_ME", providerAccountId: "pfm-channel", accessToken: "placeholder", refreshToken: null, tokenExpiresAt: null };
const args = { where: { userId_platform_platformUserId: key }, create: pfm, update: { ...pfm, campaignId: "requested-deal", disconnectedAt: null } };
const direct = { ...pfm, provider: "YOUTUBE_DIRECT", accessToken: "direct-token", refreshToken: "direct-refresh", campaignId: "direct-deal", disconnectedAt: null };

function database(initial: object | null, convertAt?: "upsert" | "update" | "read", failAt?: "update") {
  let row: any = initial ? { id: "account", ...initial } : null;
  const convert = () => { row = { id: "account", ...direct }; };
  const connectedAccount = {
    upsert: vi.fn(async ({ create, update }: any) => {
      if (convertAt === "upsert") convert();
      row = row ? { ...row, ...update } : { id: "account", ...create };
      return { ...row };
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      if (convertAt === "update") convert();
      if (failAt === "update") throw new Error("interrupted");
      if (!row || row.provider === where.provider?.not) return { count: 0 };
      row = { ...row, ...data };
      return { count: 1 };
    }),
    findUnique: vi.fn(async () => {
      if (convertAt === "read") convert();
      return row ? { ...row } : null;
    }),
  };
  return { db: { connectedAccount } as any, current: () => row };
}
afterEach(() => vi.unstubAllEnvs());

describe("PFM writes vs direct YouTube conversion", () => {
  it.each(["quota", "all"])("%s: provider conversion before the upsert wins", async (mode) => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", mode);
    const f = database(pfm, "upsert");
    expect(await upsertPfmAccount(args, f.db)).toBeNull();
    expect(f.current()).toMatchObject(direct);
  });
  it.each(["update", "read"] as const)("direct conversion before %s never returns stale PFM work", async (at) => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "all");
    const f = database(pfm, at);
    expect(await upsertPfmAccount(args, f.db)).toBeNull();
    expect(f.current()).toMatchObject(direct);
  });
  it("partial failure after ensuring the row cannot damage direct credentials or links", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "all");
    const f = database(direct, undefined, "update");
    await expect(upsertPfmAccount(args, f.db)).rejects.toThrow("interrupted");
    expect(f.current()).toMatchObject(direct);
  });
  it("retries a partially created PFM row without duplication", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "all");
    const f = database(null);
    await upsertPfmAccount(args, f.db);
    await upsertPfmAccount(args, f.db);
    expect(f.current()).toMatchObject({ id: "account", ...args.update });
  });
  it("off retains the existing PFM rollback", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "off");
    const f = database(direct);
    expect(await upsertPfmAccount(args, f.db)).toMatchObject(args.update);
  });
});
