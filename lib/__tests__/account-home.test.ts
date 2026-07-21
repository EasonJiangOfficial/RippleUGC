import { describe, it, expect } from "vitest";
import { resolveAccountHomePath } from "@/lib/account-home";

describe("resolveAccountHomePath", () => {
  it("routes BRAND org accounts to brand or community dashboards", () => {
    expect(
      resolveAccountHomePath({ role: "BRAND", orgType: "BRAND" }),
    ).toBe("/brand/dashboard");
    expect(
      resolveAccountHomePath({ role: "BRAND", orgType: "COMMUNITY" }),
    ).toBe("/community/dashboard");
  });

  it("routes VA staff to /va/dashboard before coaching-account logic", () => {
    expect(
      resolveAccountHomePath({
        role: "CREATOR",
        isCoachingAccount: true,
        teamMemberships: [{ role: "VA", orgType: "BRAND" }],
      }),
    ).toBe("/va/dashboard");
  });

  it("routes EDITOR staff to /editor/dashboard", () => {
    expect(
      resolveAccountHomePath({
        role: "CREATOR",
        teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
      }),
    ).toBe("/editor/dashboard");
  });

  it("routes coaching accounts to their org dashboard", () => {
    expect(
      resolveAccountHomePath({
        role: "CREATOR",
        isCoachingAccount: true,
        teamMemberships: [{ role: "MANAGER", orgType: "COMMUNITY" }],
      }),
    ).toBe("/community/dashboard");
  });

  it("defaults creators to /posts/create (Auto Posting)", () => {
    expect(resolveAccountHomePath({ role: "CREATOR" })).toBe("/posts/create");
  });
});
