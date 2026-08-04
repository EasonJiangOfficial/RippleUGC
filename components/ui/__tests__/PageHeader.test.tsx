// @vitest-environment jsdom
/**
 * PageHeader (plan unit 0.2) — the four shapes the eight surveyed pages
 * actually use, plus the one thing that is easy to lose in a refactor: the
 * title must be the page's real `<h1>` (a `<div>` that merely looks like one
 * breaks every screen-reader landmark and heading-jump on the page).
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { SVGProps } from "react";
import { PageHeader } from "@/components/ui/PageHeader";

afterEach(cleanup);

// Lucide icons spread every prop onto the <svg>; the stub must too, or the
// aria-hidden assertions below would pass vacuously.
const Icon = (props: SVGProps<SVGSVGElement>) => <svg data-testid="icon" {...props} />;

describe("PageHeader", () => {
  it("renders the title as a real level-1 heading at the spec's page-title size", () => {
    render(<PageHeader title="Settings" />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Settings");
    expect(h1.className).toContain("text-heading-1");
  });

  it("accepts a ReactNode title, so a page can emphasise one word", () => {
    render(
      <PageHeader
        title={
          <>
            Your <em data-testid="em">team</em>
          </>
        }
      />,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your team");
    expect(screen.getByTestId("em")).toBeTruthy();
  });

  it("renders the description and the actions slot", () => {
    render(
      <PageHeader
        title="Escrow"
        description="Balances, rollout and ledger activity."
        actions={<button type="button">Refresh</button>}
      />,
    );
    expect(screen.getByText("Balances, rollout and ledger activity.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("omits description and actions entirely when not given", () => {
    render(<PageHeader title="Inbox" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).parentElement!.children).toHaveLength(1);
  });

  it("renders a leading icon and keeps it out of the accessible name", () => {
    render(<PageHeader title="Today's runsheet" icon={Icon} />);
    expect(screen.getByTestId("icon").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Today's runsheet");
  });
});
