import { describe, expect, it } from "vitest";
import { marketplace as tl } from "@/lib/i18n/tl/marketplace";
import { marketplace as id } from "@/lib/i18n/id/marketplace";
import { marketplace as hi } from "@/lib/i18n/hi/marketplace";
import { marketplace as ur } from "@/lib/i18n/ur/marketplace";

// A missed deadline does not automatically re-pool AND refund. Each locale
// must give the creator the same choice as English and state the lost pay.
describe("localized editor deadline choices", () => {
  it.each([
    ["tl", tl, ["creator ang magpapasya", "buksan muli", "kanselahin", "Hindi ka mababayaran"]],
    ["id", id, ["kreator memilih", "membuka kembali", "membatalkan", "tidak mendapat bayaran"]],
    ["hi", hi, ["क्रिएटर तय करेगा", "फिर से खोले", "रद्द करे", "भुगतान नहीं मिलेगा"]],
    ["ur", ur, ["کریئیٹر فیصلہ کرے گا", "دوبارہ کھولے", "منسوخ کرے", "معاوضہ نہیں ملے گا"]],
  ] as const)("%s describes the choice and lost pay", (_locale, catalog, phrases) => {
    for (const phrase of phrases) expect(catalog["claimed.deadlineNote"]).toContain(phrase);
  });
});
