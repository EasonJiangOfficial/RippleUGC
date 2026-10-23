import { expect, it } from "vitest";
import { boundaryFile, boundaryScratch, installFullsuiteHelper, removeBoundaryScratch, spawnBoundaryBash } from "./helpers/offline-boundary";
import path from "node:path";
import { once } from "node:events";

const mkdtempSync = (_prefix: string) => boundaryScratch();
const tmpdir = () => "/tmp";
const existsSync = (file: string) => boundaryFile(path.dirname(file), "exists", path.basename(file)) === "true";
const readFileSync = (file: string, _encoding: string) => boundaryFile(path.dirname(file), "read", path.basename(file));
const rmdirSync = (file: string) => boundaryFile(path.dirname(file), "rmdir", path.basename(file));
const rmSync = (file: string, options?: { recursive: boolean; force: boolean }) => options?.recursive ? removeBoundaryScratch(file) : boundaryFile(path.dirname(file), "unlink", path.basename(file));
async function owner(lock: string) {
  const dir = path.dirname(lock);
  installFullsuiteHelper(dir);
  const child = spawnBoundaryBash(dir, 'source ./fullsuite.sh; fullsuite_lock_acquire 0 || exit 9; echo READY; read -r command; if [ "$command" = term ]; then kill -TERM "${BASHPID:-$$}"; fi; if [ "$command" = subshell ]; then ( fullsuite_lock_release ); test -d "$FULLSUITE_LOCK" || exit 21; fi', { FULLSUITE_LOCK: lock, FULLSUITE_LOCK_OWNER: "synthetic-lock-test" });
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
