// @vitest-environment jsdom
import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { SwelloInstagramSettings } from "../SwelloInstagramSettings";
it("shows the named reason when Boosted Instagram is unavailable", () => {
  render(<SwelloInstagramSettings accountId="a" username="handle" value={false} onChange={() => {}} available={false} facebookAvailable={false} linkState="not_linked" />);
  expect(screen.getByRole("alert").textContent).toMatch(/not linked to Boosted posting yet/);
  expect(screen.getByRole("checkbox", { name: "Standard Instagram Reel" }).getAttribute("aria-checked")).toBe("false");
});
