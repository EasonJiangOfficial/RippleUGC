import { expect, it } from "vitest";
import { boostedUnavailableCopy } from "../unavailable-copy";
it("tells the creator the real reason and the next step", () => {
  expect(boostedUnavailableCopy("not_linked")).toMatch(/not linked to Boosted posting yet.*Discord/);
  expect(boostedUnavailableCopy("not_ready")).toMatch(/not activated this account yet.*Discord/);
  expect(boostedUnavailableCopy(null)).toMatch(/Refresh the page.*Discord/);
  expect(boostedUnavailableCopy(undefined)).not.toMatch(/eligible account/);
});
