/**
 * Tests for the validation logic of the Portfolio Builder brand-library
 * routes (POST/PATCH /api/admin/portfolio-builder/brands) and the
 * auto-ingest candidate filter (lib/portfolio/brand-ingest.ts).
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

// ─── Mirror of route createSchema ────────────────────────────────────────────

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  logoPath: z.string().trim().min(1).max(512),
  websiteUrl: z.string().url().max(512).optional(),
  active: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

// ─── Mirror of route updateSchema (with the merge refinement) ────────────────

const updateSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    logoPath: z.string().trim().min(1).max(512).optional(),
    websiteUrl: z.string().url().max(512).nullable().optional(),
    active: z.boolean().optional(),
    sortOrder: z.number().int().optional(),
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(),
    mergeIntoId: z.string().min(1).optional(),
  })
  .refine((v) => v.id !== v.mergeIntoId, {
    message: "Cannot merge a brand into itself",
    path: ["mergeIntoId"],
  });

describe("brand create validation", () => {
  it("accepts a minimal valid create", () => {
    const r = createSchema.safeParse({
      name: "Nike",
      logoPath: "portfolio-assets/brand-logos/abcasset0000000000000000.png",
    });
    expect(r.success).toBe(true);
  });

  it("rejects an empty name", () => {
    expect(
      createSchema.safeParse({ name: "", logoPath: "x" }).success,
    ).toBe(false);
  });

  it("trims and rejects a whitespace-only name", () => {
    expect(
      createSchema.safeParse({ name: "   ", logoPath: "x" }).success,
    ).toBe(false);
  });

  it("rejects a missing logoPath", () => {
    expect(createSchema.safeParse({ name: "Nike" }).success).toBe(false);
  });

  it("rejects a malformed website URL", () => {
    expect(
      createSchema.safeParse({
        name: "Nike",
        logoPath: "x",
        websiteUrl: "not-a-url",
      }).success,
    ).toBe(false);
  });
});

describe("brand update / moderation validation", () => {
  it("accepts a status moderation patch", () => {
    const r = updateSchema.safeParse({ id: "b1", status: "APPROVED" });
    expect(r.success).toBe(true);
  });

  it("accepts a valid merge into a different brand", () => {
    const r = updateSchema.safeParse({ id: "b1", mergeIntoId: "b2" });
    expect(r.success).toBe(true);
  });

  it("rejects merging a brand into itself", () => {
    const r = updateSchema.safeParse({ id: "b1", mergeIntoId: "b1" });
    expect(r.success).toBe(false);
  });

  it("rejects an unknown status value", () => {
    const r = updateSchema.safeParse({ id: "b1", status: "ARCHIVED" });
    expect(r.success).toBe(false);
  });

  it("rejects a patch with no id", () => {
    const r = updateSchema.safeParse({ status: "APPROVED" });
    expect(r.success).toBe(false);
  });

  it("allows websiteUrl to be explicitly nulled", () => {
    const r = updateSchema.safeParse({ id: "b1", websiteUrl: null });
    expect(r.success).toBe(true);
  });
});

// ─── Auto-ingest candidate filter (mirror of ingestSubmittedBrands) ──────────

interface BrandRef {
  brandId?: string;
  name: string;
  customLogo?: { storagePath: string };
  websiteUrl?: string;
}

/** Mirror of the candidate filter in lib/portfolio/brand-ingest.ts. */
function ingestCandidates(brands: BrandRef[]): BrandRef[] {
  return brands.filter(
    (b) => !b.brandId && b.customLogo?.storagePath && b.name.trim(),
  );
}

describe("brand auto-ingest — candidate filter", () => {
  it("ingests a custom-logo brand not matched to the library", () => {
    const candidates = ingestCandidates([
      { name: "Acme", customLogo: { storagePath: "k/1.png" } },
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].name).toBe("Acme");
  });

  it("skips a brand matched to the admin library (has brandId)", () => {
    const candidates = ingestCandidates([
      {
        name: "Nike",
        brandId: "lib-123",
        customLogo: { storagePath: "k/1.png" },
      },
    ]);
    expect(candidates).toHaveLength(0);
  });

  it("skips a brand with no custom logo", () => {
    const candidates = ingestCandidates([{ name: "Acme" }]);
    expect(candidates).toHaveLength(0);
  });

  it("skips a brand with a blank name", () => {
    const candidates = ingestCandidates([
      { name: "   ", customLogo: { storagePath: "k/1.png" } },
    ]);
    expect(candidates).toHaveLength(0);
  });

  it("ingests only the qualifying brands from a mixed list", () => {
    const candidates = ingestCandidates([
      { name: "Acme", customLogo: { storagePath: "k/1.png" } }, // ingest
      { name: "Nike", brandId: "lib-1" }, // skip — in library
      { name: "Beta" }, // skip — no logo
      { name: "Gamma", customLogo: { storagePath: "k/2.png" } }, // ingest
    ]);
    expect(candidates.map((c) => c.name)).toEqual(["Acme", "Gamma"]);
  });

  it("returns an empty list when there are no brands", () => {
    expect(ingestCandidates([])).toHaveLength(0);
  });
});
