import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { runGate, productionIO } from "../pre-push-ripple.mjs";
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
    expect(await runGate(io)).toBe(1); expect(io.run).toHaveBeenCalledTimes(1);
  });
  it("runs guarded TSC before accepting an existing receipt", async () => {
    const { io, calls } = fixture(); io.run.mockImplementation(argv => { calls.push(argv.join(" ")); return { status: 0, stdout: "" }; });
    expect(await runGate(io)).toBe(0);
    expect(calls[2]).toBe("scripts/qa/infra/qa.sh tsc --noEmit");
    expect(calls[3]).toContain("status ."); expect(calls).toHaveLength(4); expect(io.release).toHaveBeenCalledOnce();
  });
  it.each(["tsc", "run"])("propagates real %s failure even when output looks green", async stage => {
    const { io } = fixture(); io.run.mockImplementation(argv => ({ status: argv[0] === "git" ? 0 : argv.includes(stage) ? 17 : argv.includes("status") ? 1 : 0, stdout: "" }));
    expect(await runGate(io)).toBe(17); expect(io.release).toHaveBeenCalledOnce();
  });
  it("runs the full contract after stale proof and never launches shipping", async () => {
    const { io, calls } = fixture(); expect(await runGate(io)).toBe(0);
    expect(calls).toHaveLength(5); expect(calls[4]).toContain("run .");
    expect(calls.join("\n")).not.toMatch(/ship-agent|--parallel|SKIP_TEST_GATE/);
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
