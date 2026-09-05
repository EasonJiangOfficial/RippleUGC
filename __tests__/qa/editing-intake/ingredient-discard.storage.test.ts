/**
 * editing-intake-07 — ONE BAD INGREDIENT DELETES THE WHOLE BUNDLE.
 *
 * `verifyIngredientObjects` (lib/editor/ingredient-storage.ts) walks the staged
 * keys and, on the FIRST object that fails the allowlist or a size cap, calls
 * `discardIngredientObjects(paths, …)` on EVERY path — the nine good uploads
 * beside it included. Reproduced black-box on the lane: nine presigned clips +
 * one `application/zip` object → 415 "One of your ingredients is not a
 * supported image, video, or sound file." and `stillInStorage: []`. The
 * composer's tray still lists the nine, so the creator's retry is answered
 * with UPLOAD_NOT_FOUND ("One of your ingredients did not finish uploading.
 * Re-add it and try again.") and they upload everything a second time.
 *
 * Runs against the lane's own bucket (`ripple-qa` on the loopback MinIO the
 * guard allows) through the app's storage module; skips anywhere the QA bucket
 * is not configured. No Prisma involved — this function is storage-only.
 */
import { afterAll, describe, expect, it } from "vitest";
import { headObject, uploadBuffer, deleteStorageObjects } from "@/lib/storage";
import { verifyIngredientObjects } from "@/lib/editor/ingredient-storage";
import { editRequestAssetPrefix } from "@/lib/editor/requests";

const ON_QA_BUCKET = process.env.S3_BUCKET_NAME === "ripple-qa" && Boolean(process.env.S3_ENDPOINT);
const CREATOR = "qa-hunt-intake-07-creator";
const prefix = editRequestAssetPrefix(CREATOR);
const good = [1, 2, 3].map((i) => `${prefix}hunt07/good-${i}.mp4`);
const bad = `${prefix}hunt07/archive.zip`;

describe.skipIf(!ON_QA_BUCKET)("editing-intake-07 — a refused ingredient must not take its neighbours with it", () => {
  afterAll(async () => {
    await deleteStorageObjects([...good, bad]).catch(() => undefined);
  });

  it("control — three good clips verify and stay in storage", async () => {
    for (const k of good) await uploadBuffer(k, Buffer.alloc(2048, 1), "video/mp4");
    const res = await verifyIngredientObjects(CREATOR, good);
    expect(res.ok).toBe(true);
    for (const k of good) expect(await headObject(k)).not.toBeNull();
  });

  it("editing-intake-07 — three good clips + one zip: the zip is refused, the three clips survive", async () => {
    for (const k of good) await uploadBuffer(k, Buffer.alloc(2048, 1), "video/mp4");
    await uploadBuffer(bad, Buffer.alloc(2048, 2), "application/zip");
    const res = await verifyIngredientObjects(CREATOR, [...good, bad]);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toBe("UNSUPPORTED_TYPE");
    // INVARIANT: a refusal names ONE file; the files that passed are still
    // where the tray says they are, so the creator removes one and re-sends.
    // Today all four keys are gone.
    const survivors = [];
    for (const k of good) if (await headObject(k)) survivors.push(k);
    expect(survivors).toEqual(good);
  });
});
