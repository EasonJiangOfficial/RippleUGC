// @vitest-environment jsdom
/**
 * PageHeader (plan unit 0.2) — the four shapes the eight surveyed pages
 * actually use, plus the one thing that is easy to lose in a refactor: the
 * title must be the page's real `<h1>` (a `<div>` that merely looks like one
 * breaks every screen-reader landmark and heading-jump on the page).
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SVGProps } from "react";
import { PageHeader } from "@/components/ui/PageHeader";

afterEach(cleanup);

// Lucide icons spread every prop onto the <svg>; the stub must too, or the
// aria-hidden assertions below would pass vacuously.
const Icon = (props: SVGProps<SVGSVGElement>) => <svg data-testid="icon" {...props} />;

describe("PageHeader", () => {
  it("stays server safe when a server page passes a Lucide icon component", () => {
    // /billing passes CreditCard from a server component. A client directive
    // here makes that function prop fail RSC serialization before render.
    const source = readFileSync(join(__dirname, "..", "PageHeader.tsx"), "utf8");
    expect(source).not.toMatch(/^\s*["']use client["']\s*;/);
  });

  it("renders the title as a real level-1 heading at the PAGE-TITLE size, not a display size", () => {
    render(<PageHeader title="Settings" />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Settings");
    // ⚠️ RE-EXPRESSED 2026-08-28. This asserted `text-heading-1`, which
    // app/globals.css defines as 48px at weight 700 — and that file's own type
    // scale classes it as a DISPLAY role, one of only three allowed past the
    // 590 weight ceiling BECAUSE they are 40px and up. A page title is the top
    // of a working screen, not a display moment, so every one of this
    // primitive's consumers shouted. Owner, looking at /roadmap: *"On this page
    // why is there a huge-ass bold font?"*
    //
    // 32/400 is also what the already-shipped screens use (/pricing/decide
    // hand-rolls exactly that), so this moves the primitive TO the de-facto
    // standard rather than inventing another size.
    expect(h1.className).toContain("text-heading-2");
    expect(h1.className).not.toContain("text-heading-1");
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

  it("lets the actions block SHRINK instead of pushing the page sideways", () => {
    // OWNER, 2026-08-08, /dashboard at a narrow viewport: "if I decrease the
    // viewport width the refresh veiews button goes off screen".
    //
    // The actions block used to carry `shrink-0`. Per CSS Flexbox §9.3 a
    // wrapped line holds either items that all FIT or exactly ONE item that
    // does not, so `flex-shrink` on this block can only ever apply in that
    // second case. `shrink-0` therefore bought nothing on desktop and meant
    // exactly one thing at narrow widths: this block is allowed to be wider
    // than the viewport. /dashboard puts a 6-option range selector, a refresh
    // button and a counter in here, so it was.
    render(
      <PageHeader
        title="Dashboard"
        actions={<button type="button">Refresh views</button>}
      />,
    );
    const row = screen.getByRole("button", { name: "Refresh views" })
      .parentElement!;
    expect(row.className).not.toContain("shrink-0");
    expect(row.className).toContain("min-w-0");
    // …and it degrades by WRAPPING, never by stacking into a column.
    expect(row.className).toContain("flex-wrap");
    expect(row.className).not.toContain("flex-col");
  });

  it("keeps the header itself a wrapping row, so actions drop to their own line", () => {
    const { container } = render(
      <PageHeader title="Dashboard" actions={<button type="button">Go</button>} />,
    );
    const header = container.querySelector("header")!;
    expect(header.className).toContain("flex-wrap");
    expect(header.className).not.toContain("flex-col");
    // The title column must stay shrinkable or the actions can never win room.
    expect(
      screen.getByRole("heading", { level: 1 }).parentElement!.className,
    ).toContain("min-w-0");
  });

  it("renders a leading icon and keeps it out of the accessible name", () => {
    render(<PageHeader title="Today's runsheet" icon={Icon} />);
    expect(screen.getByTestId("icon").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Today's runsheet");
  });
});
