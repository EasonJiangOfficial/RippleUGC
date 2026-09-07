import { expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";

const helper = path.resolve("scripts/fullsuite.sh");
async function owner(lock: string) {
  const child = spawn("bash", ["-c", 'source "$1"; fullsuite_lock_acquire 0 || exit 9; echo READY; read -r command; if [ "$command" = term ]; then kill -TERM "${BASHPID:-$$}"; fi; if [ "$command" = subshell ]; then ( fullsuite_lock_release ); test -d "$FULLSUITE_LOCK" || exit 21; fi', "proof", helper], {
    env: { ...process.env, FULLSUITE_LOCK: lock, FULLSUITE_LOCK_OWNER: "synthetic-lock-test" }, stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", data => String(data).includes("READY") ? resolve() : reject(new Error("No lock receipt")));
    child.once("error", reject);
    child.once("exit", () => reject(new Error("Owner exited before acquiring")));
  });
  return { child, exited };
}
it("an obsolete owner's EXIT trap preserves the successor's directory and receipt", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ripple-lock-proof-")); const lock = path.join(dir, "suite.lock");
  const old = await owner(lock);
  // Simulate the reported handoff: the prior directory was removed externally
  // while its shell retained its local HELD flag. Never touch the real lock.
  rmdirSync(lock); rmSync(`${lock}.owner`);
  const next = await owner(lock); const receipt = readFileSync(`${lock}.owner`, "utf8");
  try {
    old.child.stdin!.end("exit\n"); await old.exited;
    expect(existsSync(lock)).toBe(true);
    expect(readFileSync(`${lock}.owner`, "utf8")).toBe(receipt);
  } finally { next.child.stdin!.end("exit\n"); await next.exited; rmSync(dir, { recursive: true, force: true }); }
});
it("the current owner releases both paths on TERM and exits", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ripple-lock-signal-")); const lock = path.join(dir, "suite.lock");
  try { const current = await owner(lock); current.child.stdin!.end("term\n"); await current.exited; expect(existsSync(lock)).toBe(false); expect(existsSync(`${lock}.owner`)).toBe(false); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});
it("the current owner releases both paths on normal EXIT", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ripple-lock-exit-")); const lock = path.join(dir, "suite.lock");
  try { const current = await owner(lock); current.child.stdin!.end("exit\n"); await current.exited; expect(existsSync(lock)).toBe(false); expect(existsSync(`${lock}.owner`)).toBe(false); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

it("an inherited subshell cannot release the parent shell's acquisition", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ripple-lock-child-")); const lock = path.join(dir, "suite.lock");
  try { const current = await owner(lock); current.child.stdin!.end("subshell\n"); expect((await current.exited)[0]).toBe(0); expect(existsSync(lock)).toBe(false); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});
