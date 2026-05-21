/**
 * Tests for migrateLinksAfterReconnect — moving UnifiedVideoLinks from a
 * disconnected account's old PlatformPosts to the freshly-synced posts of
 * a reconnected account, then cleaning up groups left empty.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface OldLink {
  id: string;
  unifiedVideoId: string;
  manualOverride: boolean;
}
interface OldPost {
  id: string;
  platformPostId: string;
  link: OldLink;
}
interface NewPost {
  id: string;
  platformPostId: string;
}

const store = vi.hoisted(() => ({
  userId: "user-1",
  newAccountId: "acc-new",
  newPosts: [] as NewPost[],
  oldPosts: [] as OldPost[],
  deletedLinkIds: [] as string[],
  createdLinks: [] as { unifiedVideoId: string; platformPostId: string; manualOverride: boolean }[],
  emptyGroups: [] as string[],
  deletedGroups: [] as string[],
  transactionThrowsFor: null as string | null,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    platformPost: {
      findMany: async ({ where }: any) => {
        // Query 1: new posts of the reconnected account with no link.
        if (where.connectedAccountId === store.newAccountId) {
          return store.newPosts.map((p) => ({
            id: p.id,
            platformPostId: p.platformPostId,
          }));
        }
        // Query 2: old linked posts of disconnected accounts sharing ids.
        return store.oldPosts
          .filter((p) => where.platformPostId.in.includes(p.platformPostId))
          .map((p) => ({
            id: p.id,
            platformPostId: p.platformPostId,
            unifiedVideoLink: {
              id: p.link.id,
              unifiedVideoId: p.link.unifiedVideoId,
              manualOverride: p.link.manualOverride,
            },
          }));
      },
    },
    unifiedVideoLink: {
      delete: async ({ where }: any) => {
        store.deletedLinkIds.push(where.id);
        return {};
      },
      create: async ({ data }: any) => {
        store.createdLinks.push({
          unifiedVideoId: data.unifiedVideoId,
          platformPostId: data.platformPostId,
          manualOverride: data.manualOverride,
        });
        return {};
      },
    },
    unifiedVideo: {
      findMany: async () => store.emptyGroups.map((id) => ({ id })),
      deleteMany: async ({ where }: any) => {
        store.deletedGroups.push(...where.id.in);
        return { count: where.id.in.length };
      },
    },
    $transaction: async (ops: Promise<unknown>[]) => {
      if (store.transactionThrowsFor) {
        const msg = store.transactionThrowsFor;
        store.transactionThrowsFor = null;
        throw new Error(msg);
      }
      return Promise.all(ops);
    },
  };
  return { prisma };
});

import { migrateLinksAfterReconnect } from "@/lib/matching/migrate-links";

function resetStore() {
  store.newPosts = [];
  store.oldPosts = [];
  store.deletedLinkIds = [];
  store.createdLinks = [];
  store.emptyGroups = [];
  store.deletedGroups = [];
  store.transactionThrowsFor = null;
}

beforeEach(resetStore);

describe("migrateLinksAfterReconnect", () => {
  it("no-ops when the reconnected account has no new posts", async () => {
    const result = await migrateLinksAfterReconnect(
      store.userId,
      store.newAccountId,
    );
    expect(result).toEqual({ migrated: 0, cleaned: 0 });
  });

  it("no-ops when no old linked post shares a platformPostId", async () => {
    store.newPosts = [{ id: "new-1", platformPostId: "media-1" }];
    store.oldPosts = []; // nothing to migrate from
    const result = await migrateLinksAfterReconnect(
      store.userId,
      store.newAccountId,
    );
    expect(result).toEqual({ migrated: 0, cleaned: 0 });
  });

  it("migrates a link from the old post to the matching new post", async () => {
    store.newPosts = [{ id: "new-1", platformPostId: "media-1" }];
    store.oldPosts = [
      {
        id: "old-1",
        platformPostId: "media-1",
        link: { id: "link-old", unifiedVideoId: "uv-1", manualOverride: false },
      },
    ];

    const result = await migrateLinksAfterReconnect(
      store.userId,
      store.newAccountId,
    );

    expect(result.migrated).toBe(1);
    expect(store.deletedLinkIds).toEqual(["link-old"]);
    expect(store.createdLinks).toEqual([
      { unifiedVideoId: "uv-1", platformPostId: "new-1", manualOverride: false },
    ]);
  });

  it("preserves the manualOverride flag when migrating a manual match", async () => {
    store.newPosts = [{ id: "new-1", platformPostId: "media-1" }];
    store.oldPosts = [
      {
        id: "old-1",
        platformPostId: "media-1",
        link: { id: "link-old", unifiedVideoId: "uv-1", manualOverride: true },
      },
    ];

    await migrateLinksAfterReconnect(store.userId, store.newAccountId);
    expect(store.createdLinks[0].manualOverride).toBe(true);
  });

  it("cleans up UnifiedVideo groups left empty after migration", async () => {
    store.newPosts = [{ id: "new-1", platformPostId: "media-1" }];
    store.oldPosts = [
      {
        id: "old-1",
        platformPostId: "media-1",
        link: { id: "link-old", unifiedVideoId: "uv-1", manualOverride: false },
      },
    ];
    store.emptyGroups = ["uv-empty"];

    const result = await migrateLinksAfterReconnect(
      store.userId,
      store.newAccountId,
    );
    expect(result.cleaned).toBe(1);
    expect(store.deletedGroups).toEqual(["uv-empty"]);
  });

  it("skips a single failing migration without aborting the rest", async () => {
    store.newPosts = [
      { id: "new-1", platformPostId: "media-1" },
      { id: "new-2", platformPostId: "media-2" },
    ];
    store.oldPosts = [
      {
        id: "old-1",
        platformPostId: "media-1",
        link: { id: "link-1", unifiedVideoId: "uv-1", manualOverride: false },
      },
      {
        id: "old-2",
        platformPostId: "media-2",
        link: { id: "link-2", unifiedVideoId: "uv-2", manualOverride: false },
      },
    ];
    // First transaction throws (e.g. unique-constraint race); second succeeds.
    store.transactionThrowsFor = "unique constraint";

    const result = await migrateLinksAfterReconnect(
      store.userId,
      store.newAccountId,
    );
    // One failed, one succeeded — the function does not blow up.
    expect(result.migrated).toBe(1);
  });

  it("ignores new posts whose platformPostId has no old counterpart", async () => {
    store.newPosts = [
      { id: "new-1", platformPostId: "media-1" },
      { id: "new-2", platformPostId: "media-unmatched" },
    ];
    store.oldPosts = [
      {
        id: "old-1",
        platformPostId: "media-1",
        link: { id: "link-1", unifiedVideoId: "uv-1", manualOverride: false },
      },
    ];

    const result = await migrateLinksAfterReconnect(
      store.userId,
      store.newAccountId,
    );
    expect(result.migrated).toBe(1);
    expect(store.createdLinks.map((l) => l.platformPostId)).toEqual(["new-1"]);
  });
});
