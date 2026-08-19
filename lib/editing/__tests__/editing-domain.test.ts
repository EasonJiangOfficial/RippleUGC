/**
 * The PURE half of the editing port: the submit predicate, the storage-path
 * ownership guards, and the MIME/size admission rules. No Prisma, no S3.
 *
 * It also carries the CUT GUARD. This unit ported V2's editing API onto main
 * with credits, the editor marketplace and the LITE plan removed. Those are the
 * things a well-meaning follow-up "completes" a model by copying back, so the
 * refusal is a red test rather than a comment.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  admitIngredientUpload,
  editRequestBlockerMessage,
  evaluateEditRequestReadiness,
  formatBytes,
  ingredientKindFromMime,
  sanitizeIngredientFilename,
  MAX_INGREDIENTS_PER_REQUEST,
  MAX_INGREDIENT_TOTAL_BYTES,
} from "@/lib/editing/ingredients";
import {
  editDeliveryPrefix,
  editRequestAssetPrefix,
  editRequestIdFromClientKey,
  isOwnedEditDeliveryPath,
  isOwnedEditRequestAssetPath,
  normalizeEditRequestClientKey,
} from "@/lib/editing/requests";

const READY = {
  hasAssignedEditor: true,
  hasReferenceVideo: true,
  ingredientCount: 1,
  ingredientBytes: 10,
  autoEdit: true,
} as const;

describe("evaluateEditRequestReadiness", () => {
  it("passes a complete request", () => {
    expect(evaluateEditRequestReadiness({ ...READY })).toEqual({
      canSubmit: true,
      blockers: [],
    });
  });

  it("NO_ASSIGNED_EDITOR returns immediately and alone", () => {
    // The order is the contract: with no editor nothing else is reported, so
    // the page shows one refusal rather than a list the creator cannot act on.
    const r = evaluateEditRequestReadiness({
      ...READY,
      hasAssignedEditor: false,
      hasReferenceVideo: false,
      ingredientCount: 0,
    });
    expect(r.canSubmit).toBe(false);
    expect(r.blockers).toEqual(["NO_ASSIGNED_EDITOR"]);
  });

  it("requires a reference video", () => {
    const r = evaluateEditRequestReadiness({
      ...READY,
      hasReferenceVideo: false,
    });
    expect(r.canSubmit).toBe(false);
    expect(r.blockers[0]).toBe("NO_REFERENCE_VIDEO");
  });

  it("enforces the material/editor pairing in BOTH directions", () => {
    expect(
      evaluateEditRequestReadiness({ ...READY, ingredientCount: 0 }).blockers,
    ).toContain("AUTO_EDIT_WITHOUT_MATERIAL");
    expect(
      evaluateEditRequestReadiness({ ...READY, autoEdit: false }).blockers,
    ).toContain("MATERIAL_WITHOUT_AUTO_EDIT");
    // The toggle off with an empty tray is a legitimate request.
    expect(
      evaluateEditRequestReadiness({
        ...READY,
        autoEdit: false,
        ingredientCount: 0,
        ingredientBytes: 0,
      }).canSubmit,
    ).toBe(true);
  });

  it("caps count and total bytes", () => {
    expect(
      evaluateEditRequestReadiness({
        ...READY,
        ingredientCount: MAX_INGREDIENTS_PER_REQUEST + 1,
      }).blockers,
    ).toContain("TOO_MANY_INGREDIENTS");
    expect(
      evaluateEditRequestReadiness({
        ...READY,
        ingredientBytes: MAX_INGREDIENT_TOTAL_BYTES + 1,
      }).blockers,
    ).toContain("REQUEST_TOO_LARGE");
  });

  it("every blocker has a sentence, and none of them mentions money", () => {
    const blockers = [
      "NO_ASSIGNED_EDITOR",
      "NO_REFERENCE_VIDEO",
      "AUTO_EDIT_WITHOUT_MATERIAL",
      "MATERIAL_WITHOUT_AUTO_EDIT",
      "TOO_MANY_INGREDIENTS",
      "REQUEST_TOO_LARGE",
    ] as const;
    for (const b of blockers) {
      const msg = editRequestBlockerMessage(b);
      expect(msg.length).toBeGreaterThan(0);
      expect(msg).not.toMatch(/credit|upgrade|plan|top.?up/i);
      // No em dashes in user-facing copy.
      expect(msg).not.toContain("—");
    }
  });
});

describe("isOwnedEditRequestAssetPath", () => {
  const prefix = editRequestAssetPrefix("creator-1");

  it("accepts a key inside the creator's own prefix", () => {
    expect(isOwnedEditRequestAssetPath(`${prefix}abc/clip.mp4`, "creator-1")).toBe(
      true,
    );
  });

  it("refuses ANOTHER creator's prefix", () => {
    expect(isOwnedEditRequestAssetPath(`${prefix}abc/clip.mp4`, "creator-2")).toBe(
      false,
    );
    expect(
      isOwnedEditRequestAssetPath("edit-requests/creator-2/abc/clip.mp4", "creator-1"),
    ).toBe(false);
  });

  it("refuses traversal, absolute paths, backslashes, spaces and NULs", () => {
    for (const bad of [
      `${prefix}../creator-2/clip.mp4`,
      `/${prefix}abc/clip.mp4`,
      `${prefix}abc\\clip.mp4`,
      `${prefix}abc/my clip.mp4`,
      `${prefix}abc/clip\u0000.mp4`,
      prefix, // the prefix itself names nothing inside it
      "",
      "videos/creator-1/clip.mp4",
    ]) {
      expect(isOwnedEditRequestAssetPath(bad, "creator-1")).toBe(false);
    }
  });

  it("a sanitized filename always survives the guard", () => {
    // The two functions are coupled: a name the sanitizer emits must be a name
    // the guard accepts, or an upload succeeds against a key submit rejects.
    for (const raw of [
      "my holiday clip.MOV",
      "../../etc/passwd",
      "..hidden..name..mp4",
      "  ",
      "ünïcödé nàme.mp4",
      "back\\slash.mp4",
    ]) {
      const key = `${prefix}abc/${sanitizeIngredientFilename(raw)}`;
      expect(isOwnedEditRequestAssetPath(key, "creator-1")).toBe(true);
    }
  });
});

describe("isOwnedEditDeliveryPath", () => {
  it("is bound to the REQUEST, not to the editor", () => {
    const good = `${editDeliveryPrefix("req-1")}cut.mp4`;
    expect(isOwnedEditDeliveryPath(good, "req-1")).toBe(true);
    expect(isOwnedEditDeliveryPath(good, "req-2")).toBe(false);
    expect(isOwnedEditDeliveryPath("videos/creator-1/anything.mp4", "req-1")).toBe(
      false,
    );
    expect(
      isOwnedEditDeliveryPath(`${editDeliveryPrefix("req-1")}../req-2/cut.mp4`, "req-1"),
    ).toBe(false);
  });
});

describe("admitIngredientUpload", () => {
  it("allowlists by exact MIME and strips codec parameters", () => {
    expect(ingredientKindFromMime("audio/webm;codecs=opus")).toBe("AUDIO");
    expect(ingredientKindFromMime("VIDEO/MP4")).toBe("VIDEO");
    // svg is a scriptable document, deliberately absent from the allowlist.
    expect(ingredientKindFromMime("image/svg+xml")).toBeNull();
  });

  it("refuses an unsupported type with 415", () => {
    const r = admitIngredientUpload({
      contentType: "image/svg+xml",
      sizeBytes: 10,
      existingCount: 0,
      existingBytes: 0,
    });
    expect(r).toMatchObject({ ok: false, status: 415, reason: "UNSUPPORTED_TYPE" });
  });

  it("refuses an oversized file with 413", () => {
    const r = admitIngredientUpload({
      contentType: "image/png",
      sizeBytes: 26 * 1024 * 1024,
      existingCount: 0,
      existingBytes: 0,
    });
    expect(r).toMatchObject({ ok: false, status: 413, reason: "FILE_TOO_LARGE" });
  });

  it("refuses a non-integer or zero size", () => {
    expect(
      admitIngredientUpload({
        contentType: "image/png",
        sizeBytes: 0,
        existingCount: 0,
        existingBytes: 0,
      }),
    ).toMatchObject({ ok: false, reason: "FILE_TOO_LARGE" });
  });

  it("refuses once the request total would exceed the cap", () => {
    const r = admitIngredientUpload({
      contentType: "video/mp4",
      sizeBytes: 100 * 1024 * 1024,
      existingCount: 1,
      existingBytes: MAX_INGREDIENT_TOTAL_BYTES - 1,
    });
    expect(r).toMatchObject({ ok: false, status: 413, reason: "REQUEST_TOO_LARGE" });
  });

  it("refuses the eleventh ingredient", () => {
    const r = admitIngredientUpload({
      contentType: "image/png",
      sizeBytes: 10,
      existingCount: MAX_INGREDIENTS_PER_REQUEST,
      existingBytes: 0,
    });
    expect(r).toMatchObject({ ok: false, reason: "TOO_MANY_INGREDIENTS" });
  });
});

describe("client key", () => {
  it("rejects a key that is too short or has hostile characters", () => {
    expect(normalizeEditRequestClientKey("short")).toBeNull();
    expect(normalizeEditRequestClientKey("has spaces here")).toBeNull();
    expect(normalizeEditRequestClientKey("  ")).toBeNull();
    expect(normalizeEditRequestClientKey(null)).toBeNull();
    expect(normalizeEditRequestClientKey("abcdefgh")).toBe("abcdefgh");
  });

  it("derives a DIFFERENT id per creator for the same key", () => {
    // Otherwise one creator's replay would collide with another's request.
    const a = editRequestIdFromClientKey("creator-1", "abcdefgh");
    const b = editRequestIdFromClientKey("creator-2", "abcdefgh");
    expect(a).not.toBe(b);
    expect(editRequestIdFromClientKey("creator-1", "abcdefgh")).toBe(a);
  });
});

describe("formatBytes", () => {
  it("reads as sizes a person recognises", () => {
    expect(formatBytes(1024 * 1024 * 1024)).toBe("1 GB");
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(12)).toBe("12 B");
  });
});

// ===========================================================================
// THE CUT GUARD
// ===========================================================================

const PORTED_FILES = [
  ...readdirSync(join(process.cwd(), "lib/editing"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join("lib/editing", f)),
  "app/api/editing/requests/route.ts",
  "app/api/editing/requests/[id]/route.ts",
  "app/api/editing/requests/[id]/delivery/route.ts",
  "app/api/editing/requests/[id]/add-to-planner/route.ts",
  "app/api/editing/requests/upload-url/route.ts",
];

/** Strip block and line comments: the cut list is DOCUMENTED in prose, so a
 *  naive scan would fail on the very comments that record the cut. */
function codeOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("credits, the marketplace and LITE stay off main", () => {
  const sources = PORTED_FILES.map((rel) => ({
    rel,
    code: codeOnly(readFileSync(join(process.cwd(), rel), "utf8")),
  }));

  it("ships the files this unit owns", () => {
    expect(sources.length).toBeGreaterThanOrEqual(9);
  });

  it("no ported file references a LITE plan", () => {
    for (const { rel, code } of sources) {
      expect(code, `${rel} must not reference LITE`).not.toMatch(/\bLITE\b/);
    }
  });

  it("no ported file imports or calls credit machinery", () => {
    const banned = [
      /@\/lib\/credits/,
      /debitCredits/,
      /refundCredits/,
      /creditsCharged/,
      /balanceCredits/,
      /requiredCredits/,
      /shortfallCredits/,
      /isCreditMetered/,
      /priceCredits/,
      /INSUFFICIENT_CREDITS/,
    ];
    for (const { rel, code } of sources) {
      for (const re of banned) {
        expect(code, `${rel} must not use ${re}`).not.toMatch(re);
      }
    }
  });

  it("no ported file carries an editor marketplace, earnings or payout surface", () => {
    const banned = [
      /EditorEarning/,
      /EditorProfile/,
      /recordEditorEarning/,
      /EDITOR_PAY_RATE/,
      /trialSubsidised/,
      /marketplace/i,
    ];
    for (const { rel, code } of sources) {
      for (const re of banned) {
        expect(code, `${rel} must not use ${re}`).not.toMatch(re);
      }
    }
  });

  it("no ported file writes the dropped autoEdit / autoEditStage / batchGroupId columns", () => {
    // The schema unit dropped all three. Writing one is a Prisma runtime error,
    // not a type error, in a `data:` object built from a spread.
    for (const { rel, code } of sources) {
      expect(code, `${rel} must not set autoEditStage`).not.toMatch(
        /autoEditStage/,
      );
      expect(code, `${rel} must not set batchGroupId`).not.toMatch(
        /batchGroupId/,
      );
    }
  });
});
