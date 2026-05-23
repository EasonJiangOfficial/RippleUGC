/**
 * Tests for `seedDesignRefs` — the worker step that prunes the seeded
 * `.claude/skills/ugc-portfolio-maker/design-refs/` directory to just the
 * references picked for the current brief.
 *
 * Companion to `lib/portfolio/seed-design-refs.ts`. Uses an on-disk fixture
 * (real fs operations) so the test exercises the same code path the worker
 * will at job time.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import { seedDesignRefs } from "@/lib/portfolio/seed-design-refs";

interface CapturedLog {
  level: "info" | "warn";
  msg: string;
}

interface Fixture {
  base: string;
  repoRoot: string;
  workdir: string;
}

function makeFixture(opts: { refs: Record<string, string> }): Fixture {
  const base = path.join(
    tmpdir(),
    `seed-design-refs-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const repoRoot = path.join(base, "repo");
  const workdir = path.join(base, "workdir");

  // Source corpus (the repo's vendored refs).
  const srcRefsDir = path.join(
    repoRoot,
    ".claude",
    "skills",
    "ugc-portfolio-maker",
    "design-refs",
  );
  mkdirSync(srcRefsDir, { recursive: true });

  // Dest refs (mirroring what seedWorkdirSkills would have copied in).
  const destRefsDir = path.join(
    workdir,
    ".claude",
    "skills",
    "ugc-portfolio-maker",
    "design-refs",
  );
  mkdirSync(destRefsDir, { recursive: true });

  for (const [name, body] of Object.entries(opts.refs)) {
    writeFileSync(path.join(srcRefsDir, `${name}.md`), body);
    writeFileSync(path.join(destRefsDir, `${name}.md`), body);
  }

  return { base, repoRoot, workdir };
}

function makeLogger(): { logger: { info: (m: string) => void; warn: (m: string) => void }; logs: CapturedLog[] } {
  const logs: CapturedLog[] = [];
  return {
    logger: {
      info: (m) => logs.push({ level: "info", msg: m }),
      warn: (m) => logs.push({ level: "warn", msg: m }),
    },
    logs,
  };
}

let cleanups: string[] = [];

beforeEach(() => {
  cleanups = [];
});

afterEach(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function track(fx: Fixture): Fixture {
  cleanups.push(fx.base);
  return fx;
}

// Convenience: build a frontmatter-bearing markdown body for the fixture.
function refBody(slug: string, vibes: string[], niches: string[] = []): string {
  return `---
slug: ${slug}
title: ${slug}
vibes: [${vibes.join(", ")}]
niches: [${niches.join(", ")}]
---

# ${slug}
Body for ${slug}.
`;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("seedDesignRefs", () => {
  it("prunes the dest dir to just the picked refs", () => {
    const fx = track(
      makeFixture({
        refs: {
          linear: refBody("linear", ["MINIMAL", "DARK_MODE"], ["tech"]),
          notion: refBody("notion", ["MINIMAL", "PLAYFUL"], ["lifestyle"]),
          wired: refBody("wired", ["BOLD_EDITORIAL"], ["tech"]),
          ferrari: refBody("ferrari", ["LUXURY"], ["fashion"]),
        },
      }),
    );
    const { logger, logs } = makeLogger();

    const result = seedDesignRefs({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
      vibe: "MINIMAL",
      niche: "lifestyle",
      logger,
    });

    // notion wins the tie-break via niche overlap; linear comes second.
    expect(result.kept).toContain("notion");
    expect(result.kept.length).toBeGreaterThanOrEqual(1);
    expect(result.kept.length).toBeLessThanOrEqual(2);

    // Anything not kept must be pruned from disk.
    const onDisk = readdirSync(
      path.join(
        fx.workdir,
        ".claude",
        "skills",
        "ugc-portfolio-maker",
        "design-refs",
      ),
    );
    for (const file of onDisk) {
      const slug = file.replace(/\.md$/, "");
      expect(result.kept).toContain(slug);
    }

    // wired + ferrari should be pruned (different vibe).
    expect(result.pruned).toContain("wired");
    expect(result.pruned).toContain("ferrari");

    // Logger captured the kept set.
    const infoMsgs = logs.filter((l) => l.level === "info").map((l) => l.msg);
    expect(infoMsgs.some((m) => m.includes("kept"))).toBe(true);
  });

  it("is a no-op when the dest refs dir is missing", () => {
    const fx = track(makeFixture({ refs: {} }));
    // Delete the just-created dest dir to simulate the worker calling
    // seedDesignRefs before seedWorkdirSkills.
    rmSync(
      path.join(
        fx.workdir,
        ".claude",
        "skills",
        "ugc-portfolio-maker",
        "design-refs",
      ),
      { recursive: true, force: true },
    );
    const { logger, logs } = makeLogger();
    const result = seedDesignRefs({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
      vibe: "MINIMAL",
      logger,
    });
    expect(result.kept).toEqual([]);
    expect(logs.some((l) => l.level === "warn")).toBe(true);
  });

  it("handles a malformed ref file without throwing", () => {
    const fx = track(
      makeFixture({
        refs: {
          good: refBody("good", ["MINIMAL"], ["tech"]),
        },
      }),
    );
    // Drop a malformed file into the dest dir.
    writeFileSync(
      path.join(
        fx.workdir,
        ".claude",
        "skills",
        "ugc-portfolio-maker",
        "design-refs",
        "bad.md",
      ),
      "no frontmatter here",
    );
    // Also drop one into the SOURCE so the corpus loader has the chance
    // to skip it without crashing.
    writeFileSync(
      path.join(
        fx.repoRoot,
        ".claude",
        "skills",
        "ugc-portfolio-maker",
        "design-refs",
        "bad.md",
      ),
      "no frontmatter here",
    );

    const { logger } = makeLogger();
    expect(() =>
      seedDesignRefs({
        repoRoot: fx.repoRoot,
        workdir: fx.workdir,
        vibe: "MINIMAL",
        logger,
      }),
    ).not.toThrow();

    // The bad file should be pruned (not in the keep set) — the surviving
    // dir contains only `good.md`.
    const onDisk = readdirSync(
      path.join(
        fx.workdir,
        ".claude",
        "skills",
        "ugc-portfolio-maker",
        "design-refs",
      ),
    );
    expect(onDisk).toContain("good.md");
    expect(onDisk).not.toContain("bad.md");
  });
});
