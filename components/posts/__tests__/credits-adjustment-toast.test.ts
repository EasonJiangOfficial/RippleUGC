import { describe, expect, it } from "vitest";
import { accountsUpdatedToast } from "../credits-adjustment-toast";

describe("accountsUpdatedToast", () => {
  it("names a refund so a dropped platform is not a silent give-back", () => {
    expect(accountsUpdatedToast({ charged: 0, refunded: 1.5 })).toBe(
      "Accounts updated. 1.5 credits returned.",
    );
  });

  it("names a charge when a platform is added", () => {
    expect(accountsUpdatedToast({ charged: 0.5, refunded: 0 })).toBe(
      "Accounts updated. 0.5 credits charged.",
    );
  });

  it("falls back when nothing moved", () => {
    expect(accountsUpdatedToast()).toBe("Accounts updated!");
    expect(accountsUpdatedToast({ charged: 0, refunded: 0 })).toBe(
      "Accounts updated!",
    );
  });
});
