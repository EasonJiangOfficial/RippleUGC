import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runGate, productionIO, parsePushedRefs } from "../pre-push-ripple.mjs";
afterEach(() => vi.restoreAllMocks());

function fixture() {
  const calls: string[] = [];
  const io = {
    exists: vi.fn((_name: string) => true),
    run: vi.fn((argv: string[]) => { calls.push(argv.join(" ")); return { status: argv[0] !== "git" && argv.includes("status") ? 1 : 0, stdout: "" }; }),
    acquire: vi.fn(async () => true), release: vi.fn(), report: vi.fn(),
  };
  return { io, calls };
}
describe("Ripple guarded pre-push", () => {
  it("keeps both full-suite commands inside the sealed QA runner", () => {
    const contract = JSON.parse(fs.readFileSync(".claude/test-gate.json", "utf8"));
    expect(contract.argv).toEqual([
      "scripts/qa/infra/qa.sh",
      "vitest",
    ]);
    expect(contract.parallelArgv).toEqual([
      "scripts/qa/infra/qa.sh", "vitest", "--pool.threads.maxThreads=4",
    ]);
  });
  it("refuses next-env edits made while waiting for the lock", async () => {
    const { io } = fixture(); let locked = false;
    io.acquire.mockImplementation(async () => { locked = true; return true; });
    io.run.mockImplementation(argv => ({ status: 0, stdout: argv[0] === "git" && locked ? "M  next-env.d.ts" : "" }));
    expect(await runGate(io)).toBe(1);
    expect(io.run.mock.calls.every(([argv]) => argv[0] === "git")).toBe(true);
    expect(io.release).toHaveBeenCalledOnce();
  });
  it("requires QA configuration before any process or lock", async () => {
    const { io } = fixture(); io.exists.mockImplementation((name: string) => name !== ".env.qa");
    expect(await runGate(io)).toBe(1); expect(io.run).not.toHaveBeenCalled(); expect(io.acquire).not.toHaveBeenCalled();
  });
  it("refuses dirty next-env without allowing the QA runner to reset it", async () => {
    const { io } = fixture(); io.run.mockReturnValue({ status: 0, stdout: " M next-env.d.ts" });
    expect(await runGate(io)).toBe(1); expect(io.acquire).not.toHaveBeenCalled();
  });
  it("fails closed when the shared suite lock times out", async () => {
    const { io } = fixture(); io.acquire.mockResolvedValue(false);
    expect(await runGate(io)).toBe(1); expect(io.run).toHaveBeenCalledTimes(2);
  });
  it("runs guarded TSC before accepting an existing receipt", async () => {
    const { io, calls } = fixture(); io.run.mockImplementation(argv => { calls.push(argv.join(" ")); return { status: 0, stdout: "" }; });
    expect(await runGate(io)).toBe(0);
    expect(calls[4]).toBe("scripts/qa/infra/qa.sh tsc --noEmit");
    expect(calls[5]).toContain("status ."); expect(calls).toHaveLength(6); expect(io.release).toHaveBeenCalledOnce();
  });
  it.each(["tsc", "run"])("propagates real %s failure even when output looks green", async stage => {
    const { io } = fixture(); io.run.mockImplementation(argv => ({ status: argv[0] === "git" ? 0 : argv.includes(stage) ? 17 : argv.includes("status") ? 1 : 0, stdout: "" }));
    expect(await runGate(io)).toBe(17); expect(io.release).toHaveBeenCalledOnce();
  });
  it("runs the full contract after stale proof and never launches shipping", async () => {
    const { io, calls } = fixture(); expect(await runGate(io)).toBe(0);
    expect(calls).toHaveLength(7); expect(calls[6]).toContain("run .");
    expect(calls.join("\n")).not.toMatch(/ship-agent|--parallel|SKIP_TEST_GATE/);
  });
});
describe("the gate tests the working tree, so tracked edits refuse the push", () => {
  it("refuses edited or staged tracked files before taking the lock or running anything", async () => {
    const { io, calls } = fixture();
    io.run.mockImplementation((argv: string[]) => {
      calls.push(argv.join(" "));
      return { status: 0, stdout: argv.includes("--untracked-files=no") ? " M lib/foo.ts\nM  app/page.tsx\n" : "" };
    });
    expect(await runGate(io)).toBe(1);
    expect(io.acquire).not.toHaveBeenCalled();
    expect(calls.some(c => c.startsWith("scripts/qa"))).toBe(false);
    expect(io.report.mock.calls[0][0]).toMatch(/lib\/foo\.ts, app\/page\.tsx.*not the pushed commits/);
  });
  it("refuses tracked edits made while waiting for the lock", async () => {
    const { io } = fixture(); let locked = false;
    io.acquire.mockImplementation(async () => { locked = true; return true; });
    io.run.mockImplementation((argv: string[]) => ({ status: 0, stdout: locked && argv.includes("--untracked-files=no") ? " M lib/foo.ts\n" : "" }));
    expect(await runGate(io)).toBe(1);
    expect(io.run.mock.calls.every(([argv]) => argv[0] === "git")).toBe(true);
    expect(io.release).toHaveBeenCalledOnce();
  });
  it("against a real repo: untracked files pass, an edited or a staged tracked file refuses", async () => {
    // `.git` laid down by hand: the QA guard refuses `git init`.
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pre-push-tree-"));
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t.invalid" };
    const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
    try {
      fs.mkdirSync(path.join(repo, ".git/objects"), { recursive: true });
      fs.mkdirSync(path.join(repo, ".git/refs/heads"), { recursive: true });
      fs.writeFileSync(path.join(repo, ".git/HEAD"), "ref: refs/heads/main\n");
      fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n");
      fs.writeFileSync(path.join(repo, "next-env.d.ts"), "// generated\n");
      git("add", "."); expect(git("commit", "-q", "--no-verify", "-m", "base").status).toBe(0);
      const io = {
        exists: () => true, acquire: async () => true, release: () => {}, report: vi.fn(),
        // git runs for real in the repo; the QA commands succeed without running.
        run: (argv: string[]) => {
          if (argv[0] !== "git") return { status: 0, stdout: "" };
          const r = git(...argv.slice(1));
          return { status: r.status ?? 1, stdout: r.stdout ?? "" };
        },
      };
      fs.mkdirSync(path.join(repo, "artifacts"));
      fs.writeFileSync(path.join(repo, "artifacts/shot.png"), "x");
      expect(await runGate(io)).toBe(0);
      fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2;\n");
      expect(await runGate(io)).toBe(1);
      git("add", "a.ts");
      expect(await runGate(io)).toBe(1);
      expect(io.report.mock.calls.at(-1)?.[0]).toContain("a.ts");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
describe("shared suite ownership protocol", () => {
  // Permanently injected fakes: even a failed test/late promise cannot regain
  // access to the actual shared mutex when Vitest restores its spies.
  function fakeFiles() {
    let receipt = "";
    return { existsSync: () => true, mkdirSync: vi.fn(),
      writeFileSync: vi.fn((_path: string, text: string) => { receipt = text; }),
      readFileSync: vi.fn(() => receipt), unlinkSync: vi.fn(), rmdirSync: vi.fn() };
  }
  it("atomically creates the directory, writes a receipt, and releases only its receipt", async () => {
    const files = fakeFiles();
    const io = productionIO(false, files);
    expect(await io.acquire()).toBe(true); io.release();
    expect(files.readFileSync).toHaveBeenCalledWith("/private/tmp/ripple-fullsuite.lock.owner", "utf8");
    expect(files.unlinkSync).toHaveBeenCalledOnce(); expect(files.rmdirSync).toHaveBeenCalledWith("/private/tmp/ripple-fullsuite.lock");
  });
  it("never deletes a replacement owner's lock", async () => {
    const files = fakeFiles(); files.readFileSync.mockReturnValue("another-owner");
    const io = productionIO(false, files); expect(await io.acquire()).toBe(true); io.release();
    expect(files.unlinkSync).not.toHaveBeenCalled(); expect(files.rmdirSync).not.toHaveBeenCalled();
  });
  it("times out on an occupied directory without deleting it", async () => {
    const files = fakeFiles(); files.mkdirSync.mockImplementation(() => { throw Object.assign(new Error("busy"), { code: "EEXIST" }); });
    const now = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(900_001);
    expect(await productionIO(false, files, now).acquire()).toBe(false); expect(files.rmdirSync).not.toHaveBeenCalled();
  });
});

describe("pushed refs must be this checkout's HEAD", () => {
  const HEAD = "a".repeat(40);
  const gitIo = (pushed: { localRef: string; localSha: string }[]) => {
    const { io, calls } = fixture();
    io.run.mockImplementation((argv: string[]) => {
      calls.push(argv.join(" "));
      if (argv[0] === "git" && argv[1] === "rev-parse") return { status: 0, stdout: `${HEAD}\n` };
      return { status: 0, stdout: "" };
    });
    return { io: { ...io, pushed: () => pushed }, calls };
  };
  it("parses hook stdin and drops deletions and tags", () => {
    const zero = "0".repeat(40);
    const text = [
      `refs/heads/feat ${HEAD} refs/heads/feat ${"b".repeat(40)}`,
      `refs/heads/gone ${zero} refs/heads/gone ${"c".repeat(40)}`,
      `refs/tags/v1 ${"d".repeat(40)} refs/tags/v1 ${zero}`,
      "",
    ].join("\n");
    expect(parsePushedRefs(text)).toEqual([{ localRef: "refs/heads/feat", localSha: HEAD }]);
    expect(parsePushedRefs("")).toEqual([]);
  });
  it("refuses a push of a commit that is not HEAD, before any lock or test", async () => {
    const { io } = gitIo([{ localRef: "refs/heads/other", localSha: "e".repeat(40) }]);
    expect(await runGate(io)).toBe(1);
    expect(io.acquire).not.toHaveBeenCalled();
    expect(io.report).toHaveBeenCalledWith(expect.stringContaining("refs/heads/other"));
  });
  it("lets a push of HEAD through to the normal gate", async () => {
    const { io, calls } = gitIo([{ localRef: "refs/heads/feat", localSha: HEAD }]);
    expect(await runGate(io)).toBe(0);
    expect(calls).toContain("scripts/qa/infra/qa.sh tsc --noEmit");
  });
});
