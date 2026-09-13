// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProviderScheduleTimes } from "../ProviderScheduleTimes";
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("scopes a posted observation and link to Instagram, not its requested Facebook crosspost", () => {
  render(<ProviderScheduleTimes times={[{ time: "2026-09-08T12:17:00Z", label: "INSTAGRAM + FACEBOOK (shared time)", status: "posted", permalink: "https://www.instagram.com/reel/abc/", facebookCrosspost: true }]} />);
  expect(screen.getByText(/Instagram: posted/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "View Instagram post" })).toBeInTheDocument();
  expect(screen.getByText("Facebook crosspost requested; publication unconfirmed.")).toBeInTheDocument();
  expect(document.querySelectorAll("time")).toHaveLength(1);
});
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
it("distinguishes both 1:30 AM instants across the Pacific DST fallback", () => {
  const Formatter = Intl.DateTimeFormat;
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function(locale, options) { return new Formatter(locale, { ...options, timeZone: "America/Los_Angeles" }); });
  render(<ProviderScheduleTimes times={[{ time: "2026-11-01T08:30:00Z", label: "Before fallback" }, { time: "2026-11-01T09:30:00Z", label: "After fallback" }]} />);
  const times = [...document.querySelectorAll("time")];
  expect(times.map(time => time.textContent)).toEqual(["Nov 1, 2026, 1:30 AM PDT", "Nov 1, 2026, 1:30 AM PST"]);
  expect(times.map(time => time.dateTime)).toEqual(["2026-11-01T08:30:00Z", "2026-11-01T09:30:00Z"]);
});
it("renders the local calendar day across a UTC date boundary", () => {
  const Formatter = Intl.DateTimeFormat;
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function(locale, options) { return new Formatter(locale, { ...options, timeZone: "America/Los_Angeles" }); });
  render(<ProviderScheduleTimes times={[{ time: "2026-09-13T00:10:00Z" }]} />);
  expect(document.querySelector("time")).toHaveTextContent("Sep 12, 2026, 5:10 PM PDT");
});
