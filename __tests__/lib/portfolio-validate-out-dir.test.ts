/**
 * Tests for `validateOutDir` — the guard the worker runs after the Claude
 * CLI exits, before any cleanup or build. Rejects untrusted skill outputs
 * that try to escape the workdir (symlinks, regular files, paths whose
 * realpath resolves outside the workdir).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  isPathContained,
  validateDistDir,
  validateOutDir,
} from "@/lib/portfolio/validate-out-dir";
import { isGenerationError } from "@/lib/portfolio/generation-error";

interface Fixture {
  workdir: string;
  base: string;
}

function makeWorkdir(): Fixture {
  const base = path.join(
    tmpdir(),
    `validate-out-dir-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const workdir = path.join(base, "wd");
  mkdirSync(workdir, { recursive: true });
  return { workdir, base };
}

const cleanup: string[] = [];
beforeEach(() => {
  cleanup.length = 0;
});
afterEach(() => {
  for (const p of cleanup) {
    try {
      rmSync(p, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
});

describe("validateOutDir — success path", () => {
  it("returns void when ./out is a real directory inside the workdir", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const siteDir = path.join(workdir, "out");
    mkdirSync(siteDir, { recursive: true });

    expect(() => validateOutDir({ workdir, siteDir })).not.toThrow();
  });

  it("succeeds when nested subdirectories exist inside ./out", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const siteDir = path.join(workdir, "out");
    mkdirSync(path.join(siteDir, "src", "pages"), { recursive: true });
    writeFileSync(path.join(siteDir, "package.json"), "{}");

    expect(() => validateOutDir({ workdir, siteDir })).not.toThrow();
  });
});

describe("validateOutDir — rejects unsafe ./out", () => {
  it("throws OUT_MISSING when ./out is missing entirely", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const siteDir = path.join(workdir, "out");

    let thrown: unknown = null;
    try {
      validateOutDir({ workdir, siteDir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    const err = thrown as { phase: string; message: string };
    expect(err.phase).toBe("OUT_MISSING");
    expect(err.message).toMatch(/found: missing/);
  });

  it("throws OUT_MISSING when ./out is a regular file (not a directory)", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const siteDir = path.join(workdir, "out");
    writeFileSync(siteDir, "not a dir");

    let thrown: unknown = null;
    try {
      validateOutDir({ workdir, siteDir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    const err = thrown as { phase: string; message: string };
    expect(err.phase).toBe("OUT_MISSING");
    expect(err.message).toMatch(/found: file/);
  });

  it("throws OUT_MISSING when ./out is a symlink — even if the target is a directory inside the workdir", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const realTarget = path.join(workdir, "real-out");
    mkdirSync(realTarget, { recursive: true });
    const siteDir = path.join(workdir, "out");
    symlinkSync(realTarget, siteDir);

    let thrown: unknown = null;
    try {
      validateOutDir({ workdir, siteDir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    const err = thrown as { phase: string; message: string };
    expect(err.phase).toBe("OUT_MISSING");
    expect(err.message).toMatch(/found: symlink/);
  });

  it("throws OUT_MISSING when ./out is a symlink to an OUTSIDE directory (attacker scenario)", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    // Outside the workdir entirely.
    const outsideDir = path.join(base, "outside-target");
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(path.join(outsideDir, "important.txt"), "do-not-leak");

    const siteDir = path.join(workdir, "out");
    symlinkSync(outsideDir, siteDir);

    let thrown: unknown = null;
    try {
      validateOutDir({ workdir, siteDir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    const err = thrown as { phase: string; message: string };
    expect(err.phase).toBe("OUT_MISSING");
    // Could fail either at the symlink check OR the realpath check —
    // both protect us, so accept either error shape.
    expect(err.message).toMatch(/found: symlink|resolves outside the workdir/);
  });

  it("attaches workdir snapshot data to GenerationError context when provided", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    writeFileSync(path.join(workdir, "stray.txt"), "x");
    writeFileSync(path.join(workdir, "tsconfig.json"), "{}");
    const siteDir = path.join(workdir, "out");

    let thrown: unknown = null;
    try {
      validateOutDir({
        workdir,
        siteDir,
        briefHash: "deadbeef",
        snapshot: () => ({
          entries: ["stray.txt", "tsconfig.json"],
          checks: { out: false, dist: false },
        }),
      });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    const err = thrown as {
      phase: string;
      context: {
        workdirEntries?: string[];
        workdirChecks?: Record<string, boolean>;
        briefHash?: string;
      };
    };
    expect(err.context.workdirEntries).toContain("tsconfig.json");
    expect(err.context.workdirChecks).toEqual({ out: false, dist: false });
    expect(err.context.briefHash).toBe("deadbeef");
  });
});

describe("validateDistDir — rejects unsafe ./out/dist", () => {
  it("succeeds when dist/ is a real directory inside siteDir", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const siteDir = path.join(workdir, "out");
    mkdirSync(siteDir, { recursive: true });
    const distDir = path.join(siteDir, "dist");
    mkdirSync(distDir, { recursive: true });

    expect(() => validateDistDir({ siteDir, distDir })).not.toThrow();
  });

  it("throws BUILD when dist/ is a symlink to an OUTSIDE directory", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const siteDir = path.join(workdir, "out");
    mkdirSync(siteDir, { recursive: true });

    // Outside the siteDir entirely.
    const outsideDir = path.join(base, "outside-dist-target");
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(path.join(outsideDir, "secret.txt"), "do-not-deploy");

    const distDir = path.join(siteDir, "dist");
    symlinkSync(outsideDir, distDir);

    let thrown: unknown = null;
    try {
      validateDistDir({ siteDir, distDir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    const err = thrown as { phase: string; message: string };
    expect(err.phase).toBe("BUILD");
    expect(err.message).toMatch(/found: symlink|resolves outside/);

    // The outside target itself is untouched (validation doesn't delete).
    expect(existsSync(path.join(outsideDir, "secret.txt"))).toBe(true);
  });

  it("throws BUILD when dist/ is a regular file", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const siteDir = path.join(workdir, "out");
    mkdirSync(siteDir, { recursive: true });
    const distDir = path.join(siteDir, "dist");
    writeFileSync(distDir, "not a dir");

    let thrown: unknown = null;
    try {
      validateDistDir({ siteDir, distDir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    const err = thrown as { phase: string; message: string };
    expect(err.phase).toBe("BUILD");
    expect(err.message).toMatch(/found: file/);
  });

  it("throws BUILD when dist/ is missing", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);
    const siteDir = path.join(workdir, "out");
    mkdirSync(siteDir, { recursive: true });
    const distDir = path.join(siteDir, "dist");

    let thrown: unknown = null;
    try {
      validateDistDir({ siteDir, distDir });
    } catch (e) {
      thrown = e;
    }
    expect(isGenerationError(thrown)).toBe(true);
    const err = thrown as { phase: string; message: string };
    expect(err.phase).toBe("BUILD");
    expect(err.message).toMatch(/found: missing/);
  });
});

describe("isPathContained — pure containment helper", () => {
  // Pure helper — exercises the containment-check branch of
  // validateDirContained without needing bind mounts to force a realpath
  // escape on a real filesystem.
  const sep = path.sep;

  it("returns true for a strict child path", () => {
    expect(isPathContained(`${sep}a`, `${sep}a${sep}b`)).toBe(true);
    expect(isPathContained(`${sep}a${sep}b`, `${sep}a${sep}b${sep}c${sep}d`)).toBe(true);
  });

  it("returns false for an equal path (equality is NOT containment)", () => {
    expect(isPathContained(`${sep}a`, `${sep}a`)).toBe(false);
  });

  it("returns false for a sibling path that shares a name prefix", () => {
    expect(isPathContained(`${sep}a`, `${sep}ab`)).toBe(false);
    expect(isPathContained(`${sep}foo`, `${sep}foobar${sep}x`)).toBe(false);
  });

  it("tolerates a trailing separator on the parent", () => {
    expect(isPathContained(`${sep}a${sep}`, `${sep}a${sep}b`)).toBe(true);
  });

  it("returns false for a path outside the parent", () => {
    expect(isPathContained(`${sep}a${sep}b`, `${sep}elsewhere${sep}x`)).toBe(false);
  });

  it("returns false for empty or invalid inputs", () => {
    expect(isPathContained("", `${sep}a${sep}b`)).toBe(false);
    expect(isPathContained(`${sep}a`, "")).toBe(false);
  });
});

describe("validateOutDir — realpath containment", () => {
  /**
   * Build a workdir whose real `out/` IS inside the workdir but whose
   * CONTENT directory was created elsewhere first. We then rename so the
   * realpath resolves cleanly. This is a sanity test that the realpath
   * check accepts a real, contained dir.
   */
  it("accepts ./out whose realpath is genuinely inside the workdir", () => {
    const { workdir, base } = makeWorkdir();
    cleanup.push(base);

    const siteDir = path.join(workdir, "out");
    mkdirSync(siteDir, { recursive: true });

    // Sanity: realpath confirms the assertion.
    const realSite = realpathSync(siteDir);
    const realWorkdir = realpathSync(workdir);
    expect(realSite.startsWith(realWorkdir + path.sep)).toBe(true);

    expect(() => validateOutDir({ workdir, siteDir })).not.toThrow();
  });

  // NOTE — the realpath-escape branch is exercised by `isPathContained`
  // tests directly (the pure helper extracted for testability). Forcing a
  // realpath escape against a real validateOutDir call would require
  // bind-mounts / hardlink-of-dir which aren't available in user space on
  // the platforms we test on. The contract is: validateDirContained
  // delegates the containment check to `isPathContained`, so the branch is
  // tested at that layer.
});
