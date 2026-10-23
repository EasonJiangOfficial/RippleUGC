/**
 * Partner analytics env gate — same absent/blank contract as the handoff sheet.
 * An unset or whitespace-only secret is "not configured", never a half-call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PARTNER_ANALYTICS_ENV_VARS,
  getPartnerAnalyticsConfig,
  missingPartnerAnalyticsEnvVars,
} from "../config";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("missingPartnerAnalyticsEnvVars", () => {
  it("lists both required names in a fixed order", () => {
    expect(PARTNER_ANALYTICS_ENV_VARS).toEqual([
      "PARTNER_ANALYTICS_API_URL",
      "PARTNER_ANALYTICS_API_TOKEN",
    ]);
  });

  it.each(["", "   ", undefined])(
    "treats empty/whitespace/absent as missing (%j)",
    (value) => {
      if (value === undefined) {
        delete process.env.PARTNER_ANALYTICS_API_URL;
        delete process.env.PARTNER_ANALYTICS_API_TOKEN;
      } else {
        vi.stubEnv("PARTNER_ANALYTICS_API_URL", value);
        vi.stubEnv("PARTNER_ANALYTICS_API_TOKEN", value);
      }
      expect(missingPartnerAnalyticsEnvVars()).toEqual([
        "PARTNER_ANALYTICS_API_URL",
        "PARTNER_ANALYTICS_API_TOKEN",
      ]);
    },
  );

  it("returns only the blank name when the other is set", () => {
    vi.stubEnv("PARTNER_ANALYTICS_API_URL", "https://partner.example/api");
    vi.stubEnv("PARTNER_ANALYTICS_API_TOKEN", "   ");
    expect(missingPartnerAnalyticsEnvVars()).toEqual([
      "PARTNER_ANALYTICS_API_TOKEN",
    ]);
  });

  it("returns [] when both are present and non-blank", () => {
    vi.stubEnv("PARTNER_ANALYTICS_API_URL", "https://partner.example/api");
    vi.stubEnv("PARTNER_ANALYTICS_API_TOKEN", "tok");
    expect(missingPartnerAnalyticsEnvVars()).toEqual([]);
  });
});

describe("getPartnerAnalyticsConfig", () => {
  it("reports configured:false with the missing names", () => {
    delete process.env.PARTNER_ANALYTICS_API_URL;
    delete process.env.PARTNER_ANALYTICS_API_TOKEN;
    expect(getPartnerAnalyticsConfig()).toEqual({
      configured: false,
      missing: ["PARTNER_ANALYTICS_API_URL", "PARTNER_ANALYTICS_API_TOKEN"],
    });
  });

  it("trims the values it returns", () => {
    vi.stubEnv("PARTNER_ANALYTICS_API_URL", "  https://partner.example/api  ");
    vi.stubEnv("PARTNER_ANALYTICS_API_TOKEN", "  tok  ");
    expect(getPartnerAnalyticsConfig()).toEqual({
      configured: true,
      value: {
        apiUrl: "https://partner.example/api",
        apiToken: "tok",
      },
    });
  });
});
