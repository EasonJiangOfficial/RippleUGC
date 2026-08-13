/**
 * `POST /api/campaigns/[id]/inspiration` is a PRODUCER of
 * `PublicCreator.username` — whatever its body schema accepts is created
 * verbatim by `resolvePublicCreatorIdentity`. Until 2026-07-27 it checked
 * only `min(1).max(60)`, which is how a whole pasted URL and ten display-name
 * strings became "handles" in production.
 *
 * These assert the REAL exported schema (not a copy), so the test cannot
 * drift from the route. Validation is the entire bug surface here — the
 * accepted string is handed straight to `prisma.publicCreator.create`.
 */
import { describe, it, expect } from "vitest";
import {
  addSourceSchema,
  INVALID_INSPIRATION_HANDLE_ERROR,
} from "@/app/api/campaigns/[id]/inspiration/route";
import { canonicalCreatorUsername } from "@/lib/inspiration/creator-identity";

function parse(username: string) {
  return addSourceSchema.safeParse({ username, platform: "INSTAGRAM" });
}

describe("inspiration addSourceSchema — handle validation", () => {
  it("REJECTS a whole pasted URL (the exact production row)", () => {
    const r = parse("https://www.instagram.com/reels/dysiwk2sotk/");
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.flatten().fieldErrors.username).toContain(
        INVALID_INSPIRATION_HANDLE_ERROR,
      );
    }
  });

  it.each([
    // Every non-handle-shaped IG/TikTok row measured in production 2026-07-27.
    "loki | fitness and health",
    "loki | study tips",
    "study hacks w mohammed",
    "maria :)",
    "dawn bro",
    "ryan vee",
    "edgar ceron",
    "paige p",
    "daniel mallari",
    "nikoo cool arts",
  ])("REJECTS the display-name string %p", (bad) => {
    expect(parse(bad).success).toBe(false);
  });

  it("REJECTS a Post-for-Me placeholder id", () => {
    expect(parse("spc_zN5IuhJMvD6U").success).toBe(false);
    expect(parse("sa_abc123").success).toBe(false);
  });

  it("REJECTS whitespace-only input", () => {
    expect(parse("   ").success).toBe(false);
  });

  it("ACCEPTS a real handle and canonicalizes it", () => {
    const r = parse("@Baio.Peter");
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.username).toBe("baio.peter");
  });

  it("ACCEPTS a handle with surrounding whitespace, trimming it", () => {
    const r = parse("  Lokiemployed  ");
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.username).toBe("lokiemployed");
  });

  it("still enforces the 60-character ceiling", () => {
    expect(parse("a".repeat(61)).success).toBe(false);
  });

  it("canonicalizes with the SAME fold the DB unique index uses", () => {
    // lower(btrim(strip-@)) — so a lookup can never disagree with the index.
    const r = parse("@NatGeo ");
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.username).toBe(canonicalCreatorUsername("@NatGeo "));
    }
  });
});
