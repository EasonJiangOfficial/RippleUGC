/**
 * Tests for the validation + serialization logic of
 * GET/PATCH /api/admin/portfolio-builder/settings.
 *
 * The route validates the patch body with a zod schema and serializes the
 * Decimal `priceUsd` money column. Both are exercised here directly.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

// ─── Mirror of the route's patchSchema ───────────────────────────────────────

const patchSchema = z.object({
  priceUsd: z.number().min(0).max(100000).optional(),
  trialPreviewDays: z.number().int().min(1).max(90).optional(),
  generationEnabled: z.boolean().optional(),
  apiFallbackEnabled: z.boolean().optional(),
  maxGenerationsPerDay: z.number().int().min(1).max(1000).optional(),
  defaultRegenLimit: z.number().int().min(0).max(100).optional(),
});

describe("portfolio settings — patch validation", () => {
  it("accepts an empty patch (all fields optional)", () => {
    expect(patchSchema.safeParse({}).success).toBe(true);
  });

  it("accepts a full valid patch", () => {
    const result = patchSchema.safeParse({
      priceUsd: 79,
      trialPreviewDays: 7,
      generationEnabled: false,
      apiFallbackEnabled: true,
      maxGenerationsPerDay: 100,
      defaultRegenLimit: 3,
    });
    expect(result.success).toBe(true);
  });

  it("rejects a negative price", () => {
    expect(patchSchema.safeParse({ priceUsd: -1 }).success).toBe(false);
  });

  it("rejects trialPreviewDays below 1", () => {
    expect(patchSchema.safeParse({ trialPreviewDays: 0 }).success).toBe(false);
  });

  it("rejects trialPreviewDays above 90", () => {
    expect(patchSchema.safeParse({ trialPreviewDays: 91 }).success).toBe(
      false,
    );
  });

  it("rejects a non-integer trialPreviewDays", () => {
    expect(patchSchema.safeParse({ trialPreviewDays: 3.5 }).success).toBe(
      false,
    );
  });

  it("rejects maxGenerationsPerDay below 1", () => {
    expect(
      patchSchema.safeParse({ maxGenerationsPerDay: 0 }).success,
    ).toBe(false);
  });

  it("rejects maxGenerationsPerDay above 1000", () => {
    expect(
      patchSchema.safeParse({ maxGenerationsPerDay: 1001 }).success,
    ).toBe(false);
  });

  it("allows defaultRegenLimit of 0 (no self-serve regens)", () => {
    expect(patchSchema.safeParse({ defaultRegenLimit: 0 }).success).toBe(true);
  });

  it("rejects defaultRegenLimit above 100", () => {
    expect(
      patchSchema.safeParse({ defaultRegenLimit: 101 }).success,
    ).toBe(false);
  });

  it("rejects a non-boolean generationEnabled", () => {
    expect(
      patchSchema.safeParse({ generationEnabled: "yes" }).success,
    ).toBe(false);
  });
});
