/**
 * lib/inspiration/extract-hook.ts — the dependency-free leaf module
 * `extractHook` was moved into (out of `enrich.ts`) so client-bundled code
 * (lib/planner/format-context.ts) can import the pure heuristic without
 * dragging enrich.ts's Node-only graph (prisma/openai/redis-pubsub) into the
 * browser bundle. `lib/inspiration/__tests__/enrich.test.ts` already covers
 * the heuristic's full behavior via the re-export — this file locks down
 * that the DIRECT import from the leaf module works and stays wired to the
 * same implementation as the re-export (no future divergence between them).
 */
import { describe, it, expect } from "vitest";
import { extractHook as extractHookFromLeaf } from "@/lib/inspiration/extract-hook";
import { extractHook as extractHookFromEnrich } from "@/lib/inspiration/enrich";

describe("extractHook (direct leaf import)", () => {
  it("extracts the first sentence of the transcript", () => {
    expect(
      extractHookFromLeaf("This changed my life. Then a lot more happened.", null),
    ).toBe("This changed my life.");
  });

  it("falls back to the first non-hashtag line of the caption when transcript is absent", () => {
    expect(
      extractHookFromLeaf(null, "#fyp #viral #foryou\nThe real hook is here"),
    ).toBe("The real hook is here");
  });

  it("returns null when neither transcript nor caption yield anything usable", () => {
    expect(extractHookFromLeaf(null, null)).toBeNull();
    expect(extractHookFromLeaf("   ", "   ")).toBeNull();
  });

  it("enrich.ts re-exports the SAME function reference as the leaf module (no divergence)", () => {
    expect(extractHookFromEnrich).toBe(extractHookFromLeaf);
  });
});
