import { describe, expect, it } from "vitest";

import { planForPriceId } from "@/lib/stripe";

describe("planForPriceId", () => {
  it("maps all subscription price IDs to their plan", () => {
    expect(planForPriceId("price_1TbxdfFDeEerKtlLamF2v0dA")).toBe("PRO");
    expect(planForPriceId("price_1TbxdfFDeEerKtlLwFofFweL")).toBe("PRO");
    expect(planForPriceId("price_1Tbxf1FDeEerKtlLQs4LA7Sg")).toBe("MAX");
    expect(planForPriceId("price_1TbxfTFDeEerKtlLef8Em4Lj")).toBe("MAX");
    expect(planForPriceId("price_unknown")).toBeNull();
  });
});
