/**
 * Tests for the payout-cadence label <-> enum mapping used by the brand
 * settings "Payout cycle" selector. The selector persists via the existing
 * /api/brand/campaign PATCH, so the label MUST map to the exact
 * Campaign.payCycleFrequency enum value the API expects.
 */
import { describe, it, expect } from "vitest";
import {
  cadenceLabelToEnum,
  cadenceEnumToLabel,
} from "@/lib/payout-cadence";

describe("cadenceLabelToEnum", () => {
  it("maps Bi-weekly → BIWEEKLY", () => {
    expect(cadenceLabelToEnum("Bi-weekly")).toBe("BIWEEKLY");
  });

  it("maps Monthly → MONTHLY", () => {
    expect(cadenceLabelToEnum("Monthly")).toBe("MONTHLY");
  });
});

describe("cadenceEnumToLabel", () => {
  it("maps BIWEEKLY → Bi-weekly", () => {
    expect(cadenceEnumToLabel("BIWEEKLY")).toBe("Bi-weekly");
  });

  it("maps MONTHLY → Monthly", () => {
    expect(cadenceEnumToLabel("MONTHLY")).toBe("Monthly");
  });

  it("falls back to Monthly for null / NONE / WEEKLY / unknown values", () => {
    expect(cadenceEnumToLabel(null)).toBe("Monthly");
    expect(cadenceEnumToLabel(undefined)).toBe("Monthly");
    expect(cadenceEnumToLabel("NONE")).toBe("Monthly");
    expect(cadenceEnumToLabel("WEEKLY")).toBe("Monthly");
    expect(cadenceEnumToLabel("garbage")).toBe("Monthly");
  });

  it("round-trips both supported labels", () => {
    expect(cadenceEnumToLabel(cadenceLabelToEnum("Bi-weekly"))).toBe(
      "Bi-weekly",
    );
    expect(cadenceEnumToLabel(cadenceLabelToEnum("Monthly"))).toBe("Monthly");
  });
});
