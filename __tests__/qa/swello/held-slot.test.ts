/**
 * QA-FIXTURE: a held Boosted fixture slot always clears the save door's held
 * floor (HELD_BOOSTED_MIN_LEAD_MS, 4h10m, #1802) and stays in the posting
 * window, at any time of day. Pure: the clock is injected, no database.
 */
import { expect, it } from "vitest";
import { HELD_BOOSTED_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import { boostedSlot, H, heldSlot } from "./helpers/boosted-lifecycle";

const etHour = (date: Date) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(date));
const AT_0624_ET = Date.parse("2026-10-19T10:24:00Z");
const AT_2330_ET = Date.parse("2026-10-20T03:30:00Z");

it("the old fixture, boostedSlot(4h) at 06:24 ET, lands under the held floor (the 25 red tests)", () => {
  expect(+boostedSlot(4 * H, AT_0624_ET) - AT_0624_ET).toBeLessThan(HELD_BOOSTED_MIN_LEAD_MS);
});

it.each([["06:24 ET", AT_0624_ET], ["23:30 ET", AT_2330_ET], ["now", Date.now()]])("heldSlot at %s clears the floor and sits in the window", (_label, from) => {
  const slot = heldSlot(from);
  expect(+slot - from).toBeGreaterThan(HELD_BOOSTED_MIN_LEAD_MS);
  expect(etHour(slot)).toBeGreaterThanOrEqual(10);
  expect(etHour(slot)).toBeLessThanOrEqual(22);
  expect(+slot % (5 * 60_000)).toBe(0);
});
