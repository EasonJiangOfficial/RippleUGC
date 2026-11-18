/**
 * scripts/vercel-ignore-build.mjs — Vercel's Ignored Build Step (exit 0 skips,
 * exit 1 builds). Tests the decision with a stubbed diff, the app's import
 * graph against what it skips, and the CLI end to end against a real repo.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { decide, isSkippable } from "../vercel-ignore-build.mjs";

const ROOT = process.cwd();
const PREVIEW = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", VERCEL_GIT_PREVIOUS_SHA: "base", VERCEL_GIT_COMMIT_SHA: "head" };
const skips = (files: string[], env: Record<string, string | undefined> = {}) =>
  decide({ ...PREVIEW, ...env }, () => files).skip;

describe("vercel-ignore-build", () => {
  it.each([
    [["docs/a.md"]],
    [["CLAUDE.md", "HANDOFF.md"]],
    [["__tests__/a.test.ts"]],
    [["components/posts/__tests__/x.test.tsx", "lib/foo.test.ts"]],
    [["e2e/auth.setup.ts", "integration/db.ts"]],
    [["scripts/qa/guard/qa-preflight.cjs"]],
    [[".claude/test-gate.json"]],
    [["worker/__tests__/tick.test.ts"]],
  ])("skips a preview that only changes %j", (files) => {
    expect(skips(files)).toBe(true);
  });

  it.each([
    [["app/page.tsx"]],
    [["docs/a.md", "lib/foo.ts"]],
    [["package.json"]],
    [["vercel.json"]],
    // Imported by app/api/brand/messaging/discord/send-digest-now.
    [["worker/daily-discord-digest.ts"]],
    // Imported by next.config.ts.
    [["scripts/qa/guard/qa-worktree.ts"]],
    // Imported by the app/review/harness/** pages.
    [["e2e/visual/harness-components/TrendingNowHarness.tsx"]],
    [["e2e/visual/fixtures/trending-now.ts"]],
    [["prisma/schema.prisma"]],
    [["docs-site/page.tsx"]],
    [["scripts/vercel-ignore-build.mjs"]],
    [["scripts/vercel-ignore-build-cli.mjs"]],
  ])("builds a preview that changes %j", (files) => {
    expect(skips(files)).toBe(false);
  });

  it("always builds production, even for docs only", () => {
    expect(skips(["docs/a.md"], { VERCEL_ENV: "production" })).toBe(false);
    expect(skips(["docs/a.md"], { VERCEL_GIT_COMMIT_REF: "main" })).toBe(false);
  });

  it("builds when VERCEL_ENV or the commit SHA is missing (fail closed)", () => {
    expect(skips(["docs/a.md"], { VERCEL_ENV: undefined })).toBe(false);
    expect(skips(["docs/a.md"], { VERCEL_GIT_COMMIT_SHA: undefined })).toBe(false);
  });

  it("builds a branch's first deployment (no previous SHA)", () => {
    expect(skips(["docs/a.md"], { VERCEL_GIT_PREVIOUS_SHA: "" })).toBe(false);
  });

  it("builds when the previous SHA cannot be diffed (shallow clone)", () => {
    expect(decide(PREVIEW, () => null).skip).toBe(false);
  });

  it("builds a redeploy with no file changes", () => {
    expect(skips([])).toBe(false);
  });

  it("diffs the previous successful deployment against this commit", () => {
    const seen: string[][] = [];
    decide(PREVIEW, (base: string, head: string) => (seen.push([base, head]), ["docs/a.md"]));
    expect(seen).toEqual([["base", "head"]]);
  });

  it("vercel.json wires the unguarded CLI as the ignoreCommand", () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8"));
    expect(cfg.ignoreCommand).toBe("node scripts/vercel-ignore-build-cli.mjs");
  });
});

// A skipped preview of a change to a file the app imports would leave that
// preview serving the OLD file. Walk every non-test file under app/ (plus
// middleware.ts and next.config.ts) through its relative and @/ imports, and
// fail on any reached file the script would skip.
describe("nothing the app imports is skippable", () => {
  const isTest = (f: string) => /(^|\/)__tests__\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(f);
  const CODE = /\.(tsx?|jsx?|mjs|cjs)$/;
  const SUFFIXES = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", "/index.ts", "/index.tsx", "/index.js"];

  function files(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) files(full, out);
      else if (CODE.test(name)) out.push(full);
    }
    return out;
  }

  function resolveSpec(from: string, spec: string): string | null {
    const base = spec.startsWith("@/") ? join(ROOT, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
    if (!base) return null;
    for (const s of SUFFIXES) {
      if (existsSync(base + s) && statSync(base + s).isFile()) return base + s;
    }
    return null;
  }

  it("walks the import graph from every app entry", () => {
    const roots = files(join(ROOT, "app")).filter((f) => !isTest(relative(ROOT, f)));
    roots.push(join(ROOT, "middleware.ts"), join(ROOT, "next.config.ts"));
    const seen = new Map<string, string>();
    const stack: [string, string][] = roots.map((r) => [r, "(entry)"]);
    while (stack.length > 0) {
      const [file, by] = stack.pop()!;
      if (seen.has(file)) continue;
      seen.set(file, by);
      if (!CODE.test(file)) continue;
      const { importedFiles } = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
      for (const { fileName } of importedFiles) {
        const next = resolveSpec(file, fileName);
        if (next) stack.push([next, file]);
      }
    }
    expect(seen.size).toBeGreaterThan(1000);
    const skipped = [...seen]
      .map(([f, by]) => [relative(ROOT, f), relative(ROOT, by)])
      .filter(([f]) => isSkippable(f))
      .map(([f, by]) => `${f} (imported by ${by})`);
    expect(skipped, "the app imports these, so a preview that changes one must build").toEqual([]);
  }, 60_000);
});

// The CLI, run as Vercel runs it, in a throwaway repo whose last commit only
// touches docs/. `.git` is laid down by hand because the QA guard refuses
// `git init`; global and system git config are cut off so a user's
// diff.renames or hooks cannot change the result.
describe("vercel-ignore-build-cli.mjs (the ignoreCommand)", () => {
  const CLI = join(ROOT, "scripts/vercel-ignore-build-cli.mjs");
  let repo = "";
  let base = "";
  let head = "";
  const gitEnv: Record<string, string> = {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t.invalid",
  };
  const cleanEnv = () => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("VERCEL_")) env[k] = v;
    return { ...env, ...gitEnv } as NodeJS.ProcessEnv;
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env: cleanEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (message: string) => {
    git("add", ".");
    git("commit", "-q", "--no-verify", "-m", message);
    return git("rev-parse", "HEAD");
  };
  /** The CLI's exit status: 0 skips the build, anything else builds. */
  const exitOf = (env: Record<string, string | undefined>, script = CLI): number => {
    try {
      execFileSync(process.execPath, [script], { cwd: repo, env: { ...cleanEnv(), ...env } as NodeJS.ProcessEnv, stdio: "pipe" });
      return 0;
    } catch (error) {
      return (error as { status: number | null }).status ?? -1;
    }
  };
  const preview = (over: Record<string, string | undefined> = {}) => ({
    VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "feat/x",
    VERCEL_GIT_PREVIOUS_SHA: base,
    VERCEL_GIT_COMMIT_SHA: head,
    ...over,
  });

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "ignore-build-"));
    mkdirSync(join(repo, ".git/objects"), { recursive: true });
    mkdirSync(join(repo, ".git/refs/heads"), { recursive: true });
    writeFileSync(join(repo, ".git/HEAD"), "ref: refs/heads/main\n");
    mkdirSync(join(repo, "app"));
    writeFileSync(join(repo, "app/page.tsx"), "export default function Page() { return null; }\n");
    base = commit("base");
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, "docs/a.md"), "# notes\n");
    head = commit("docs only");
  });
  afterAll(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  it("exits 0 (skip) for a docs-only preview", () => {
    expect(exitOf(preview())).toBe(0);
  });

  it("exits 1 for production", () => {
    expect(exitOf(preview({ VERCEL_ENV: "production" }))).toBe(1);
  });

  it("exits 1 for a deploy of main", () => {
    expect(exitOf(preview({ VERCEL_GIT_COMMIT_REF: "main" }))).toBe(1);
  });

  it("exits 1 when git cannot diff (an unknown previous SHA)", () => {
    expect(exitOf(preview({ VERCEL_GIT_PREVIOUS_SHA: "0".repeat(40) }))).toBe(1);
  });

  it("exits 1 when the Vercel env is missing", () => {
    expect(exitOf({})).toBe(1);
  });

  it("still exits 1 for production when started through a symlinked path", () => {
    // A main-module guard compares process.argv[1] with the real path of
    // import.meta.url; through a symlink they differ, so a guarded script ran
    // nothing, exited 0, and Vercel SKIPPED the production build.
    // Outside the repo, so the commit in the next test does not pick it up.
    const dir = mkdtempSync(join(tmpdir(), "ignore-build-link-"));
    try {
      const link = join(dir, "scripts");
      symlinkSync(join(ROOT, "scripts"), link);
      const cfg = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8"));
      const script = String(cfg.ignoreCommand).replace(/^node\s+scripts\//, "");
      expect(exitOf(preview({ VERCEL_ENV: "production" }), join(link, script))).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a file moved out of app/ into docs/ builds (git diff --no-renames lists the old path)", () => {
    renameSync(join(repo, "app/page.tsx"), join(repo, "docs/page.tsx"));
    const moved = commit("move app/page.tsx to docs/");
    expect(exitOf(preview({ VERCEL_GIT_PREVIOUS_SHA: head, VERCEL_GIT_COMMIT_SHA: moved }))).toBe(1);
  });
});
