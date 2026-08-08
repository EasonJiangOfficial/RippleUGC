/**
 * The pure ingredient rules and THE submit predicate (lib/editor/ingredients.ts).
 *
 * ═══ HOW THESE STAY NON-VACUOUS ════════════════════════════════════════════
 * This module has no I/O, so there is no fake to be fooled by — but a test can
 * still assert nothing useful. Every case below was verified by deleting or
 * inverting the guard it covers and observing the failure; the red counts are
 * in the unit report. Two rules make that meaningful:
 *
 *   1. Assert the OUTPUT VALUE, never merely "it returned an object". A
 *      `expect(result).toBeDefined()` survives every guard deletion.
 *   2. For the ORDER-DEPENDENT properties (a LITE user never reaching a credit
 *      comparison; the credit blocker preceding the assembly blockers) assert
 *      the ARRAY CONTENTS and their ORDER, because an unordered `toContain`
 *      stays green when the order that carries the meaning is broken.
 */
import { describe, expect, it } from "vitest";
import {
  INGREDIENT_ACCEPT_ATTRIBUTE,
  INGREDIENT_MIME_KINDS,
  MAX_INGREDIENTS_PER_REQUEST,
  MAX_INGREDIENT_BYTES,
  MAX_INGREDIENT_TOTAL_BYTES,
  admitIngredientUpload,
  evaluateEditRequestReadiness,
  ingredientKindFromMime,
  sanitizeIngredientFilename,
} from "@/lib/editor/ingredients";
import { isOwnedEditRequestAssetPath } from "@/lib/editor/requests";

describe("ingredientKindFromMime — the allowlist", () => {
  it("maps each of the three ingredient families", () => {
    expect(ingredientKindFromMime("image/png")).toBe("IMAGE");
    expect(ingredientKindFromMime("video/mp4")).toBe("VIDEO");
    expect(ingredientKindFromMime("audio/mpeg")).toBe("AUDIO");
  });

  it("REFUSES image/svg+xml even though it starts with image/", () => {
    // An SVG is a scriptable document. A `startsWith("image/")` test would
    // admit it and hand stored XSS to an editor's browser.
    expect(ingredientKindFromMime("image/svg+xml")).toBeNull();
  });

  it("refuses arbitrary and executable types", () => {
    expect(ingredientKindFromMime("application/pdf")).toBeNull();
    expect(ingredientKindFromMime("text/html")).toBeNull();
    expect(ingredientKindFromMime("application/x-msdownload")).toBeNull();
    expect(ingredientKindFromMime("")).toBeNull();
    expect(ingredientKindFromMime(null)).toBeNull();
  });

  it("tolerates a codec parameter and casing, which browsers really send", () => {
    expect(ingredientKindFromMime("audio/webm;codecs=opus")).toBe("AUDIO");
    expect(ingredientKindFromMime("VIDEO/MP4")).toBe("VIDEO");
  });

  it("the accept attribute is DERIVED from the allowlist, so they cannot drift", () => {
    for (const mime of Object.keys(INGREDIENT_MIME_KINDS)) {
      expect(INGREDIENT_ACCEPT_ATTRIBUTE).toContain(mime);
    }
    expect(INGREDIENT_ACCEPT_ATTRIBUTE).not.toContain("svg");
  });
});

describe("sanitizeIngredientFilename — every rule maps to a domain-layer refusal", () => {
  const OWNER = "user_1";

  it("strips spaces, which isOwnedEditRequestAssetPath rejects outright", () => {
    const name = sanitizeIngredientFilename("my holiday clip.mp4");
    expect(name).not.toContain(" ");
    expect(isOwnedEditRequestAssetPath(`edit-requests/${OWNER}/abc/${name}`, OWNER)).toBe(
      true,
    );
  });

  it("collapses `..` so no sanitized name can read as traversal", () => {
    const name = sanitizeIngredientFilename("../../etc/passwd");
    expect(name).not.toContain("..");
    expect(isOwnedEditRequestAssetPath(`edit-requests/${OWNER}/abc/${name}`, OWNER)).toBe(
      true,
    );
  });

  it("keeps a mid-name double dot from surviving", () => {
    expect(sanitizeIngredientFilename("clip..final.mp4")).not.toContain("..");
  });

  it("drops directory components — a filename is never a path", () => {
    expect(sanitizeIngredientFilename("a/b/c.mp4")).toBe("c.mp4");
    expect(sanitizeIngredientFilename("a\\b\\c.mp4")).toBe("c.mp4");
  });

  it("never returns empty, so a key can never end in a bare slash", () => {
    expect(sanitizeIngredientFilename("")).toBe("ingredient");
    expect(sanitizeIngredientFilename("...")).toBe("ingredient");
    expect(sanitizeIngredientFilename("   ")).toBe("ingredient");
  });

  it("PROPERTY: any sanitized name yields a key the domain layer accepts", () => {
    const hostile = [
      "vidéo final .MOV",
      "..\\..\\secret.png",
      "🎬🎬🎬.mp4",
      "a".repeat(400) + ".wav",
      "-leading-dash.mp3",
      ".hidden.png",
      "tab\there.mp4",
    ];
    for (const raw of hostile) {
      const key = `edit-requests/${OWNER}/cuid123/${sanitizeIngredientFilename(raw)}`;
      expect(isOwnedEditRequestAssetPath(key, OWNER)).toBe(true);
      // …and the SAME key is refused for anybody else.
      expect(isOwnedEditRequestAssetPath(key, "user_2")).toBe(false);
    }
  });
});

describe("admitIngredientUpload — type, size and count caps", () => {
  const base = { existingCount: 0, existingBytes: 0 };

  it("admits an allowlisted file inside every cap", () => {
    const res = admitIngredientUpload({
      ...base,
      contentType: "video/mp4",
      sizeBytes: 1_000_000,
    });
    expect(res).toMatchObject({ ok: true, kind: "VIDEO", contentType: "video/mp4" });
  });

  it("REFUSES a disallowed type with 415", () => {
    const res = admitIngredientUpload({
      ...base,
      contentType: "application/pdf",
      sizeBytes: 100,
    });
    expect(res).toMatchObject({ ok: false, status: 415, reason: "UNSUPPORTED_TYPE" });
  });

  it("REFUSES an oversize file with 413, per KIND not per global max", () => {
    // 30 MB is fine for a video and over the cap for an image — proving the cap
    // is looked up by kind rather than a single number applied to everything.
    const asVideo = admitIngredientUpload({
      ...base,
      contentType: "video/mp4",
      sizeBytes: 30 * 1024 * 1024,
    });
    expect(asVideo).toMatchObject({ ok: true });

    const asImage = admitIngredientUpload({
      ...base,
      contentType: "image/png",
      sizeBytes: 30 * 1024 * 1024,
    });
    expect(asImage).toMatchObject({ ok: false, status: 413, reason: "FILE_TOO_LARGE" });
  });

  it("refuses exactly at one byte over each per-kind cap", () => {
    for (const [mime, kind] of [
      ["image/png", "IMAGE"],
      ["video/mp4", "VIDEO"],
      ["audio/mpeg", "AUDIO"],
    ] as const) {
      const cap = MAX_INGREDIENT_BYTES[kind];
      expect(
        admitIngredientUpload({ ...base, contentType: mime, sizeBytes: cap }),
      ).toMatchObject({ ok: true });
      expect(
        admitIngredientUpload({ ...base, contentType: mime, sizeBytes: cap + 1 }),
      ).toMatchObject({ ok: false, reason: "FILE_TOO_LARGE" });
    }
  });

  it("REFUSES the (N+1)th file with the count cap", () => {
    expect(
      admitIngredientUpload({
        contentType: "image/png",
        sizeBytes: 100,
        existingCount: MAX_INGREDIENTS_PER_REQUEST - 1,
        existingBytes: 0,
      }),
    ).toMatchObject({ ok: true });

    expect(
      admitIngredientUpload({
        contentType: "image/png",
        sizeBytes: 100,
        existingCount: MAX_INGREDIENTS_PER_REQUEST,
        existingBytes: 0,
      }),
    ).toMatchObject({ ok: false, status: 400, reason: "TOO_MANY_INGREDIENTS" });
  });

  it("REFUSES a file that would push the REQUEST over its byte budget", () => {
    // Each file individually legal; together they exceed the per-request total.
    expect(
      admitIngredientUpload({
        contentType: "video/mp4",
        sizeBytes: 100 * 1024 * 1024,
        existingCount: 2,
        existingBytes: MAX_INGREDIENT_TOTAL_BYTES - 1,
      }),
    ).toMatchObject({ ok: false, status: 413, reason: "REQUEST_TOO_LARGE" });
  });

  it("refuses a non-integer or non-positive claimed size", () => {
    for (const sizeBytes of [0, -1, 1.5, Number.NaN]) {
      expect(
        admitIngredientUpload({ ...base, contentType: "image/png", sizeBytes }),
      ).toMatchObject({ ok: false, reason: "FILE_TOO_LARGE" });
    }
  });
});

describe("evaluateEditRequestReadiness — THE shared submit predicate", () => {
  const metered = {
    planEligible: true,
    creditMetered: true,
    balanceCredits: 10,
    requiredCredits: 4,
    hasReferenceVideo: true,
    ingredientCount: 2,
    ingredientBytes: 1000,
  };

  it("lets a funded, eligible creator with a reference video submit", () => {
    expect(evaluateEditRequestReadiness(metered)).toEqual({
      canSubmit: true,
      blockers: [],
      shortfallCredits: 0,
    });
  });

  // ── Q12.3 ────────────────────────────────────────────────────────────────
  it("BLOCKS with NO_REFERENCE_VIDEO when the reference is missing", () => {
    const r = evaluateEditRequestReadiness({ ...metered, hasReferenceVideo: false });
    expect(r.canSubmit).toBe(false);
    expect(r.blockers).toEqual(["NO_REFERENCE_VIDEO"]);
  });

  // ── Q6 ───────────────────────────────────────────────────────────────────
  it("BLOCKS with INSUFFICIENT_CREDITS and reports the exact shortfall", () => {
    const r = evaluateEditRequestReadiness({ ...metered, balanceCredits: 1 });
    expect(r.canSubmit).toBe(false);
    expect(r.blockers).toEqual(["INSUFFICIENT_CREDITS"]);
    expect(r.shortfallCredits).toBe(3);
  });

  it("does NOT block at exactly the required balance (an off-by-one would)", () => {
    expect(
      evaluateEditRequestReadiness({ ...metered, balanceCredits: 4 }).canSubmit,
    ).toBe(true);
    expect(
      evaluateEditRequestReadiness({ ...metered, balanceCredits: 3 }).canSubmit,
    ).toBe(false);
  });

  it("reports the CREDIT blocker BEFORE the assembly blockers", () => {
    // Order is the contract: the page reads blockers[0] to decide whether to
    // render the upsell INSTEAD of the composer (Q6 — before the work, not
    // after). A reordering would silently move the upsell behind the composer.
    const r = evaluateEditRequestReadiness({
      ...metered,
      balanceCredits: 0,
      hasReferenceVideo: false,
    });
    expect(r.blockers).toEqual(["INSUFFICIENT_CREDITS", "NO_REFERENCE_VIDEO"]);
  });

  // ── Q8 — the property this whole ordering exists for ─────────────────────
  it("a NON-METERED creator is NEVER compared against a balance", () => {
    // LITE with a zero balance and a valid request: no credit blocker, no
    // shortfall, submit allowed. If the credit branch ran for a non-metered
    // plan this would report INSUFFICIENT_CREDITS.
    const lite = evaluateEditRequestReadiness({
      ...metered,
      creditMetered: false,
      balanceCredits: 0,
    });
    expect(lite.canSubmit).toBe(true);
    expect(lite.blockers).toEqual([]);
    expect(lite.shortfallCredits).toBe(0);
  });

  it("an INELIGIBLE plan short-circuits — no credit blocker is ever produced", () => {
    // The strongest form of "LITE never sees a credit check": even with a zero
    // balance AND no reference video, the ONLY blocker is the plan. Nothing
    // downstream of the plan gate is evaluated.
    const r = evaluateEditRequestReadiness({
      ...metered,
      planEligible: false,
      creditMetered: true,
      balanceCredits: 0,
      hasReferenceVideo: false,
    });
    expect(r.blockers).toEqual(["PLAN_NOT_ELIGIBLE"]);
    expect(r.blockers).not.toContain("INSUFFICIENT_CREDITS");
    expect(r.shortfallCredits).toBe(0);
  });

  it("BLOCKS an over-count and an over-total assembly", () => {
    expect(
      evaluateEditRequestReadiness({
        ...metered,
        ingredientCount: MAX_INGREDIENTS_PER_REQUEST + 1,
      }).blockers,
    ).toEqual(["TOO_MANY_INGREDIENTS"]);

    expect(
      evaluateEditRequestReadiness({
        ...metered,
        ingredientBytes: MAX_INGREDIENT_TOTAL_BYTES + 1,
      }).blockers,
    ).toEqual(["REQUEST_TOO_LARGE"]);
  });

  it("an EMPTY ingredient list is allowed — only the reference video is mandatory", () => {
    // Deliberate: a creator may want a re-cut of footage already in Drive.
    // Q12.3 makes the REFERENCE mandatory; nothing makes ingredients mandatory.
    expect(
      evaluateEditRequestReadiness({ ...metered, ingredientCount: 0, ingredientBytes: 0 })
        .canSubmit,
    ).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE FREE TRIAL'S SUBSIDISED-EDIT BUDGET
// ═══════════════════════════════════════════════════════════════════════════
//
// Owner, 2026-08-08: posting and warm-up are covered by the partnership,
// "auto-editing is not. I'm going to have to subsidize that." A trialing
// creator who has spent their 5 subsidised edits must be told THAT, and must be
// told it BEFORE they drag files in (spec Q6) — not sold credits they already
// have, and not handed a live Submit button that the server 403s.
describe("evaluateEditRequestReadiness — the trial's subsidised-edit budget", () => {
  const metered = {
    planEligible: true,
    creditMetered: true,
    balanceCredits: 500,
    requiredCredits: 4,
    hasReferenceVideo: true,
    ingredientCount: 1,
    ingredientBytes: 1024,
  };

  it("does not block while the trial still has edits left", () => {
    expect(
      evaluateEditRequestReadiness({ ...metered, trialEditsRemaining: 2 }).canSubmit,
    ).toBe(true);
  });

  it("blocks at ZERO remaining", () => {
    const r = evaluateEditRequestReadiness({ ...metered, trialEditsRemaining: 0 });
    expect(r.canSubmit).toBe(false);
    expect(r.blockers).toEqual(["TRIAL_EDIT_LIMIT"]);
  });

  it("⚠️ ABSENT MEANS 'NOT KNOWN, DO NOT BLOCK' — an older bundle must not lose Submit", () => {
    // The field is optional on purpose (same trade `TrialGateUser.trialPostsUsed`
    // documents). A client bundle outlives a deploy, and a missing field must
    // read exactly like today's behaviour — the SERVER's own cap inside
    // createEditRequest is the authority either way.
    expect(evaluateEditRequestReadiness(metered).canSubmit).toBe(true);
    expect(
      evaluateEditRequestReadiness({ ...metered, trialEditsRemaining: null })
        .canSubmit,
    ).toBe(true);
  });

  it("⚠️ REPORTS THE TRIAL LIMIT BEFORE INSUFFICIENT_CREDITS", () => {
    // THE ORDERING THAT MATTERS. A trialing creator who has spent their 5 edits
    // very often still HAS credits, so leading with the credit upsell would sell
    // them something that cannot unblock them. When they are short of BOTH, the
    // honest first sentence is still "your trial's edits are used up".
    const r = evaluateEditRequestReadiness({
      ...metered,
      balanceCredits: 0,
      trialEditsRemaining: 0,
    });
    expect(r.blockers[0]).toBe("TRIAL_EDIT_LIMIT");
    expect(r.blockers).toContain("INSUFFICIENT_CREDITS");
  });

  it("an ineligible plan still short-circuits FIRST — LITE never sees a trial sentence", () => {
    // Q8's rule is unchanged by this addition: PLAN_NOT_ELIGIBLE returns
    // immediately with a single blocker, before anything else is considered.
    const r = evaluateEditRequestReadiness({
      ...metered,
      planEligible: false,
      creditMetered: false,
      trialEditsRemaining: 0,
    });
    expect(r.blockers).toEqual(["PLAN_NOT_ELIGIBLE"]);
  });
});
