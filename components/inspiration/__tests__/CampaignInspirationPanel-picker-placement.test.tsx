// @vitest-environment jsdom
/**
 * "Tracked competitors" — the campaign selector is built INTO the block.
 *
 * Owner, 2026-08, screenshot of /inspiration: "campaign selector should be
 * built into the block". The picker used to be <SectionHeader>'s `meta`,
 * floating to the right of the "Tracked competitors" heading and OUTSIDE the
 * card that starts at "Video Inspiration" — the card it actually scopes.
 *
 * The placement assertion here is deliberately class-free and testid-optional:
 * it compares the lowest common ancestor of the <select> and the "Video
 * Inspiration" heading against the section root. Under the OLD layout that
 * ancestor was the section root itself (picker and card were siblings); it now
 * has to be a strict descendant, i.e. some element inside the section contains
 * both. A re-float to the header would fail this without anyone having to
 * remember a class name.
 *
 * Two follow-on properties are pinned because the move could silently break
 * them: the strip sits outside the block's collapse animation (so the picker
 * survives collapsing the block), and the picker re-takes focus across the
 * key={selectedId} remount it triggers (otherwise keyboard selection dies
 * after the first arrow key).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileTap: _wt,
            whileHover: _wh,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

// Stub the video card so its own thumbnail fetch never runs.
vi.mock("@/components/campaigns/InspirationCard", () => ({
  InspirationCard: () => null,
}));

import { CampaignInspirationPanel } from "@/components/inspiration/CampaignInspirationPanel";

const CAMPAIGNS = [
  { id: "c1", name: "Spring launch" },
  { id: "c2", name: "Summer push" },
];

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (url: string) => {
    if (url === "/api/campaigns?excludeCommunities=1") {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (/^\/api\/campaigns\/[^/]+\/inspiration$/.test(url)) {
      return { ok: true, json: async () => ({ sources: [] }) } as Response;
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function ancestorsOf(el: Element): Element[] {
  const out: Element[] = [];
  let node = el.parentElement;
  while (node) {
    out.push(node);
    node = node.parentElement;
  }
  return out;
}

async function renderPanel() {
  const utils = render(<CampaignInspirationPanel />);
  await screen.findByText("Video Inspiration");
  return utils;
}

describe("CampaignInspirationPanel — campaign selector placement", () => {
  it("renders the picker inside the same element as the Video Inspiration header, not beside the section heading", async () => {
    const { container } = await renderPanel();

    const picker = container.querySelector("#campaign-picker");
    expect(picker).not.toBeNull();

    const heading = screen.getByText("Video Inspiration");
    const section = container.querySelector("section");
    expect(section).not.toBeNull();

    const lowestCommonAncestor = ancestorsOf(picker!).find((a) =>
      a.contains(heading),
    );
    expect(lowestCommonAncestor).toBeTruthy();
    // The old layout's answer to this was the <section> itself.
    expect(lowestCommonAncestor).not.toBe(section);
    expect(section!.contains(lowestCommonAncestor!)).toBe(true);
  });

  it("lands in the block's own control strip, above the collapsible body", async () => {
    const { container } = await renderPanel();
    const strip = screen.getByTestId("inspiration-header-accessory");
    expect(strip.contains(container.querySelector("#campaign-picker"))).toBe(
      true,
    );
  });

  it("stays reachable when the block is collapsed", async () => {
    const { container } = await renderPanel();
    // The header row is the block's collapse toggle.
    fireEvent.click(screen.getByText("Video Inspiration"));
    // Body is gone…
    expect(
      container.querySelector('input[placeholder*="username"]'),
    ).toBeNull();
    // …but the thing that scopes the whole block is not.
    expect(container.querySelector("#campaign-picker")).not.toBeNull();
  });

  it("still switches campaigns, and keeps focus across the remount it causes", async () => {
    const { container } = await renderPanel();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns/c1/inspiration");
    });

    // Keyboard only: focus the trigger, Enter opens the popup, ↓ moves to the
    // next deal, Enter picks it.
    const picker = container.querySelector<HTMLButtonElement>("#campaign-picker")!;
    picker.focus();
    fireEvent.keyDown(picker, { key: "Enter" });
    const current = await screen.findByRole("option", { name: "Spring launch" });
    await waitFor(() => expect(document.activeElement).toBe(current));
    fireEvent.keyDown(current, { key: "ArrowDown" });
    const next = screen.getByRole("option", { name: "Summer push" });
    await waitFor(() => expect(document.activeElement).toBe(next));
    fireEvent.keyDown(next, { key: "Enter" });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns/c2/inspiration");
    });

    const fresh = container.querySelector<HTMLButtonElement>("#campaign-picker")!;
    expect(fresh).toHaveTextContent("Summer push");
    // The trigger the user is operating was replaced by the remount; without
    // the re-focus, a keyboard user's next key goes nowhere.
    expect(document.activeElement).toBe(fresh);
  });
});

describe("CampaignInspirationPanel — simplified heading", () => {
  it("has no 'Your watchlist' eyebrow", async () => {
    await renderPanel();
    expect(screen.queryByText(/your watchlist/i)).toBeNull();
  });

  /**
   * ⛔ 2026-08-31: HE DID ASK, and this assertion is inverted rather than
   * deleted. The owner sent one screenshot per section captioned *"remove
   * this subtext"* / *"same with this"*. The title stays and now carries the
   * section on its own; the sentence must not grow back.
   */
  it("keeps the title, and NOT the description under it", async () => {
    const { container } = await renderPanel();
    expect(container.textContent).toContain("Tracked");
    expect(container.textContent).not.toContain(
      "Follow specific accounts per UGC deal.",
    );
  });
});
