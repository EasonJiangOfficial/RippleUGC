/**
 * Fast-path (phase 1) enrichment field tests.
 *
 * The load-bearing property is PARITY: a row created by the fast path and a
 * row later processed by `enrichVideo` from the SAME inputs must produce the
 * SAME hook + format. If they ever diverge, computing these at ingest stops
 * being a pure latency win and becomes a behaviour change.
 */
import { describe, it, expect } from "vitest";
import { fastFields } from "@/lib/inspiration/fast-fields";
import { extractHook } from "@/lib/inspiration/extract-hook";
import { heuristicFormat } from "@/lib/inspiration/classify";

describe("fastFields", () => {
  it("derives a hook and a format label from the caption alone — no I/O, no key, no cost", () => {
    const out = fastFields({ caption: "GRWM for my first day at the gym" });
    expect(out.hook).toBe("GRWM for my first day at the gym");
    expect(out.format).toBe("Get ready with me");
  });

  it("returns nulls when there is nothing to work with (same shape Prisma would default to)", () => {
    expect(fastFields({ caption: null })).toEqual({ hook: null, format: null });
    expect(fastFields({})).toEqual({ hook: null, format: null });
    expect(fastFields({ caption: "   " })).toEqual({ hook: null, format: null });
  });

  it("prefers a transcript over the caption when one is supplied (matches enrichVideo's ordering)", () => {
    const out = fastFields({
      caption: "unboxing my new blender",
      transcript: "POV: you finally tried the thing everyone recommends.",
    });
    expect(out.hook).toBe("POV: you finally tried the thing everyone recommends.");
  });

  it("produces byte-identical values to the enrich pipeline's own steps 2 + 3", () => {
    const captions = [
      "day in my life as a nurse",
      "3 tips for better sleep",
      "before and after my kitchen reno",
      "just a normal caption with no cues",
      "",
      null,
    ];
    for (const caption of captions) {
      const hook = extractHook(null, caption);
      expect(fastFields({ caption })).toEqual({
        hook,
        format: heuristicFormat({ hook, caption, transcript: null }),
      });
    }
  });

  it("never returns an `enrichedAt` — the row must stay claimable by the background pass", () => {
    // Guards the single most dangerous possible regression here: stamping
    // enrichedAt in the fast path would silently drop EVERY video out of the
    // ASR + embedding pipeline while looking like a success.
    expect(Object.keys(fastFields({ caption: "x" })).sort()).toEqual([
      "format",
      "hook",
    ]);
  });
});
