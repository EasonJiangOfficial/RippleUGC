/**
 * `/review/harness/*` is a DEV-ONLY visual-verification surface, and nothing
 * upstream keeps it out of production:
 *   - `lib/route-classification.ts` classifies the whole `/review` prefix as
 *     PUBLIC, and `middleware.ts` gates only /editor, /va, /brand, /admin and
 *     the creator prefixes — `/review` is in none of them.
 * So the ONLY kill switch is `if (process.env.NODE_ENV === "production")
 * notFound();` inside each harness route, and it is a per-file copy-paste that
 * nothing enforced. `app/review/harness/creator-roadmap-home/page.tsx` was the
 * one file of 132 that never got the line, so a production build served it to
 * any anonymous visitor.
 *
 * Two tests, because the class matters more than the one file:
 *   1. the attack itself — GET the page under NODE_ENV=production and prove it
 *      404s instead of rendering, for both of its ?state= worlds;
 *   2. the ratchet — every harness page on disk is covered, so the 133rd
 *      harness cannot ship unguarded. Coverage may come from the page OR from
 *      an ancestor layout, so folding all 132 copies into
 *      `app/review/harness/layout.tsx` later stays green.
 *
 * Why this matters beyond mock roadmap steps: `app/review/harness/dossier/
 * real-data.ts` holds VERBATIM production rows (creator names, captions,
 * media.rippleugc.com CDN paths). The guard is what holds that back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

class NotFoundError extends Error {
  constructor() {
    super("NEXT_NOT_FOUND");
    this.name = "NotFoundError";
  }
}
const notFoundMock = vi.fn(() => {
  throw new NotFoundError();
});
vi.mock("next/navigation", () => ({ notFound: () => notFoundMock() }));

import CreatorRoadmapHomeHarnessPage from "@/app/review/harness/creator-roadmap-home/page";

const HARNESS_DIR = path.join(process.cwd(), "app", "review", "harness");
const GUARD = 'process.env.NODE_ENV === "production"';

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the creator-roadmap-home harness is unreachable in production", () => {
  for (const state of [undefined, "material"]) {
    it(`404s an anonymous production GET (?state=${state ?? ""})`, async () => {
      vi.stubEnv("NODE_ENV", "production");
      await expect(
        CreatorRoadmapHomeHarnessPage({
          searchParams: Promise.resolve({ state }),
        }),
      ).rejects.toThrow(NotFoundError);
      expect(notFoundMock).toHaveBeenCalledTimes(1);
    });
  }

  it("still renders under next dev (the guard is not a takedown)", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await expect(
      CreatorRoadmapHomeHarnessPage({ searchParams: Promise.resolve({}) }),
    ).resolves.toBeTruthy();
    expect(notFoundMock).not.toHaveBeenCalled();
  });
});

/** Every `page.tsx` under app/review/harness, as absolute paths. */
function harnessPages(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...harnessPages(full));
    else if (entry === "page.tsx") out.push(full);
  }
  return out;
}

/** The page itself, plus every layout.tsx from its dir up to the harness root. */
function guardSources(pageFile: string): string[] {
  const sources = [pageFile];
  for (let dir = path.dirname(pageFile); ; dir = path.dirname(dir)) {
    sources.push(path.join(dir, "layout.tsx"));
    if (dir === HARNESS_DIR) break;
  }
  return sources;
}

describe("every /review/harness page carries the production kill switch", () => {
  const pages = harnessPages(HARNESS_DIR);

  it("finds the harness pages at all (guards against an empty-set pass)", () => {
    expect(pages.length).toBeGreaterThan(100);
  });

  it.each(pages.map((p) => path.relative(process.cwd(), p)))(
    "%s is gated out of production",
    (rel) => {
      const covered = guardSources(path.join(process.cwd(), rel)).some((f) => {
        try {
          return readFileSync(f, "utf8").includes(GUARD);
        } catch {
          return false; // no layout.tsx at this level
        }
      });
      expect(covered).toBe(true);
    },
  );
});
