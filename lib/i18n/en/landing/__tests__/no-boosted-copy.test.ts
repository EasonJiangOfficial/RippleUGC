/**
 * THE LANDING CATALOGUE CARRIES NO BOOSTED COPY, IN ANY LOCALE.
 *
 * Owner, 2026-10-21: *"turn off boosted posting across the board"*,
 * *"boosted posting no longer exists, boosted campaigns no longer exist"*.
 * The landing page, the pricing flow and the cards render from this
 * catalogue, so a boosted key or a boosted sentence here is boosted copy on
 * the live site. Owner vocabulary: never "premium".
 */
import { describe, expect, it } from "vitest";

import { landing as en } from "@/lib/i18n/en/landing";
import { landing as hi } from "@/lib/i18n/hi/landing";
import { landing as id } from "@/lib/i18n/id/landing";
import { landing as tl } from "@/lib/i18n/tl/landing";
import { landing as ur } from "@/lib/i18n/ur/landing";

const LOCALES = { hi, id, tl, ur } as const;
/** "boosted" as the four other catalogues spell it, plus the English. */
const BOOSTED_WORD = /boost|premium|swello|बूस्ट|بوسٹ|phone farm|real phones/i;

describe("no boosted copy on the landing", () => {
  it("the English catalogue has no key matching /boost/i", () => {
    expect(Object.keys(en).filter((k) => /boost/i.test(k))).toEqual([]);
  });

  it("no English value says boosted, premium or phone farm", () => {
    const hits = Object.entries(en).filter(([, v]) => BOOSTED_WORD.test(v));
    expect(hits).toEqual([]);
  });

  it("no translated value says boosted either", () => {
    for (const [name, cat] of Object.entries(LOCALES)) {
      const hits = Object.entries(cat).filter(([, v]) => BOOSTED_WORD.test(String(v)));
      expect(hits, name).toEqual([]);
    }
  });

  it("every locale's landing key set equals English's — nothing deleted in one language only", () => {
    const want = Object.keys(en).sort();
    for (const [name, cat] of Object.entries(LOCALES)) {
      expect(Object.keys(cat).sort(), name).toEqual(want);
    }
  });

  // 2026-10-23 ruling ("make sure lite plan is still a thing"): Lite is a card
  // again, so its lines exist; none of them sells credits.
  it("the Lite card has its lines back, and none of them names credits", () => {
    const lite = Object.entries(en).filter(([k]) => /^plan\.(line|not)\.lite\./.test(k));
    expect(lite.length).toBeGreaterThan(0);
    expect(lite.filter(([, v]) => /credit/i.test(v))).toEqual([]);
  });
});
