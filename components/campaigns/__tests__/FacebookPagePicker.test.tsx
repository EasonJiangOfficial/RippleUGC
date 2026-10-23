// @vitest-environment jsdom
/**
 * The deal page's Facebook Page picker (owner 2026-10-22: "there should be a
 * selector of which one for each ugc deal").
 *
 * Pinned: every Page is listed and a Page on another deal reads "On {deal}"
 * and cannot be picked; no Page on the deal → the "Which Page for this deal?"
 * prompt; pending posts on the current Page lock the switch with one chip;
 * nothing to choose between → the plain row, as before.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  FacebookPagePicker,
  type FacebookPageOption,
} from "@/components/campaigns/FacebookPagePicker";

const PAGES: FacebookPageOption[] = [
  { id: "p1", username: "Silqé Brush", campaignId: "deal-B" },
  { id: "p2", username: "Eason.business", campaignId: null },
  { id: "p3", username: "Studio Page", campaignId: "deal-A", campaign: { id: "deal-A", name: "Summer Drop" } },
];
const CURRENT = { id: "p1", username: "Silqé Brush", provider: "POST_FOR_ME", expired: false };

describe("FacebookPagePicker", () => {
  it("lists every Page; a Page on another deal reads 'On {deal}' and is disabled", () => {
    render(
      <FacebookPagePicker dealId="deal-B" pages={PAGES} current={CURRENT} pendingCount={0} open onSelect={() => {}} />,
    );
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "SSilqé Brush",
      "EEason.business",
      "SStudio PageOn Summer Drop",
    ]);
    expect(options[2].getAttribute("aria-disabled")).toBe("true");
    expect(options[1].getAttribute("aria-disabled")).toBeNull();
  });

  it("with no Page on the deal it is the 'Which Page for this deal?' prompt", () => {
    render(
      <FacebookPagePicker dealId="deal-B" pages={PAGES.slice(1)} current={null} pendingCount={0} onSelect={() => {}} />,
    );
    expect(screen.getByTestId("facebook-page-picker").textContent).toContain(
      "Which Page for this deal?",
    );
  });

  it("pending posts on the current Page lock the switch and say so once", () => {
    render(
      <FacebookPagePicker dealId="deal-B" pages={PAGES} current={CURRENT} pendingCount={2} onSelect={() => {}} />,
    );
    expect(screen.getByTestId("facebook-page-picker").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("facebook-page-switch-blocked").textContent).toBe(
      "2 scheduled posts use this Page",
    );
  });

  it("no lock chip when there is no other free Page to switch to", () => {
    render(
      <FacebookPagePicker
        dealId="deal-B"
        pages={[PAGES[0], PAGES[2]]}
        current={CURRENT}
        pendingCount={2}
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByTestId("facebook-page-switch-blocked")).toBeNull();
  });

  it("only one Page → the plain row, no picker", () => {
    const onSelect = vi.fn();
    render(
      <FacebookPagePicker dealId="deal-B" pages={[PAGES[0]]} current={CURRENT} pendingCount={0} onSelect={onSelect} />,
    );
    expect(screen.queryByTestId("facebook-page-picker")).toBeNull();
    expect(screen.getByText("Silqé Brush")).toBeTruthy();
  });
});
