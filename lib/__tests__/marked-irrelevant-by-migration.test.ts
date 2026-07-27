/**
 * Pins the pure actor-normalization helper the routes share
 * (lib/marked-irrelevant.ts): anything other than a literal "CREATOR" stamp
 * resolves to BRAND — the fail-closed mapping the creator clear rules
 * (money safety) depend on.
 *
 * The historical migration-file guard for the markedIrrelevantBy column-add was
 * dropped when the migration chain was squashed into
 * prisma/migrations/20260717000000_baseline (see prisma/migrations/README.md): the
 * column is now emitted from schema.prisma and covered by the baseline no-drift proof.
 */
import { describe, it, expect } from "vitest";
import { markedIrrelevantActor } from "@/lib/marked-irrelevant";

describe("markedIrrelevantActor — fail-closed actor mapping", () => {
  const at = new Date("2026-06-01");

  it("is null for an unmarked post regardless of any stale actor", () => {
    expect(
      markedIrrelevantActor({ markedIrrelevantAt: null, markedIrrelevantBy: null }),
    ).toBeNull();
    expect(
      markedIrrelevantActor({
        markedIrrelevantAt: null,
        markedIrrelevantBy: "CREATOR",
      }),
    ).toBeNull();
  });

  it("maps the literal stamps", () => {
    expect(
      markedIrrelevantActor({ markedIrrelevantAt: at, markedIrrelevantBy: "CREATOR" }),
    ).toBe("CREATOR");
    expect(
      markedIrrelevantActor({ markedIrrelevantAt: at, markedIrrelevantBy: "BRAND" }),
    ).toBe("BRAND");
  });

  it("treats legacy marks (null actor / old brand-side userId) as BRAND", () => {
    expect(
      markedIrrelevantActor({ markedIrrelevantAt: at, markedIrrelevantBy: null }),
    ).toBe("BRAND");
    expect(
      markedIrrelevantActor({
        markedIrrelevantAt: at,
        markedIrrelevantBy: "cuid-of-some-brand-user",
      }),
    ).toBe("BRAND");
  });
});
