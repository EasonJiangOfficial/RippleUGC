/**
 * lib/editor/__tests__/mint-open-ultra-for-creator.test.ts — the per-creator
 * RAW-arrival mint. Proves it is SCOPED to the one creator (never a global
 * sweep), mints one task per open row, and — crucially — counts only rows that
 * were actually CREATED, so an idempotent re-poll (mintEditTask P2002 no-op)
 * adds nothing. Also proves it does NOT emit the mint's org ping (the RAW
 * footage-signal owns notification).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({ rows: [] as Row[] }));
const h = vi.hoisted(() => ({
  // Typed to match the real MintResult (`editTaskId: string | null`) so a
  // mockImplementation modeling the P2002 no-op (`created: false, editTaskId:
  // null`) type-checks — the literal-typed inference here was too narrow.
  mintEditTask: vi.fn(
    async (_id: string): Promise<{ created: boolean; editTaskId: string | null }> => ({
      created: true,
      editTaskId: "et",
    }),
  ),
  createNotification: vi.fn(async (_i: Row) => ({ ok: true })),
}));

const prismaMock = vi.hoisted(() => ({
  scheduledPost: {
    findMany: vi.fn(async ({ where }: { where: Row }) => {
      // Record the where so the scoping assertion can read it back.
      prismaMock.__lastWhere = where;
      return store.rows.map((r) => ({ id: r.id }));
    }),
  },
  __lastWhere: {} as Row,
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/editor/pool", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, mintEditTask: (...a: unknown[]) => h.mintEditTask(a[0] as string) };
});
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => h.createNotification(a[0] as Row),
}));

import { mintOpenUltraRowsForCreator } from "@/lib/editor/pool-mint";
import { MANAGED_CREATOR_WHERE } from "@/lib/va/managed-creator";

beforeEach(() => {
  store.rows.length = 0;
  vi.clearAllMocks();
  h.mintEditTask.mockResolvedValue({ created: true, editTaskId: "et" });
});

describe("mintOpenUltraRowsForCreator", () => {
  it("is SCOPED to the given creator and keys on the roster open-row predicate", async () => {
    store.rows.push({ id: "sp-1" });
    await mintOpenUltraRowsForCreator("creator-42");

    const where = prismaMock.__lastWhere;
    expect(where.userId).toBe("creator-42");
    expect(where.videoId).toBeNull();
    expect(where.creativePhase).toBe("NOT_STARTED");
    expect(where.ultraScriptDroppedAt).toEqual({ not: null });
    expect(where.editTask).toEqual({ is: null });
    // MEMBERSHIP, not plan (spec Q17 deleted ULTRA). This is a staff
    // script-drop row, so its creator is on the roster by construction.
    expect(where.user).toEqual(MANAGED_CREATOR_WHERE);
  });

  it("mints one task per open row and counts ONLY created ones (P2002 no-op excluded)", async () => {
    store.rows.push({ id: "sp-1" }, { id: "sp-2" }, { id: "sp-3" });
    // Middle row is an idempotent re-poll collision → created:false.
    h.mintEditTask.mockImplementation(async (id: string) =>
      id === "sp-2"
        ? { created: false, editTaskId: null }
        : { created: true, editTaskId: "et" },
    );

    const summary = await mintOpenUltraRowsForCreator("creator-1");

    expect(h.mintEditTask).toHaveBeenCalledTimes(3);
    expect(summary.minted).toBe(2); // sp-1 + sp-3, NOT the P2002 sp-2
  });

  it("no open rows → mints nothing, returns 0", async () => {
    const summary = await mintOpenUltraRowsForCreator("creator-1");
    expect(h.mintEditTask).not.toHaveBeenCalled();
    expect(summary.minted).toBe(0);
  });

  it("does NOT emit the mint's per-row org ping (the footage-signal owns notify)", async () => {
    store.rows.push({ id: "sp-1" });
    await mintOpenUltraRowsForCreator("creator-1");
    expect(h.createNotification).not.toHaveBeenCalled();
  });
});
