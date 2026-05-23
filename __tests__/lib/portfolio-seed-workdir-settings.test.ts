/**
 * Tests for `seedWorkdirProjectSettings` — the worker step that copies the
 * repo's `.claude/settings.json` (carrying the `magic` MCP declaration) into
 * the per-job workdir so the spawned Claude CLI picks up project-level MCPs.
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
import { seedWorkdirProjectSettings } from "@/lib/portfolio/seed-workdir";

interface Fixture {
  base: string;
  repoRoot: string;
  workdir: string;
}

function makeFixture(): Fixture {
  const base = path.join(
    tmpdir(),
    `seed-settings-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const repoRoot = path.join(base, "repo");
  const workdir = path.join(base, "workdir");
  mkdirSync(repoRoot, { recursive: true });
  mkdirSync(workdir, { recursive: true });
  mkdirSync(path.join(repoRoot, ".claude"), { recursive: true });
  return { base, repoRoot, workdir };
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

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("seedWorkdirProjectSettings", () => {
  it("copies an existing .claude/settings.json into the workdir verbatim", () => {
    const fx = track(makeFixture());
    const srcPayload = {
      mcpServers: {
        magic: {
          command: "npx",
          args: ["-y", "@21st-dev/magic@latest"],
          env: { TWENTYFIRST_API_KEY: "${TWENTYFIRST_API_KEY}" },
        },
      },
    };
    writeFileSync(
      path.join(fx.repoRoot, ".claude", "settings.json"),
      JSON.stringify(srcPayload),
    );

    const result = seedWorkdirProjectSettings({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
    });

    expect(result.copied).toBe(true);
    expect(existsSync(result.dest)).toBe(true);
    // Byte-for-byte verification: the file the worker hands to the CLI
    // must equal the file the developer committed — copy-then-mutate
    // semantics would break the contract the SKILL.md "Magic MCP" section
    // promises (the env-var binding, the args list, the command).
    const destText = readFileSync(result.dest, "utf-8");
    const srcText = readFileSync(
      path.join(fx.repoRoot, ".claude", "settings.json"),
      "utf-8",
    );
    expect(destText).toBe(srcText);
    expect(JSON.parse(destText)).toEqual(srcPayload);
  });

  it("is a no-op when the repo has no .claude/settings.json", () => {
    const fx = track(makeFixture());
    const result = seedWorkdirProjectSettings({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
    });
    expect(result.copied).toBe(false);
    expect(existsSync(result.dest)).toBe(false);
  });

  it("refuses to copy a settings.json symlink", () => {
    const fx = track(makeFixture());
    // Point the settings path at an arbitrary file (which exists, but the
    // path itself is a symlink — the defense-in-depth rejection should fire).
    const target = path.join(fx.repoRoot, "outside.json");
    writeFileSync(target, "{}");
    symlinkSync(
      target,
      path.join(fx.repoRoot, ".claude", "settings.json"),
    );

    const result = seedWorkdirProjectSettings({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
    });
    expect(result.copied).toBe(false);
  });

  it("refuses to overwrite a pre-existing destination symlink", () => {
    // An attacker (or buggy earlier step) could pre-create
    // `<workdir>/.claude/settings.json` as a symlink to a file OUTSIDE the
    // workdir. copyFileSync would follow that link and clobber the external
    // file with the (innocent) settings payload. The defence: refuse to
    // copy when the dest is already a symlink — leave it, return
    // copied:false.
    const fx = track(makeFixture());
    writeFileSync(
      path.join(fx.repoRoot, ".claude", "settings.json"),
      JSON.stringify({ mcpServers: { magic: { command: "npx" } } }),
    );

    // Pre-create the dest as a symlink pointing OUTSIDE the workdir.
    const externalTarget = path.join(fx.base, "external-target.json");
    writeFileSync(externalTarget, '{"external":true}');

    const destDir = path.join(fx.workdir, ".claude");
    mkdirSync(destDir, { recursive: true });
    symlinkSync(externalTarget, path.join(destDir, "settings.json"));

    const result = seedWorkdirProjectSettings({
      repoRoot: fx.repoRoot,
      workdir: fx.workdir,
    });
    expect(result.copied).toBe(false);
    // External target must remain UNTOUCHED — the rejection prevented
    // copyFileSync from following the symlink and overwriting it.
    expect(JSON.parse(readFileSync(externalTarget, "utf-8"))).toEqual({
      external: true,
    });
  });
});
