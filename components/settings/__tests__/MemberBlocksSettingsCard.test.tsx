// @vitest-environment jsdom
/**
 * MemberBlocksSettingsCard — Settings → Member blocks (owner, 2026-08-08:
 * "allow managers to turn off or on what blocks students see").
 *
 * Modeled on SidebarItemsSettingsCard.test.tsx, which is the same shape:
 * GET-on-mount hydrates from a stored HIDDEN list, one Toggle per block with
 * checked = SHOWN (inverted vs. the stored array), Save PATCHes the
 * currently-hidden set back.
 *
 * DERIVED from lib/org/member-blocks.ts throughout — every loop is over
 * MEMBER_SURFACE_BLOCKS, so a block added there without a toggle here fails these tests
 * rather than shipping a key the settings UI cannot produce.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { MemberBlocksSettingsCard } from "@/components/settings/MemberBlocksSettingsCard";
import { MEMBER_SURFACE_BLOCKS } from "@/lib/org/member-blocks";

const fetchMock = vi.fn();
const patchBodies: Record<string, unknown>[] = [];

function stubFetch(getPayload: Record<string, unknown>) {
  fetchMock.mockImplementation((_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      patchBodies.push(JSON.parse(String(init.body)));
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({ ...getPayload, ...JSON.parse(String(init.body)) }),
      });
    }
    return Promise.resolve({
      ok: true,
      text: () => Promise.resolve(JSON.stringify(getPayload)),
    });
  });
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  patchBodies.length = 0;
  vi.stubGlobal("fetch", fetchMock);
});

describe("MemberBlocksSettingsCard · hydration", () => {
  it("renders one Toggle per shared block, all checked (shown) by default", async () => {
    stubFetch({ hiddenMemberBlocks: [] });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(MEMBER_SURFACE_BLOCKS.length).toBeGreaterThan(0);
    for (const block of MEMBER_SURFACE_BLOCKS) {
      const toggle = await screen.findByTestId(`member-block-${block.key}-toggle`);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    }
  });

  it("a stored hidden key renders its toggle UNCHECKED (inverse of the array)", async () => {
    const first = MEMBER_SURFACE_BLOCKS[0];
    stubFetch({ hiddenMemberBlocks: [first.key] });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    await waitFor(async () =>
      expect(
        (await screen.findByTestId(`member-block-${first.key}-toggle`)).getAttribute(
          "aria-checked",
        ),
      ).toBe("false"),
    );
    for (const block of MEMBER_SURFACE_BLOCKS.slice(1)) {
      expect(
        screen.getByTestId(`member-block-${block.key}-toggle`).getAttribute("aria-checked"),
      ).toBe("true");
    }
  });

  it("an UNKNOWN stored key is ignored — no stray toggle, nothing unchecked", async () => {
    stubFetch({ hiddenMemberBlocks: ["retiredBlock"] });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    for (const block of MEMBER_SURFACE_BLOCKS) {
      expect(
        (await screen.findByTestId(`member-block-${block.key}-toggle`)).getAttribute(
          "aria-checked",
        ),
      ).toBe("true");
    }
  });
});

describe("MemberBlocksSettingsCard · save", () => {
  it("switching a block OFF PATCHes exactly that key in hiddenMemberBlocks", async () => {
    const target = MEMBER_SURFACE_BLOCKS[0];
    stubFetch({ hiddenMemberBlocks: [] });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    const toggle = await screen.findByTestId(`member-block-${target.key}-toggle`);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: /save member blocks/i }));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0]).toEqual({ hiddenMemberBlocks: [target.key] });
  });

  it("hides NOTHING by default — an untouched save writes an empty array", async () => {
    stubFetch({ hiddenMemberBlocks: [] });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    await screen.findByTestId(`member-block-${MEMBER_SURFACE_BLOCKS[0].key}-toggle`);
    fireEvent.click(screen.getByRole("button", { name: /save member blocks/i }));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0]).toEqual({ hiddenMemberBlocks: [] });
  });

  it("never PATCHes any field but hiddenMemberBlocks (no coarse-flag stomping)", async () => {
    stubFetch({ hiddenMemberBlocks: [], showMemberCommunityAnalytics: false });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    await screen.findByTestId(`member-block-${MEMBER_SURFACE_BLOCKS[0].key}-toggle`);
    fireEvent.click(screen.getByRole("button", { name: /save member blocks/i }));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(Object.keys(patchBodies[0])).toEqual(["hiddenMemberBlocks"]);
  });
});

describe("MemberBlocksSettingsCard · the master toggle is disclosed, not duplicated", () => {
  it("shows the precedence note when showMemberCommunityAnalytics is OFF", async () => {
    stubFetch({ hiddenMemberBlocks: [], showMemberCommunityAnalytics: false });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    expect(
      await screen.findByTestId("member-blocks-master-off-note"),
    ).toBeTruthy();
  });

  it("no note when the master is ON (the per-block list is fully in charge)", async () => {
    stubFetch({ hiddenMemberBlocks: [], showMemberCommunityAnalytics: true });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    await screen.findByTestId(`member-block-${MEMBER_SURFACE_BLOCKS[0].key}-toggle`);
    expect(screen.queryByTestId("member-blocks-master-off-note")).toBeNull();
  });

  it("does NOT render a second 'show community analytics' switch", async () => {
    stubFetch({ hiddenMemberBlocks: [] });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    await screen.findByTestId(`member-block-${MEMBER_SURFACE_BLOCKS[0].key}-toggle`);
    // The coarse master keeps its ONE home on MemberDashboardVisibilityCard.
    expect(
      screen.queryByTestId("show-member-community-analytics-toggle"),
    ).toBeNull();
  });
});

describe("MemberBlocksSettingsCard · brand honesty + owner-only", () => {
  it("the BRAND mount says out loud that there is no member view into a brand", async () => {
    stubFetch({ hiddenMemberBlocks: [] });
    render(<MemberBlocksSettingsCard endpoint="/api/brand/settings" inert />);
    expect(await screen.findByTestId("member-blocks-inert-note")).toBeTruthy();
  });

  it("the COMMUNITY mount shows no such note (the blocks do act on it)", async () => {
    stubFetch({ hiddenMemberBlocks: [] });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" />);
    await screen.findByTestId(`member-block-${MEMBER_SURFACE_BLOCKS[0].key}-toggle`);
    expect(screen.queryByTestId("member-blocks-inert-note")).toBeNull();
  });

  it("disabled (non-owner) → every toggle and Save is inert, nothing PATCHes", async () => {
    stubFetch({ hiddenMemberBlocks: [] });
    render(<MemberBlocksSettingsCard endpoint="/api/community/settings" disabled />);
    const toggle = await screen.findByTestId(
      `member-block-${MEMBER_SURFACE_BLOCKS[0].key}-toggle`,
    );
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /save member blocks/i }));
    await new Promise((r) => setTimeout(r, 0));
    expect(patchBodies.length).toBe(0);
  });
});

describe("MemberBlocksSettingsCard · NO money toggle can be offered", () => {
  it("no rendered label or description names money", async () => {
    stubFetch({ hiddenMemberBlocks: [] });
    const { container } = render(
      <MemberBlocksSettingsCard endpoint="/api/community/settings" />,
    );
    await screen.findByTestId(`member-block-${MEMBER_SURFACE_BLOCKS[0].key}-toggle`);
    const text = (container.textContent ?? "").toLowerCase();
    for (const term of ["earning", "payout", "revenue", "$"]) {
      expect(text.includes(term), `"${term}" surfaced in the block card`).toBe(
        false,
      );
    }
  });
});
