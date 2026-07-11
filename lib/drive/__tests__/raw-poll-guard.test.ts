/**
 * resolveRawPollFolderId — the ULTRA RAW-poll gate. The RAW footage signal must
 * ONLY poll a genuine RAW inbox, and ONLY for Ultra creators. These are the
 * negative fences: a non-Ultra folder, an unset/blank RAW id, or a RAW id that
 * aliases the main or READY folder must ALL return null (skip) so the poll never
 * lists — let alone signals on — the wrong folder.
 */
import { describe, it, expect } from "vitest";
import { resolveRawPollFolderId } from "@/lib/drive/va-working-hours";

const base = { folderId: "main", rawFolderId: "raw", readyFolderId: "ready" };

describe("resolveRawPollFolderId — Ultra-only RAW footage gate", () => {
  it("ULTRA with a distinct RAW folder → returns it (happy path)", () => {
    expect(resolveRawPollFolderId(base, true)).toBe("raw");
  });

  it("NON-Ultra creator → null (the RAW poll never runs for a brand creator)", () => {
    expect(resolveRawPollFolderId(base, false)).toBeNull();
  });

  it("rawFolderId null → null (creator never configured a RAW inbox)", () => {
    expect(
      resolveRawPollFolderId(
        { folderId: "main", rawFolderId: null, readyFolderId: "ready" },
        true,
      ),
    ).toBeNull();
  });

  it("rawFolderId blank/whitespace → null (OAuth-stub shape, not a real folder)", () => {
    expect(
      resolveRawPollFolderId(
        { folderId: "main", rawFolderId: "   ", readyFolderId: "ready" },
        true,
      ),
    ).toBeNull();
  });

  it("rawFolderId === main folderId → null (aliases the importer's main folder)", () => {
    expect(
      resolveRawPollFolderId(
        { folderId: "same", rawFolderId: "same", readyFolderId: "ready" },
        true,
      ),
    ).toBeNull();
  });

  it("rawFolderId === readyFolderId → null (aliases the READY export folder)", () => {
    expect(
      resolveRawPollFolderId(
        { folderId: "main", rawFolderId: "ready", readyFolderId: "ready" },
        true,
      ),
    ).toBeNull();
  });

  it("readyFolderId null but RAW distinct from main → still polls (READY paused, RAW live)", () => {
    // READY import fail-closes with no readyFolderId, but footage in RAW must
    // still ping editors — the RAW poll is deliberately independent of READY.
    expect(
      resolveRawPollFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: null },
        true,
      ),
    ).toBe("raw");
  });
});
