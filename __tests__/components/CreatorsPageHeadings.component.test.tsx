// @vitest-environment jsdom
/**
 * CREATORS-PAGE HEADING + BAND PARITY — the two defects the whole suite could
 * not see, because both are about what a HUMAN PERCEIVES, not what renders.
 *
 * Found by screenshotting production and reading the heading order out of the
 * DOM:
 *
 *   F1 · /brand/creators announced "Invite creators" TWICE in a row — once as
 *        a page section heading (eyebrow "GROW") and again as the shared
 *        card's OWN <h2>. The card grew that heading when it was extracted
 *        during the roster unification; the brand page kept its wrapper. Every
 *        existing test mocks the invite card away, so nothing could see it.
 *   F2 · /community/creators had NO section heading over the roster at all and
 *        buried its KPI tiles BELOW the invite card, so the page read
 *        H1 → invite → …, while brand read H1 → tiles → invite → "Creator
 *        performance". Same feature, two readings.
 *
 * WHAT THIS FILE PINS, and how it is derived:
 *  - the HEADING OUTLINE (level + text, in DOM order) is read off the RENDERED
 *    trees of the two real pages and compared to EACH OTHER. Nothing is a
 *    restated string list, so a copy change that lands on both sides passes and
 *    a copy change that lands on one fails.
 *  - no heading TEXT repeats within a page (F1's signature).
 *  - the KPI band exists on both, sits ABOVE the invite surface on both, and
 *    the two tile sets differ by EXACTLY the money tile — whose label is read
 *    from the shared money contract (lib/org/creator-sort.ts via
 *    components/org/OrgCreatorsKpiRow) rather than typed here.
 *
 * CRUCIALLY, unlike __tests__/components/CreatorsRosterParity.component.test.tsx,
 * this file renders the REAL components/org/OrgInviteCreatorsCard. A mocked
 * invite card cannot show you that the page said its title twice.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import {
  BRAND_ONLY_CREATOR_KPI_LABEL,
} from "@/components/org/OrgCreatorsKpiRow";
import { CREATORS_VIEW_TITLE } from "@/components/org/CreatorsSectionHeader";
import { CREATORS_VIEWS } from "@/components/org/CreatorsViewToggle";
import type { OrgRosterCreator } from "@/lib/org/roster-row";

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

const { stableToast } = vi.hoisted(() => ({
  stableToast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => stableToast }));

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

// Closed on both lenses in every scenario below, so it contributes nothing to
// either outline; stubbed for determinism only.
vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: () => null,
}));

// NOTE: components/org/OrgInviteCreatorsCard is deliberately NOT mocked.

import BrandCreatorsPage from "@/app/brand/creators/page";
import CommunityCreatorsPage from "@/app/community/creators/page";

/** One row in the shared roster contract; `money=false` is the community lens. */
function row(id: string, money: boolean): OrgRosterCreator {
  const base: OrgRosterCreator = {
    id,
    creatorId: id,
    name: id,
    email: money ? `${id}@ex.com` : null,
    image: null,
    username: "handle",
    totalViews: 1200,
    videoCount: 3,
    connectedAccountCount: 1,
    platforms: ["INSTAGRAM"],
    accounts: [{ platform: "INSTAGRAM", username: "handle", profileUrl: null }],
    about: { headline: "Headline", bio: "Bio" },
    portfolioUrl: "/creators/portfolio",
    publicProfileUrl: "/creators/public",
    deals: [{ campaignName: "Campaign", brandName: "Brand" }],
    joinedAt: "2024-01-01T00:00:00.000Z",
    status: null,
    tracker: {
      light: null,
      startDate: null,
      milestone: null,
      notes: null,
      phase: null,
    },
    latestEntry: null,
  };
  if (money) base.totalPaid = 4200;
  return base;
}

/**
 * Serve BOTH lenses' GETs identically — including the two invite endpoints the
 * REAL card calls, so the card renders its full titled body on both sides.
 */
function stubFetch(rows: unknown[]) {
  // The pages call `res.json()`; the invite card reads bodies through
  // lib/safe-json, which calls `res.text()`. Serve BOTH or the card silently
  // renders its zero-state and the "real card" claim below goes vacuous.
  const body = (value: unknown) => ({
    ok: true,
    json: async () => value,
    text: async () => JSON.stringify(value),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/creators")) return body({ creators: rows });
      if (u.includes("/invites")) {
        return body({ invites: [], inviteCode: "CODE1234", viewerRole: "OWNER" });
      }
      if (u.includes("/campaign")) return body({ inviteCode: "CODE1234" });
      if (u.includes("member-statuses")) return body({ statuses: [] });
      if (u.includes("tracker-phases")) return body({ phases: [] });
      return body({});
    }),
  );
}

const LENSES = [
  { kind: "brand" as const, Page: BrandCreatorsPage, money: true },
  { kind: "community" as const, Page: CommunityCreatorsPage, money: false },
];

/** The page's heading OUTLINE, straight off the rendered tree. */
function outline(): { level: number; text: string }[] {
  return Array.from(
    document.querySelectorAll<HTMLHeadingElement>("h1,h2,h3,h4,h5,h6"),
  ).map((h) => ({
    level: Number(h.tagName.slice(1)),
    text: (h.textContent ?? "").replace(/\s+/g, " ").trim(),
  }));
}

/** The KPI band, and its tiles read as {label, value} off the tree. */
function kpiBands(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-testid='creators-kpi-row']"),
  );
}

function kpiTiles(band: HTMLElement): { label: string; value: string }[] {
  return Array.from(band.children).map((tile) => ({
    label: (tile.querySelector("span")?.textContent ?? "").trim(),
    value: (tile.querySelector("p")?.textContent ?? "").trim(),
  }));
}

/**
 * Mount one lens over a two-creator roster and wait for BOTH async surfaces to
 * settle — the roster AND the real invite card's code — so the outline is read
 * off a fully-landed page on both sides rather than a race.
 */
async function mount(lens: (typeof LENSES)[number]) {
  stubFetch([row("ada", lens.money), row("bo", lens.money)]);
  render(<lens.Page />);
  await screen.findByText("ada");
  await screen.findByText("CODE1234");
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Creators pages · one heading per band, the SAME bands on both lenses", () => {
  it("the two lenses render the IDENTICAL heading outline", async () => {
    await mount(LENSES[0]);
    const brand = outline();
    cleanup();
    await mount(LENSES[1]);
    const community = outline();

    // Non-vacuous: an outline this walker failed to find would compare equal
    // to another empty one, which is the classic guard-that-cannot-fail.
    expect(brand.length).toBeGreaterThanOrEqual(4);
    expect(brand).toEqual(community);
    // …and it really is a document outline: exactly one H1, everything else
    // below it.
    expect(brand.filter((h) => h.level === 1)).toHaveLength(1);
    expect(brand[0].level).toBe(1);
  });

  it.each(LENSES)(
    "$kind says each heading exactly ONCE — no band announced twice",
    async (lens) => {
      await mount(lens);
      const texts = outline().map((h) => h.text);
      const seen = new Set<string>();
      const repeated = texts.filter((t) => {
        if (seen.has(t)) return true;
        seen.add(t);
        return false;
      });
      // F1: the brand page used to emit "Invite creators" as a section heading
      // AND the shared card emitted it again immediately below.
      expect(repeated).toEqual([]);
      expect(texts.length).toBeGreaterThanOrEqual(4);
    },
  );

  it.each(LENSES)(
    "$kind heads the roster band with the shared section title",
    async (lens) => {
      await mount(lens);
      // Derived from the shared header's own contract, not typed here.
      expect(
        outline().map((h) => h.text),
      ).toContain(CREATORS_VIEW_TITLE[CREATORS_VIEWS[0]]);
    },
  );

  it.each(LENSES)(
    "$kind re-titles the band when the view flips, and still says it once",
    async (lens) => {
      await mount(lens);
      fireEvent.click(screen.getByRole("tab", { name: CREATORS_VIEWS[1] }));

      const texts = outline().map((h) => h.text);
      expect(texts).toContain(CREATORS_VIEW_TITLE[CREATORS_VIEWS[1]]);
      expect(texts).not.toContain(CREATORS_VIEW_TITLE[CREATORS_VIEWS[0]]);
      expect(new Set(texts).size).toBe(texts.length);
    },
  );

  it("the tracker view's outline is identical on both lenses too", async () => {
    const byLens: Record<string, { level: number; text: string }[]> = {};
    for (const lens of LENSES) {
      cleanup();
      await mount(lens);
      fireEvent.click(screen.getByRole("tab", { name: CREATORS_VIEWS[1] }));
      byLens[lens.kind] = outline();
    }
    expect(byLens.brand.length).toBeGreaterThanOrEqual(4);
    expect(byLens.brand).toEqual(byLens.community);
  });
});

describe("Creators pages · the KPI band, money aside", () => {
  it.each(LENSES)("$kind renders exactly one KPI band", async (lens) => {
    await mount(lens);
    expect(kpiBands()).toHaveLength(1);
    expect(kpiTiles(kpiBands()[0]).length).toBeGreaterThanOrEqual(3);
  });

  it.each(LENSES)(
    "$kind puts the band ABOVE the invite surface and the roster band",
    async (lens) => {
      await mount(lens);
      const band = kpiBands()[0];
      const headings = Array.from(
        document.querySelectorAll<HTMLHeadingElement>("h1,h2,h3,h4,h5,h6"),
      );
      // The invite surface identifies itself by its OWN heading — the very
      // one the brand page used to duplicate.
      const invite = headings.find((h) => /invite creators/i.test(h.textContent ?? ""));
      const rosterBand = headings.find(
        (h) => (h.textContent ?? "").trim() === CREATORS_VIEW_TITLE[CREATORS_VIEWS[0]],
      );
      expect(invite).toBeTruthy();
      expect(rosterBand).toBeTruthy();
      for (const later of [invite!, rosterBand!]) {
        expect(
          band.compareDocumentPosition(later) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    },
  );

  it("the two bands differ by EXACTLY the money tile", async () => {
    await mount(LENSES[0]);
    const brand = kpiTiles(kpiBands()[0]);
    cleanup();
    await mount(LENSES[1]);
    const community = kpiTiles(kpiBands()[0]);

    const labels = (t: typeof brand) => t.map((x) => x.label);
    // The money tile's label comes from the shared money contract.
    expect(labels(brand)).toContain(BRAND_ONLY_CREATOR_KPI_LABEL);
    expect(labels(community)).not.toContain(BRAND_ONLY_CREATOR_KPI_LABEL);
    // Strip it and the two bands are the SAME band, label for label AND in the
    // same order — the community side used to differ in count, wording and
    // position all at once.
    expect(
      labels(brand).filter((l) => l !== BRAND_ONLY_CREATOR_KPI_LABEL),
    ).toEqual(labels(community));
    expect(labels(community).length).toBeGreaterThanOrEqual(3);
  });

  it("the community band is MONEY-FREE (CR-8)", async () => {
    await mount(LENSES[1]);
    const band = kpiBands()[0];
    expect(band.textContent ?? "").not.toContain("$");
    expect(band.textContent ?? "").not.toMatch(/paid/i);
    // …and the money tile really is money on the other side.
    cleanup();
    await mount(LENSES[0]);
    const moneyTile = kpiTiles(kpiBands()[0]).find(
      (t) => t.label === BRAND_ONLY_CREATOR_KPI_LABEL,
    );
    expect(moneyTile?.value).toMatch(/^\$/);
  });

  it("the shared tiles carry the same FIGURES on both lenses", async () => {
    // Same rows in, same numbers out: the community page used to format its
    // creator count with String() while brand used the compact formatter.
    await mount(LENSES[0]);
    const brand = kpiTiles(kpiBands()[0]).filter(
      (t) => t.label !== BRAND_ONLY_CREATOR_KPI_LABEL,
    );
    cleanup();
    await mount(LENSES[1]);
    expect(kpiTiles(kpiBands()[0])).toEqual(brand);
  });
});

describe("Creators pages · the invite surface owns its title, once", () => {
  it.each(LENSES)(
    "$kind mounts the REAL shared invite card and heads it once",
    async (lens) => {
      await mount(lens);
      // The real card's body — proof it is the real component, not a marker.
      expect(screen.getByText("Invite Code")).toBeInTheDocument();
      const inviteHeadings = outline().filter((h) =>
        /^invite creators$/i.test(h.text),
      );
      expect(inviteHeadings).toHaveLength(1);
    },
  );

  it("the card's title element is INSIDE the card, not a page wrapper", async () => {
    await mount(LENSES[0]);
    const heading = screen
      .getAllByRole("heading")
      .find((h) => /^invite creators$/i.test(h.textContent ?? ""))!;
    // The card heads itself with the code field in the SAME container; a page
    // wrapper heading would have the card as a sibling, not an ancestor of the
    // code field.
    const codeLabel = screen.getByText("Invite Code");
    expect(heading.parentElement?.parentElement?.contains(codeLabel)).toBe(true);
  });
});
