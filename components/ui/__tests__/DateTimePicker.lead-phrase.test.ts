import { describe, expect, it } from "vitest";
import { leadPhrase } from "@/components/ui/DateTimePicker";
import { BOOSTED_MIN_LEAD_MINUTES, HELD_BOOSTED_MIN_LEAD_MINUTES } from "@/lib/scheduling/lead-time";

describe("leadPhrase", () => {
  it("reads the Boosted floors as hours, never as a pile of minutes", () => {
    expect(leadPhrase(BOOSTED_MIN_LEAD_MINUTES)).toBe("3 hours");
    expect(leadPhrase(HELD_BOOSTED_MIN_LEAD_MINUTES)).toBe("4 hours 10 minutes");
    expect(leadPhrase(60)).toBe("1 hour");
    expect(leadPhrase(61)).toBe("1 hour 1 minute");
    expect(leadPhrase(5)).toBe("5 minutes");
    expect(leadPhrase(1)).toBe("1 minute");
  });
});
