// @vitest-environment jsdom
/**
 * The CLIENT half of posting maintenance mode.
 *
 * Every test here fails if the gating is removed. The last two are the ones
 * that matter most in the other direction: planning must stay open while
 * posting is paused, and an unwrapped tree must stay usable.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import React from "react";
import {
  PostingPausedProvider,
  PostingPausedNote,
  postingPausedControlProps,
  usePostingPaused,
} from "@/components/PostingPausedGate";
import { Button } from "@/components/ui/Button";
import { POSTING_PAUSED_MESSAGE } from "@/lib/posting/maintenance";

vi.mock("framer-motion", () => ({
  motion: new Proxy({}, { get: () => "div" }),
}));

function paused(ui: React.ReactNode) {
  return render(<PostingPausedProvider paused>{ui}</PostingPausedProvider>);
}
function live(ui: React.ReactNode) {
  return render(
    <PostingPausedProvider paused={false}>{ui}</PostingPausedProvider>,
  );
}

describe("Button requiresPosting — the publish controls close", () => {
  it("is really disabled, not just greyed, while posting is paused", () => {
    paused(<Button requiresPosting>Schedule Post</Button>);
    const btn = screen.getByRole("button", { name: "Schedule Post" });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute("aria-disabled", "true");
  });

  it("carries the reason a keyboard or screen-reader user can get at", () => {
    paused(<Button requiresPosting>Schedule Post</Button>);
    expect(screen.getByRole("button")).toHaveAttribute(
      "title",
      POSTING_PAUSED_MESSAGE,
    );
  });

  it("does not fire its onClick while paused", async () => {
    const onClick = vi.fn();
    paused(
      <Button requiresPosting onClick={onClick}>
        Post now
      </Button>,
    );
    screen.getByRole("button").click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("stays legible: it is never faded, it is re-plated", () => {
    // Fading a white-on-blue primary washes the label into the page. The
    // gate swaps in a flat neutral plate instead, in both themes.
    paused(<Button requiresPosting>Schedule Post</Button>);
    const cls = screen.getByRole("button").className;
    expect(cls).toContain("!opacity-100");
    // The ink is a TOKEN now, not `!text-neutral-600`. Same tier, same intent —
    // Button.tsx's own comment says it "was neutral-600/neutral-300" and that
    // the token clears AA on the disabled plate in BOTH themes (4.54:1 Day,
    // 6.06:1 Night), which the raw pair could not claim. The property this
    // case guards is unchanged: NEVER faded, always re-plated.
    expect(cls).toContain("!text-[var(--text-muted)]");
    expect(cls).toContain("!bg-[var(--field-disabled-bg)]");
    expect(cls).not.toMatch(/!opacity-(?!100)/);
    // NO `dark:` TWIN, AND THAT IS THE POINT. `--text-muted` already resolves
    // per theme, so the Night ink comes from the token, not from a second
    // raw class. This asserted `dark:!text-neutral-300` until 2026-08-26.
    expect(cls).not.toContain("dark:!text-neutral-300");
    // The variant's own `disabled:opacity-50` is still in the class list —
    // twMerge cannot see it as conflicting with an unprefixed `!opacity-100`.
    // It does not matter: `!important` wins whatever the order. Verified
    // rendered in e2e/visual/screenshots/posting-paused-gate--*.png.
  });

  it("is fully enabled once posting is live again", () => {
    live(<Button requiresPosting>Schedule Post</Button>);
    const btn = screen.getByRole("button");
    expect(btn).not.toBeDisabled();
    expect(btn).not.toHaveAttribute("aria-disabled");
  });
});

describe("planning stays open", () => {
  it("a button WITHOUT requiresPosting is untouched while posting is paused", () => {
    const onClick = vi.fn();
    paused(<Button onClick={onClick}>Save plan</Button>);
    const btn = screen.getByRole("button", { name: "Save plan" });
    expect(btn).not.toBeDisabled();
    expect(btn).not.toHaveAttribute("aria-disabled");
    btn.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("fail-safe direction is OPEN, never dark", () => {
  it("a requiresPosting button outside the provider stays clickable", () => {
    const onClick = vi.fn();
    render(
      <Button requiresPosting onClick={onClick}>
        Schedule Post
      </Button>,
    );
    const btn = screen.getByRole("button");
    expect(btn).not.toBeDisabled();
    btn.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("usePostingPaused defaults to false with no provider mounted", () => {
    function Probe() {
      return <span data-testid="probe">{String(usePostingPaused())}</span>;
    }
    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("false");
  });
});

describe("PostingPausedNote — the visible reason", () => {
  it("shows the same sentence the server returns", () => {
    paused(<PostingPausedNote />);
    expect(screen.getByTestId("posting-paused-note")).toHaveTextContent(
      POSTING_PAUSED_MESSAGE,
    );
    expect(screen.getByRole("note")).toBeInTheDocument();
  });

  it("renders nothing at all while posting is live", () => {
    live(<PostingPausedNote />);
    expect(screen.queryByTestId("posting-paused-note")).toBeNull();
  });

  it("uses no em dash (house copy rule)", () => {
    expect(POSTING_PAUSED_MESSAGE).not.toContain("—");
  });
});

describe("postingPausedControlProps — for controls that are not <Button>", () => {
  it("returns a real disabled state plus the reason while paused", () => {
    expect(postingPausedControlProps(true)).toEqual({
      disabled: true,
      "aria-disabled": true,
      "data-posting-paused": "true",
      title: POSTING_PAUSED_MESSAGE,
    });
  });

  it("returns nothing while posting is live, so call sites need no branch", () => {
    expect(postingPausedControlProps(false)).toEqual({});
  });
});

describe("the flag reaches the client from the server, with no second source", () => {
  it("app/layout.tsx wraps the tree in the provider with the server read", () => {
    const layout = require("node:fs").readFileSync("app/layout.tsx", "utf8");
    expect(layout).toContain(
      "<PostingPausedProvider paused={isPostingPaused()}>",
    );
  });

  it("the gate never reads an env var or calls an API in the browser", () => {
    const gate = require("node:fs").readFileSync(
      "components/PostingPausedGate.tsx",
      "utf8",
    );
    expect(gate).not.toContain("process.env");
    expect(gate).not.toContain("fetch(");
  });
});
