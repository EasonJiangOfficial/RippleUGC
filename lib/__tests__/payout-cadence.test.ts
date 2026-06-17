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
  PAYOUT_CADENCE_LABELS,
} from "@/lib/payout-cadence";

describe("PAYOUT_CADENCE_LABELS", () => {
  it("offers cadences in order Weekly → Bi-weekly → Monthly → Specific days", () => {
    // Shortest → longest cycle, with the custom days-of-month option last so
    // the settings selector renders the options in pay-frequency order.
    expect([...PAYOUT_CADENCE_LABELS]).toEqual([
      "Weekly",
      "Bi-weekly",
      "Monthly",
      "Specific days",
    ]);
  });

  it("includes Bi-weekly as a selectable option", () => {
    expect(PAYOUT_CADENCE_LABELS).toContain("Bi-weekly");
  });

  it("every label maps to a valid Campaign.payCycleFrequency enum", () => {
    expect(PAYOUT_CADENCE_LABELS.map(cadenceLabelToEnum)).toEqual([
      "WEEKLY",
      "BIWEEKLY",
      "MONTHLY",
      "DAYS_OF_MONTH",
    ]);
  });
});

describe("cadenceLabelToEnum", () => {
  it("maps Weekly → WEEKLY", () => {
    expect(cadenceLabelToEnum("Weekly")).toBe("WEEKLY");
  });

  it("maps Bi-weekly → BIWEEKLY", () => {
    expect(cadenceLabelToEnum("Bi-weekly")).toBe("BIWEEKLY");
  });

  it("maps Monthly → MONTHLY", () => {
    expect(cadenceLabelToEnum("Monthly")).toBe("MONTHLY");
  });

  it("maps Specific days → DAYS_OF_MONTH", () => {
    expect(cadenceLabelToEnum("Specific days")).toBe("DAYS_OF_MONTH");
  });
});

describe("cadenceEnumToLabel", () => {
  it("maps WEEKLY → Weekly", () => {
    expect(cadenceEnumToLabel("WEEKLY")).toBe("Weekly");
  });

  it("maps BIWEEKLY → Bi-weekly", () => {
    expect(cadenceEnumToLabel("BIWEEKLY")).toBe("Bi-weekly");
  });

  it("maps MONTHLY → Monthly", () => {
    expect(cadenceEnumToLabel("MONTHLY")).toBe("Monthly");
  });

  it("maps DAYS_OF_MONTH → Specific days", () => {
    expect(cadenceEnumToLabel("DAYS_OF_MONTH")).toBe("Specific days");
  });

  it("falls back to Monthly for null / undefined / NONE / unknown values", () => {
    expect(cadenceEnumToLabel(null)).toBe("Monthly");
    expect(cadenceEnumToLabel(undefined)).toBe("Monthly");
    expect(cadenceEnumToLabel("NONE")).toBe("Monthly");
    expect(cadenceEnumToLabel("garbage")).toBe("Monthly");
  });

  it("round-trips all supported labels", () => {
    expect(cadenceEnumToLabel(cadenceLabelToEnum("Weekly"))).toBe("Weekly");
    expect(cadenceEnumToLabel(cadenceLabelToEnum("Bi-weekly"))).toBe(
      "Bi-weekly",
    );
    expect(cadenceEnumToLabel(cadenceLabelToEnum("Monthly"))).toBe("Monthly");
    expect(cadenceEnumToLabel(cadenceLabelToEnum("Specific days"))).toBe(
      "Specific days",
    );
  });
});
