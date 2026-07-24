/**
 * Tests for the admin-override stamp on PLATFORM-sourced (connected-account
 * auto-joined) PublicCreator rows — owner ruling 2026-07-23: "admin can
 * still un-popular an auto row... don't resurrect a row an admin removed."
 *
 * Covers both admin "turn off popular" write paths
 * (removeCreatorFromInspiration — the trash button / checkbox uncheck, and
 * setCreatorPopular({isPopular:false}) — the secondary path) and the
 * symmetric re-include behavior on setCreatorPopular({isPopular:true}).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  creators: new Map<
    string,
    { id: string; source: "ADMIN" | "PLATFORM"; excludedByAdmin: boolean }
  >(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const row = store.creators.get(where.id);
        if (!row) return null;
        if (select) {
          const out: Record<string, unknown> = {};
          for (const k of Object.keys(select)) out[k] = (row as any)[k];
          return out;
        }
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = store.creators.get(where.id)!;
        Object.assign(row, data);
        return { username: "u", platform: "INSTAGRAM", ...row };
      }),
    },
    niche: { findUnique: vi.fn(async () => ({ id: "n1" })) },
  },
}));

import {
  removeCreatorFromInspiration,
  setCreatorPopular,
} from "@/lib/inspiration/popular-creators";

beforeEach(() => {
  store.creators = new Map();
});

describe("removeCreatorFromInspiration — admin override", () => {
  it("stamps excludedByAdmin: true when removing a PLATFORM (auto-sourced) row", async () => {
    store.creators.set("pc-1", { id: "pc-1", source: "PLATFORM", excludedByAdmin: false });

    await removeCreatorFromInspiration({ creatorId: "pc-1" });

    expect(store.creators.get("pc-1")!.excludedByAdmin).toBe(true);
  });

  it("does NOT stamp excludedByAdmin when removing an ADMIN-curated row", async () => {
    store.creators.set("pc-2", { id: "pc-2", source: "ADMIN", excludedByAdmin: false });

    await removeCreatorFromInspiration({ creatorId: "pc-2" });

    expect(store.creators.get("pc-2")!.excludedByAdmin).toBe(false);
  });
});

describe("setCreatorPopular — admin override", () => {
  it("isPopular:false stamps excludedByAdmin on a PLATFORM row (mirrors removeCreatorFromInspiration)", async () => {
    store.creators.set("pc-3", { id: "pc-3", source: "PLATFORM", excludedByAdmin: false });

    await setCreatorPopular({ creatorId: "pc-3", isPopular: false });

    expect(store.creators.get("pc-3")!.excludedByAdmin).toBe(true);
  });

  it("isPopular:true clears a prior exclusion — an explicit admin re-include wins", async () => {
    store.creators.set("pc-4", { id: "pc-4", source: "PLATFORM", excludedByAdmin: true });

    await setCreatorPopular({
      creatorId: "pc-4",
      isPopular: true,
      popularNicheId: "n1",
    });

    expect(store.creators.get("pc-4")!.excludedByAdmin).toBe(false);
  });
});
