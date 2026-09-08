// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ProviderScheduleTimes } from "../ProviderScheduleTimes";
afterEach(cleanup);
it("omits empty or invalid legacy times entirely", () => {
  const { container } = render(<ProviderScheduleTimes times={[{ time: "invalid" }]} />);
  expect(container).toBeEmptyDOMElement();
});
it("shows each account's returned time without implying editing permission", () => {
  render(<ProviderScheduleTimes times={[{ time: "2026-09-08T12:17:00Z", label: "Instagram · @creator" }, { time: "2026-09-08T11:41:00Z", label: "TikTok · @creator" }]} />);
  expect(screen.getByText("Provider-chosen times")).toBeInTheDocument();
  expect(screen.getByText(/Instagram · @creator/)).toBeInTheDocument();
  expect(document.querySelectorAll("time")).toHaveLength(2);
  expect(screen.queryByRole("button")).toBeNull();
});
it("restricted times need no account fields and duplicates collapse", () => {
  const time = "2026-09-08T12:17:00Z";
  render(<ProviderScheduleTimes times={[{ time }, { time }]} />);
  expect(document.querySelectorAll("time")).toHaveLength(1);
  expect(document.body.textContent).not.toMatch(/undefined|account|@/);
});
it("links only a posted observation, not a queued row with an old URL", () => {
  const { rerender } = render(<ProviderScheduleTimes times={[{ time: "2026-09-08T12:17:00Z", status: "queued", permalink: "https://www.instagram.com/reel/abc/" }]} />);
  expect(screen.queryByRole("link")).toBeNull();
  rerender(<ProviderScheduleTimes times={[{ time: "2026-09-08T12:17:00Z", status: "posted", permalink: "https://www.instagram.com/reel/abc/" }]} />);
  expect(screen.getByRole("link", { name: "View post" })).toHaveAttribute("href", "https://www.instagram.com/reel/abc/");
});
