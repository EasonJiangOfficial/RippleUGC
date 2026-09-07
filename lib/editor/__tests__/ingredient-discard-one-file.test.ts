/**
 * `verifyIngredientObjects` — A REFUSAL NAMES ONE FILE, SO IT DELETES ONE FILE.
 *
 * Regression cover for editing-intake-07. Every per-object refusal used to
 * call `discardIngredientObjects(paths, …)` with EVERY key in the bundle, so a
 * creator who added one `.zip` beside nine good clips got a 415 and lost all
 * ten objects. The composer's tray still listed the nine, so the obvious retry
 * ("take the zip out, press send") came back 404 UPLOAD_NOT_FOUND and the
 * whole upload had to be done a second time.
 *
 * Storage is mocked at the BARREL `@/lib/storage`, which is where the module
 * under test imports it from — mocking the definition site would silently
 * escape the mock (the convention in lib/media/safe-url.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const heads = new Map<string, { contentLength: number; contentType: string }>();
const deleted: string[] = [];
const referenced = new Set<string>();

vi.mock("@/lib/storage", () => ({
  headObject: vi.fn(async (p: string) => heads.get(p) ?? null),
  deleteStorageObjects: vi.fn(async (paths: string[]) => {
    deleted.push(...paths);
    for (const p of paths) heads.delete(p);
    return { deleted: paths.length, errors: [] };
  }),
  createSignedUploadUrl: vi.fn(),
  listStorageObjects: vi.fn(async () => []),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // This unit fake models the reference read; real lock ordering is covered
    // by the disposable PostgreSQL submission-replay tests.
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({
      editRequestAsset: {
        findMany: async ({ where }: { where: { storagePath: { in: string[] } } }) =>
          where.storagePath.in.filter(path => referenced.has(path)).map(storagePath => ({ storagePath })),
      },
    }),
  },
}));

import { verifyIngredientObjects } from "@/lib/editor/ingredient-storage";
import { editRequestAssetPrefix } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const key = (n: string) => `${editRequestAssetPrefix(CREATOR)}bundle/${n}`;
const GOOD = ["one.mp4", "two.mp4", "three.mp4"].map(key);
const ZIP = key("archive.zip");
const HUGE = key("huge.mp4");

beforeEach(() => {
  vi.clearAllMocks();
  heads.clear();
  referenced.clear();
  deleted.length = 0;
  for (const k of GOOD) heads.set(k, { contentLength: 2048, contentType: "video/mp4" });
});

describe("editing-intake-07 — one bad ingredient must not take its neighbours", () => {
  it("control — an all-good bundle verifies and deletes nothing", async () => {
    const res = await verifyIngredientObjects(CREATOR, GOOD);
    expect(res.ok).toBe(true);
    expect(deleted).toEqual([]);
  });

  it("an unsupported type deletes ONLY the unsupported object", async () => {
    heads.set(ZIP, { contentLength: 2048, contentType: "application/zip" });

    const res = await verifyIngredientObjects(CREATOR, [...GOOD, ZIP]);

    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toBe("UNSUPPORTED_TYPE");
    expect(deleted).toEqual([ZIP]);
    // THE INVARIANT: the files that passed are still where the tray says they
    // are, so removing one file and pressing send again works.
    for (const k of GOOD) expect(heads.has(k)).toBe(true);
  });

  it("an oversized file deletes ONLY the oversized object", async () => {
    // 8 GB — past any per-kind ceiling.
    heads.set(HUGE, { contentLength: 8 * 1024 ** 3, contentType: "video/mp4" });

    const res = await verifyIngredientObjects(CREATOR, [...GOOD, HUGE]);

    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toBe("FILE_TOO_LARGE");
    expect(deleted).toEqual([HUGE]);
    for (const k of GOOD) expect(heads.has(k)).toBe(true);
  });

  it("a refused object already referenced by a committed request is kept", async () => {
    heads.set(ZIP, { contentLength: 2048, contentType: "application/zip" });
    referenced.add(ZIP);
    const res = await verifyIngredientObjects(CREATOR, [...GOOD, ZIP]);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toBe("UNSUPPORTED_TYPE");
    expect(deleted).toEqual([]);
    expect(heads.has(ZIP)).toBe(true);
    for (const path of GOOD) expect(heads.has(path)).toBe(true);
  });

  it("⚠️ an OWNERSHIP failure still deletes nothing at all", async () => {
    // Unchanged, and the reason it must stay unchanged is in the module's own
    // docblock: deleting a path we have NOT proven belongs to this creator
    // would turn a validation guard into an arbitrary-object-deletion
    // primitive aimed at exactly the victim it protects.
    const res = await verifyIngredientObjects(CREATOR, [
      ...GOOD,
      `${editRequestAssetPrefix("someone-else")}x/theirs.mp4`,
    ]);

    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toBe("INVALID_ASSET_PATH");
    expect(deleted).toEqual([]);
  });
});
