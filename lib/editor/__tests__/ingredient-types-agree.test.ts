/**
 * "MAKE SURE THAT UPLOADING DIFFERENT CLIPS AND STUFF WORKS" (owner, 2026-08-08).
 *
 * ═══ WHAT THIS FILE PROVES, AND WHY IT IS NOT A GREP ══════════════════════
 * The dropzone tells a creator "Photos, video clips and sound effects — up to
 * 10 files". That sentence is a PROMISE with four independent halves, and each
 * half is enforced by a different piece of code:
 *
 *   1. the `accept` attribute on the file input      (what the picker OFFERS)
 *   2. `admitIngredientUpload`                       (what the PRESIGN accepts)
 *   3. `verifyIngredientObjects`' `ingredientKindFromMime` (what SUBMIT accepts,
 *                                                     re-read from S3)
 *   4. the count cap, applied in three places
 *
 * A type the picker offers and the presign refuses is a file the creator picked
 * that vanishes with an error — and, before the error handling was made legible,
 * an opaque 500. So this asserts the four AGREE, derived from the real
 * allowlist rather than from a hand-written list that would need updating in
 * two places to stay wrong in one.
 */
import { describe, it, expect } from "vitest";
import {
  INGREDIENT_ACCEPT_ATTRIBUTE,
  INGREDIENT_MIME_KINDS,
  MAX_INGREDIENTS_PER_REQUEST,
  MAX_INGREDIENT_BYTES,
  MAX_INGREDIENT_TOTAL_BYTES,
  admitIngredientUpload,
  ingredientKindFromMime,
} from "@/lib/editor/ingredients";

const ALL_MIMES = Object.keys(INGREDIENT_MIME_KINDS);

describe("every type the picker OFFERS is a type the server ADMITS", () => {
  it("the accept attribute is exactly the allowlist, in both directions", () => {
    // Derived from the tree, not restated: a guard listing the types by hand
    // could not fail when a type was added to one side only.
    expect(INGREDIENT_ACCEPT_ATTRIBUTE.split(",").sort()).toEqual(
      [...ALL_MIMES].sort(),
    );
  });

  it("presign admits every offered type at a plausible size", () => {
    for (const contentType of ALL_MIMES) {
      const verdict = admitIngredientUpload({
        contentType,
        sizeBytes: 1_000_000,
        existingCount: 0,
        existingBytes: 0,
      });
      expect({ contentType, ok: verdict.ok }).toEqual({ contentType, ok: true });
    }
  });

  it("SUBMIT resolves every offered type to a kind (the HeadObject re-read)", () => {
    // `verifyIngredientObjects` classifies the STORED object's own content
    // type. A type the presign accepted but this rejected would 415 a file that
    // is already paid-for bytes in the bucket.
    for (const contentType of ALL_MIMES) {
      expect({ contentType, kind: ingredientKindFromMime(contentType) }).toEqual({
        contentType,
        kind: INGREDIENT_MIME_KINDS[contentType],
      });
    }
  });

  it("all three families are genuinely represented — not just video", () => {
    // The owner's sentence names three things. A regression that dropped, say,
    // every audio type would still satisfy every assertion above.
    const kinds = new Set(Object.values(INGREDIENT_MIME_KINDS));
    expect([...kinds].sort()).toEqual(["AUDIO", "IMAGE", "VIDEO"]);
    for (const kind of ["AUDIO", "IMAGE", "VIDEO"] as const) {
      expect(
        ALL_MIMES.filter((m) => INGREDIENT_MIME_KINDS[m] === kind).length,
      ).toBeGreaterThan(0);
    }
  });

  it("still refuses the scriptable image, and anything unlisted", () => {
    // NON-VACUITY. `image/svg+xml` starts with `image/` and is a scriptable
    // document; handing one to an editor's browser is stored XSS.
    for (const bad of ["image/svg+xml", "application/pdf", "text/html", "", "video"]) {
      expect({ bad, kind: ingredientKindFromMime(bad) }).toEqual({ bad, kind: null });
    }
  });

  it("tolerates the codec parameter browsers really send", () => {
    // `audio/webm;codecs=opus` is what a real recording arrives as. An
    // exact-match allowlist that ignored the parameter would 415 it.
    expect(ingredientKindFromMime("audio/webm;codecs=opus")).toBe("AUDIO");
    expect(ingredientKindFromMime("VIDEO/MP4")).toBe("VIDEO");
  });
});

describe("MIXED types and MULTIPLE files in one selection", () => {
  it("accepts a photo, a clip and a sound effect staged one after another", () => {
    // The presign applies the caps against running totals, which is why the
    // client uploads serially. This walks the same accumulation.
    const batch = [
      { contentType: "image/png", sizeBytes: 2_000_000 },
      { contentType: "video/mp4", sizeBytes: 40_000_000 },
      { contentType: "audio/wav", sizeBytes: 5_000_000 },
    ];
    let existingCount = 0;
    let existingBytes = 0;
    const kinds: string[] = [];
    for (const file of batch) {
      const verdict = admitIngredientUpload({ ...file, existingCount, existingBytes });
      expect(verdict.ok).toBe(true);
      if (!verdict.ok) throw new Error("unreachable");
      kinds.push(verdict.kind);
      existingCount += 1;
      existingBytes += file.sizeBytes;
    }
    expect(kinds).toEqual(["IMAGE", "VIDEO", "AUDIO"]);
  });

  it("refuses the (N+1)th file at exactly the cap the dropzone advertises", () => {
    // The copy says "up to 10 files". The presign, the submit verifier and the
    // zod schema all use this constant; the boundary is what a creator meets.
    const at = admitIngredientUpload({
      contentType: "image/png",
      sizeBytes: 1000,
      existingCount: MAX_INGREDIENTS_PER_REQUEST - 1,
      existingBytes: 0,
    });
    expect(at.ok).toBe(true);
    const over = admitIngredientUpload({
      contentType: "image/png",
      sizeBytes: 1000,
      existingCount: MAX_INGREDIENTS_PER_REQUEST,
      existingBytes: 0,
    });
    expect(over).toMatchObject({ ok: false, reason: "TOO_MANY_INGREDIENTS" });
  });

  it("applies the PER-KIND size cap, not one cap for everything", () => {
    // A 40 MB photo and a 40 MB clip are different verdicts, and a creator told
    // "photos, clips and sound" would otherwise learn that the hard way.
    expect(
      admitIngredientUpload({
        contentType: "image/png",
        sizeBytes: MAX_INGREDIENT_BYTES.IMAGE + 1,
        existingCount: 0,
        existingBytes: 0,
      }),
    ).toMatchObject({ ok: false, reason: "FILE_TOO_LARGE" });
    expect(
      admitIngredientUpload({
        contentType: "video/mp4",
        sizeBytes: MAX_INGREDIENT_BYTES.IMAGE + 1,
        existingCount: 0,
        existingBytes: 0,
      }).ok,
    ).toBe(true);
  });

  it("applies the whole-request byte cap across a mixed batch", () => {
    expect(
      admitIngredientUpload({
        contentType: "video/mp4",
        sizeBytes: 1_000_000,
        existingCount: 3,
        existingBytes: MAX_INGREDIENT_TOTAL_BYTES,
      }),
    ).toMatchObject({ ok: false, reason: "REQUEST_TOO_LARGE" });
  });
});
