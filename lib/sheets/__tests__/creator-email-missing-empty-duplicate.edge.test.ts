/**
 * Live staff sheet leftover `creator_email` — missing, empty, duplicate.
 *
 * The column is gone from HANDOFF_SHEET_HEADER_ROW. A live sheet may still
 * carry it. Align strips it on read. Pad writes "" so later cells do not shift.
 * Duplicate leftover headings must both be skipped.
 */
import { describe, expect, it } from "vitest";

import {
  HANDOFF_SHEET_HEADER_ROW,
  DROPPED_HANDOFF_COLUMNS,
  alignHandoffSheetRow,
  padHandoffAppendForLiveHeader,
  liveHandoffColumnLetter,
  findHandoffSheetHeaderMismatch,
  handoffSheetWritebackRange,
} from "@/lib/sheets/handoff-writer";

const CANONICAL = [...HANDOFF_SHEET_HEADER_ROW];

function canonicalValues(over: Partial<Record<string, string>> = {}): string[] {
  return HANDOFF_SHEET_HEADER_ROW.map((name) => over[name] ?? "");
}

function liveWithEmailAt(index: number, extra = 1): string[] {
  const live: string[] = [...CANONICAL];
  for (let i = 0; i < extra; i += 1) live.splice(index, 0, "creator_email");
  return live;
}

describe("sheet creator_email leftover — missing / empty / duplicate", () => {
  it("canonical header does not carry creator_email", () => {
    expect(DROPPED_HANDOFF_COLUMNS).toEqual(["creator_email"]);
    expect(HANDOFF_SHEET_HEADER_ROW.includes("creator_email" as never)).toBe(
      false,
    );
    // MOVED 2026-09-05 (29 -> 30): `slot_utc` appended at AD — see
    // lib/sheets/handoff-writer.ts's header docblock.
    expect(HANDOFF_SHEET_HEADER_ROW).toHaveLength(30);
  });

  it("missing creator_email: align and pad are no-ops and letters stay A–AC", () => {
    const row = canonicalValues({ creator_name: "Ozzy", platform: "TikTok" });
    expect(alignHandoffSheetRow(row, CANONICAL)).toEqual(row);
    expect(padHandoffAppendForLiveHeader(row, CANONICAL)).toEqual(row);
    expect(findHandoffSheetHeaderMismatch(CANONICAL)).toBeNull();
    expect(liveHandoffColumnLetter("platform", CANONICAL)).toBe("C");
    expect(liveHandoffColumnLetter("ripple_status", CANONICAL)).toBe("O");
    expect(liveHandoffColumnLetter("handed_off", CANONICAL)).toBe("P");
  });

  it("empty leftover email cell is stripped on read and padded blank on write", () => {
    const live = liveWithEmailAt(2);
    const row = live.map((name) => {
      if (name === "creator_name") return "Ozzy";
      if (name === "creator_email") return "";
      if (name === "platform") return "TikTok";
      return "";
    });
    const aligned = alignHandoffSheetRow(row, live);
    expect(aligned).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length);
    expect(aligned[1]).toBe("Ozzy");
    expect(aligned[2]).toBe("TikTok");
    expect(aligned).not.toContain("@");

    const padded = padHandoffAppendForLiveHeader(
      canonicalValues({ creator_name: "Ozzy", platform: "TikTok" }),
      live,
    );
    expect(padded).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length + 1);
    expect(padded[2]).toBe("");
    expect(padded[3]).toBe("TikTok");
    expect(padded).not.toContain("creator@example.com");
    expect(liveHandoffColumnLetter("ripple_status", live)).toBe("P");
    expect(findHandoffSheetHeaderMismatch(live)).toBeNull();
  });

  it("whitespace-only leftover email cell is still dropped, never written back", () => {
    const live = liveWithEmailAt(2);
    const row = live.map((name) => {
      if (name === "creator_name") return "Ozzy";
      if (name === "creator_email") return "   ";
      if (name === "platform") return "TikTok";
      return "";
    });
    const aligned = alignHandoffSheetRow(row, live);
    expect(aligned).toEqual(
      expect.not.arrayContaining(["   ", "creator@example.com"]),
    );
    expect(aligned[2]).toBe("TikTok");
    expect(padHandoffAppendForLiveHeader(canonicalValues(), live)[2]).toBe("");
  });

  it("duplicate leftover creator_email columns: strip both, pad both, shift by two", () => {
    const live = liveWithEmailAt(2, 2);
    expect(live).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length + 2);
    expect(findHandoffSheetHeaderMismatch(live)).toBeNull();

    let n = 0;
    const row = live.map((name) => {
      if (name === "creator_name") return "Ozzy";
      if (name === "creator_email") {
        n += 1;
        return n === 1 ? "one@example.com" : "two@example.com";
      }
      if (name === "platform") return "TikTok";
      return "";
    });
    const aligned = alignHandoffSheetRow(row, live);
    expect(aligned).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length);
    expect(aligned[2]).toBe("TikTok");
    expect(aligned).not.toContain("one@example.com");
    expect(aligned).not.toContain("two@example.com");

    const padded = padHandoffAppendForLiveHeader(
      canonicalValues({ creator_name: "Ozzy", platform: "TikTok" }),
      live,
    );
    expect(padded).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length + 2);
    expect(padded[2]).toBe("");
    expect(padded[3]).toBe("");
    expect(padded[4]).toBe("TikTok");
    expect(liveHandoffColumnLetter("platform", live)).toBe("E");
    expect(liveHandoffColumnLetter("handed_off", live)).toBe("R");
    expect(handoffSheetWritebackRange("Scheduled")).toBe("Scheduled!A:AF");
  });

  it("leftover email at the start or end still pads a blank and keeps later cells honest", () => {
    const atStart = ["creator_email", ...CANONICAL];
    const startPad = padHandoffAppendForLiveHeader(
      canonicalValues({ platform: "TikTok" }),
      atStart,
    );
    expect(startPad[0]).toBe("");
    expect(startPad[3]).toBe("TikTok");
    expect(liveHandoffColumnLetter("platform", atStart)).toBe("D");
    expect(alignHandoffSheetRow(["pii@x.com", "", "Ozzy", "TikTok"], atStart)[2]).toBe(
      "TikTok",
    );

    const atEnd = [...CANONICAL, "creator_email"];
    const endPad = padHandoffAppendForLiveHeader(
      canonicalValues({ platform: "TikTok" }),
      atEnd,
    );
    expect(endPad[2]).toBe("TikTok");
    expect(endPad[endPad.length - 1]).toBe("");
    expect(liveHandoffColumnLetter("ripple_status", atEnd)).toBe("O");
    expect(liveHandoffColumnLetter("handed_off", atEnd)).toBe("P");
    expect(findHandoffSheetHeaderMismatch(atStart)).toBeNull();
    expect(findHandoffSheetHeaderMismatch(atEnd)).toBeNull();
  });
});
