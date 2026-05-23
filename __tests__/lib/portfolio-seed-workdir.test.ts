/**
 * Tests for `seedWorkdirSkills` — the step that copies the custom skills
 * the portfolio generation worker needs into the workdir BEFORE spawning
 * the Claude Code CLI.
 *
 * Why this exists: the worker creates a fresh `/tmp/portfolio-...` workdir
 * whose ancestors contain no `.claude/skills/`. Without seeding, the CLI
 * only sees its built-in skills and `/ugc-portfolio-maker` is "not in the
 * list of available skills" — the run finishes cleanly with no `./out`.
 *
 * These tests run against a real on-disk fixture (not the real repo, to
 * keep the test hermetic) using `os.tmpdir()`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  PORTFOLIO_SKILL_NAMES,
  seedWorkdirSkills,
} from "@/lib/portfolio/seed-workdir";
import { isGenerationError } from "@/lib/portfolio/generation-error";

interface Fixture {
  repoRoot: string;
  workdir: string;
}

const ALL_SKILLS = [...PORTFOLIO_SKILL_NAMES];

/** Build a fake repo root with all required skills present on disk. */
function makeFixture(opts?: { omitSkills?: readonly string[] }): Fixture {
  const omit = new Set(opts?.omitSkills ?? []);
  const base = path.join(
    tmpdir(),
    `seed-workdir-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const repoRoot = path.join(base, "repo");
  const workdir = path.join(base, "workdir");
  mkdirSync(repoRoot, { recursive: true });
  mkdirSync(workdir, { recursive: true });
  const skillsRoot = path.join(repoRoot, ".claude", "skills");
  mkdirSync(skillsRoot, { recursive: true });
  for (const name of ALL_SKILLS) {
    if (omit.has(name)) continue;
    const skillDir = path.join(skillsRoot, name);
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---\nname: ${name}\n---\n\n# ${name}\n`,
    );
  }
  return { repoRoot, workdir };
}

let cleanups: string[] = [];

beforeEach(() => {
  cleanups = [];
});

afterEach(() => {
  for (const dir of cleanups) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function track(fx: Fixture): Fixture {
  // Clean the parent of both repoRoot + workdir (they share a base).
  cleanups.push(path.dirname(fx.repoRoot));
  return fx;
}

describe("seedWorkdirSkills", () => {
  it("copies every required skill into <workdir>/.claude/skills/", () => {
    const fx = track(makeFixture());
    const result = seedWorkdirSkills({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
    });

    expect(result.seeded).toEqual(ALL_SKILLS);
    for (const name of ALL_SKILLS) {
      const skillMd = path.join(
        fx.workdir,
        ".claude",
        "skills",
        name,
        "SKILL.md",
      );
      expect(existsSync(skillMd)).toBe(true);
      const body = readFileSync(skillMd, "utf8");
      expect(body).toContain(`name: ${name}`);
    }
  });

  it("returns the absolute path to the seeded .claude/skills dir", () => {
    const fx = track(makeFixture());
    const result = seedWorkdirSkills({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
    });
    expect(result.destSkillsDir).toBe(
      path.join(fx.workdir, ".claude", "skills"),
    );
  });

  it("preserves nested files (e.g. data/, reference/)", () => {
    const fx = track(makeFixture());
    // Add a nested file the way the real ui-ux-pro-max skill has a data/ dir.
    const dataDir = path.join(
      fx.repoRoot,
      ".claude",
      "skills",
      "ui-ux-pro-max",
      "data",
    );
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path.join(dataDir, "colors.csv"), "name,hex\nblue,#00f\n");

    seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });

    const copied = path.join(
      fx.workdir,
      ".claude",
      "skills",
      "ui-ux-pro-max",
      "data",
      "colors.csv",
    );
    expect(existsSync(copied)).toBe(true);
    expect(readFileSync(copied, "utf8")).toBe("name,hex\nblue,#00f\n");
  });

  it("throws GenerationError('BRIEF_BUILD', ...) when a required skill source is missing", () => {
    const fx = track(makeFixture({ omitSkills: ["critique", "bolder"] }));
    let thrown: unknown = null;
    try {
      seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    if (!isGenerationError(thrown)) return;
    expect(thrown.phase).toBe("BRIEF_BUILD");
    expect(thrown.message).toContain("critique");
    expect(thrown.message).toContain("bolder");
    // No partial seed should have happened (pre-flight check runs first).
    expect(
      existsSync(
        path.join(
          fx.workdir,
          ".claude",
          "skills",
          "ugc-portfolio-maker",
          "SKILL.md",
        ),
      ),
    ).toBe(false);
  });

  it("throws BRIEF_BUILD when a skill source is a file, not a directory", () => {
    const fx = track(makeFixture({ omitSkills: ["bolder"] }));
    // Replace the missing skill with a regular file at the skill path.
    writeFileSync(
      path.join(fx.repoRoot, ".claude", "skills", "bolder"),
      "not a directory",
    );
    let thrown: unknown = null;
    try {
      seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    if (!isGenerationError(thrown)) return;
    expect(thrown.phase).toBe("BRIEF_BUILD");
    expect(thrown.message).toMatch(/bolder.*not a directory/);
  });

  it("throws BRIEF_BUILD when a skill directory is missing SKILL.md", () => {
    const fx = track(makeFixture({ omitSkills: ["critique"] }));
    // Build a skill dir with no SKILL.md — common malformed case.
    mkdirSync(path.join(fx.repoRoot, ".claude", "skills", "critique"), {
      recursive: true,
    });
    let thrown: unknown = null;
    try {
      seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    if (!isGenerationError(thrown)) return;
    expect(thrown.phase).toBe("BRIEF_BUILD");
    expect(thrown.message).toMatch(/critique.*missing SKILL\.md/);
  });

  it("throws BRIEF_BUILD when a skill's SKILL.md is a symlink (safety)", () => {
    const fx = track(makeFixture({ omitSkills: ["bolder"] }));
    // Build a real skill dir but make SKILL.md a symlink to an outside file.
    const skillDir = path.join(fx.repoRoot, ".claude", "skills", "bolder");
    mkdirSync(skillDir, { recursive: true });
    const externalFile = path.join(tmpdir(), `seed-external-${Date.now()}.md`);
    writeFileSync(externalFile, "leaked");
    cleanups.push(externalFile);
    symlinkSync(externalFile, path.join(skillDir, "SKILL.md"));
    let thrown: unknown = null;
    try {
      seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    if (!isGenerationError(thrown)) return;
    expect(thrown.phase).toBe("BRIEF_BUILD");
    expect(thrown.message).toMatch(/bolder.*SKILL\.md.*symlink/);
    // Nothing got seeded.
    expect(
      existsSync(path.join(fx.workdir, ".claude", "skills", "bolder")),
    ).toBe(false);
  });

  it("throws BRIEF_BUILD when a skill source is a symlink (safety)", () => {
    const fx = track(makeFixture({ omitSkills: ["bolder"] }));
    // Point the missing skill at /tmp (an unrelated dir) via a symlink.
    const target = path.join(tmpdir(), "seed-symlink-target");
    mkdirSync(target, { recursive: true });
    cleanups.push(target);
    writeFileSync(path.join(target, "SKILL.md"), "---\nname: bolder\n---\n");
    symlinkSync(
      target,
      path.join(fx.repoRoot, ".claude", "skills", "bolder"),
    );
    let thrown: unknown = null;
    try {
      seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    if (!isGenerationError(thrown)) return;
    expect(thrown.phase).toBe("BRIEF_BUILD");
    expect(thrown.message).toMatch(/bolder.*symlink/);
    // And nothing got copied into the workdir.
    expect(
      existsSync(path.join(fx.workdir, ".claude", "skills", "bolder")),
    ).toBe(false);
  });

  it("aggregates multiple malformed sources into a single error message", () => {
    const fx = track(makeFixture({ omitSkills: ["critique", "bolder"] }));
    // critique → directory missing SKILL.md
    mkdirSync(path.join(fx.repoRoot, ".claude", "skills", "critique"), {
      recursive: true,
    });
    // bolder → file, not a directory
    writeFileSync(
      path.join(fx.repoRoot, ".claude", "skills", "bolder"),
      "not a directory",
    );
    let thrown: unknown = null;
    try {
      seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    if (!isGenerationError(thrown)) return;
    expect(thrown.phase).toBe("BRIEF_BUILD");
    expect(thrown.message).toContain("critique");
    expect(thrown.message).toContain("bolder");
    expect(thrown.message).toMatch(/malformed/);
  });

  it("throws GenerationError('BRIEF_BUILD', ...) when the workdir does not exist", () => {
    const fx = track(makeFixture());
    rmSync(fx.workdir, { recursive: true, force: true });
    let thrown: unknown = null;
    try {
      seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    if (!isGenerationError(thrown)) return;
    expect(thrown.phase).toBe("BRIEF_BUILD");
    expect(thrown.message).toMatch(/workdir does not exist/i);
  });

  it("honors the skills override (subset)", () => {
    const fx = track(makeFixture());
    const result = seedWorkdirSkills({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
      skills: ["ugc-portfolio-maker"],
    });
    expect(result.seeded).toEqual(["ugc-portfolio-maker"]);
    expect(
      existsSync(
        path.join(
          fx.workdir,
          ".claude",
          "skills",
          "ugc-portfolio-maker",
          "SKILL.md",
        ),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(fx.workdir, ".claude", "skills", "critique", "SKILL.md"),
      ),
    ).toBe(false);
  });

  it("is safe to run after a scaffold copy (does not disturb scaffold files)", () => {
    const fx = track(makeFixture());
    // Pretend the worker already copied the Astro scaffold in.
    const scaffoldFile = path.join(fx.workdir, "package.json");
    writeFileSync(scaffoldFile, '{"name":"scaffold"}');
    const srcDir = path.join(fx.workdir, "src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      path.join(srcDir, "tokens.css"),
      ":root { --primary: 0 0 0; }",
    );

    seedWorkdirSkills({ repoRoot: fx.repoRoot, workdir: fx.workdir });

    expect(readFileSync(scaffoldFile, "utf8")).toBe('{"name":"scaffold"}');
    expect(readFileSync(path.join(srcDir, "tokens.css"), "utf8")).toBe(
      ":root { --primary: 0 0 0; }",
    );
    // And the skill is still there.
    expect(
      existsSync(
        path.join(
          fx.workdir,
          ".claude",
          "skills",
          "ugc-portfolio-maker",
          "SKILL.md",
        ),
      ),
    ).toBe(true);
  });
});

describe("PORTFOLIO_SKILL_NAMES", () => {
  it("lists the six skills the worker's prompt chain depends on", () => {
    // If this list changes, the `.gitignore` re-include block AND the
    // worker Dockerfile must be updated in lockstep — pin it explicitly.
    expect(PORTFOLIO_SKILL_NAMES).toEqual([
      "ugc-portfolio-maker",
      "ui-ux-pro-max",
      "design-taste-frontend",
      "critique",
      "bolder",
      "overdrive",
    ]);
  });

  it("includes overdrive (the maximalist statement-piece reviewer)", () => {
    // Pin this independently so a casual reorder of the array can't drop
    // overdrive without a test failure — it's the newest skill and is
    // therefore most at risk of accidental removal.
    expect(PORTFOLIO_SKILL_NAMES).toContain("overdrive");
  });
});

describe("integration — repo's real .claude/skills/ resolves cleanly", () => {
  it("the live repo has every required skill on disk (vendored, tracked)", () => {
    // process.cwd() is the project root when vitest runs (`npm test`).
    const repoRoot = process.cwd();
    const skillsRoot = path.join(repoRoot, ".claude", "skills");
    for (const name of ALL_SKILLS) {
      const skillMd = path.join(skillsRoot, name, "SKILL.md");
      expect(
        existsSync(skillMd),
        `expected ${skillMd} to exist (vendored skill required by worker/portfolio.ts)`,
      ).toBe(true);
    }
  });

  it("seedWorkdirSkills succeeds against the real repo into a temp workdir", () => {
    const workdir = path.join(
      tmpdir(),
      `seed-real-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(workdir, { recursive: true });
    cleanups.push(workdir);
    const result = seedWorkdirSkills({ repoRoot: process.cwd(), workdir });
    expect(result.seeded).toEqual(ALL_SKILLS);
    // Sanity-check: the entrypoint skill landed where Claude Code will look.
    const dest = path.join(
      workdir,
      ".claude",
      "skills",
      "ugc-portfolio-maker",
      "SKILL.md",
    );
    expect(existsSync(dest)).toBe(true);
    const body = readFileSync(dest, "utf8");
    expect(body).toMatch(/name:\s*ugc-portfolio-maker/);
  });
});

