import { describe, it, expect } from "vitest";
import {
  buildEvenSpreadCustomTimes,
  customTimesJson,
} from "@/lib/drive/custom-times";

describe("buildEvenSpreadCustomTimes", () => {
  it("returns six evenly spaced slots for dailyVideos=6", () => {
    expect(buildEvenSpreadCustomTimes(6)).toEqual([
      "09:00",
      "11:00",
      "13:00",
      "15:00",
      "17:00",
      "19:00",
    ]);
  });

  it("serializes to JSON for DriveWatchFolder.customTimes", () => {
    expect(JSON.parse(customTimesJson(3))).toEqual(["09:00", "13:00", "17:00"]);
  });
});
