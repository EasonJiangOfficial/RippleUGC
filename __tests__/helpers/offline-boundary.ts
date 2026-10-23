/** Real-process tests only. Parent stays sealed; Docker's network=none is the child boundary. */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const CONTAINER = "ripple-qa-boundary-20260913";
const IMAGE = "node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5";
type ChildEnvironment = Record<string, string | undefined>;
type Inspection = {
  State: { Running: boolean };
  Config: { Image: string; User: string; Env: string[] };
  HostConfig: { NetworkMode: string; Privileged: boolean; ReadonlyRootfs: boolean; CapDrop: string[]; CapAdd: string[] | null; SecurityOpt: string[]; Binds: string[] | null; Tmpfs: Record<string, string>; Memory: number; NanoCpus: number; PidsLimit: number; PidMode?: string; IpcMode?: string; Devices?: unknown[]; DeviceRequests?: unknown[] | null };
  Mounts: unknown[];
  NetworkSettings: { Networks: Record<string, unknown> };
};
export function assertOfflineBoundary(value: Inspection) {
  const h = value.HostConfig;
  if (!value.State.Running || value.Config.Image !== IMAGE || value.Config.User !== "1000:1000" ||
      value.Config.Env.some(entry => !/^(PATH|NODE_VERSION|YARN_VERSION)=/.test(entry)) ||
      h.NetworkMode !== "none" || Object.keys(value.NetworkSettings.Networks).join() !== "none" ||
      h.Privileged || !h.ReadonlyRootfs || h.CapDrop?.join() !== "ALL" || h.CapAdd?.length ||
      !h.SecurityOpt?.includes("no-new-privileges") || h.Binds?.length || value.Mounts.length ||
      h.PidMode === "host" || h.IpcMode === "host" || h.Devices?.length || h.DeviceRequests?.length ||
      Object.keys(h.Tmpfs).join() !== "/tmp" || h.Tmpfs["/tmp"] !== "rw,nosuid,nodev,size=256m,mode=1777" ||
      h.Memory !== 536870912 || h.NanoCpus !== 1000000000 || h.PidsLimit !== 64) {
    throw new Error("Unsafe offline boundary: provision the documented isolated test container; refusing to run.");
  }
}
function verify() {
  const values = JSON.parse(execFileSync("docker", ["inspect", CONTAINER], { encoding: "utf8", timeout: 10000 })) as Inspection[];
  if (values.length !== 1) throw new Error("Missing offline boundary container.");
  assertOfflineBoundary(values[0]);
}
function scratch(dir: string) {
  if (!/^\/tmp\/ripple-boundary-[a-zA-Z0-9]+$/.test(dir)) throw new Error("Invalid offline boundary scratch path.");
}
function args(command: string[], cwd: string, env: ChildEnvironment) {
  scratch(cwd);
  verify();
  // env -i is inside the offline container. It never changes the parent guard.
  return ["exec", "-i", "--workdir", cwd, CONTAINER, "/usr/bin/env", "-i", ...Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined).map(([key, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error("Invalid child environment key.");
    return `${key}=${value}`;
  }), ...command];
}
export function boundaryScratch() {
  verify();
  return execFileSync("docker", ["exec", CONTAINER, "/usr/local/bin/node", "-e", "process.stdout.write(require('fs').mkdtempSync('/tmp/ripple-boundary-'))"], { encoding: "utf8", timeout: 10000 });
}
export function boundaryNode(dir: string, code: string, env: ChildEnvironment = { PATH: "/usr/local/bin:/usr/bin:/bin" }, input?: string) {
  return spawnSync("docker", args(["/usr/local/bin/node", "-e", code], dir, env), { encoding: "utf8", input, timeout: 10000 });
}
function checkedNode(dir: string, code: string, input?: string) {
  const result = boundaryNode(dir, code, undefined, input);
  if (result.error || result.status !== 0) throw new Error(`Offline boundary command failed (${result.status}): ${result.error?.message || result.stderr}`);
  return result.stdout;
}
export function removeBoundaryScratch(dir: string) {
  scratch(dir);
  checkedNode(dir, "require('fs').rmSync(process.cwd(),{recursive:true,force:true})");
}
export function boundaryFile(dir: string, operation: "exists" | "read" | "unlink" | "rmdir", name: string) {
  if (!/^[a-zA-Z0-9_.-]+$/.test(name)) throw new Error("Invalid boundary filename.");
  return checkedNode(dir, `const fs=require('fs');const [op,name]=JSON.parse(fs.readFileSync(0,'utf8'));if(op==='exists')process.stdout.write(String(fs.existsSync(name)));else if(op==='read')process.stdout.write(fs.readFileSync(name,'utf8'));else if(op==='unlink')fs.unlinkSync(name);else fs.rmdirSync(name);`, JSON.stringify([operation, name]));
}
export function installFullsuiteHelper(dir: string) {
  checkedNode(dir, "require('fs').writeFileSync('fullsuite.sh',require('fs').readFileSync(0))", readFileSync(path.resolve("scripts/fullsuite.sh"), "utf8"));
}
export function boundaryBash(dir: string, code: string, env: ChildEnvironment = {}) {
  return execFileSync("docker", args(["/bin/bash", "-c", code], dir, { PATH: "/usr/local/bin:/usr/bin:/bin", ...env }), { encoding: "utf8", timeout: 10000 });
}
export function spawnBoundaryBash(dir: string, code: string, env: ChildEnvironment) {
  return spawn("docker", args(["/bin/bash", "-c", code], dir, { PATH: "/usr/local/bin:/usr/bin:/bin", ...env }), { stdio: ["pipe", "pipe", "pipe"] });
}
/** Copy this test's generated fixture bytes, never the checkout, credentials, or host mounts. */
export function boundaryNpmBuild(localDir: string, env: ChildEnvironment) {
  const dir = boundaryScratch();
  try {
    const files: Record<string, string> = {};
    function collect(relative = "") {
      for (const entry of readdirSync(path.join(localDir, relative), { withFileTypes: true })) {
        const name = path.posix.join(relative, entry.name);
        if (entry.isDirectory()) collect(name);
        else if (entry.isFile()) files[name] = readFileSync(path.join(localDir, name)).toString("base64");
        else throw new Error("Unsupported offline fixture entry.");
      }
    }
    collect();
    checkedNode(dir, "const fs=require('fs'),p=require('path');for(const [name,data]of Object.entries(JSON.parse(fs.readFileSync(0,'utf8')))){fs.mkdirSync(p.dirname(name),{recursive:true});fs.writeFileSync(name,Buffer.from(data,'base64'));}", JSON.stringify(files));
    const result = spawnSync("docker", args(["/usr/local/bin/npm", "run", "build"], dir, env), { encoding: "utf8", timeout: 60000 });
    for (const marker of ["EXFIL_RAN", "SCAFFOLD_BUILD_RAN"]) {
      if (boundaryFile(dir, "exists", marker) === "true") writeFileSync(path.join(localDir, marker), boundaryFile(dir, "read", marker));
    }
    return result;
  } finally { removeBoundaryScratch(dir); }
}
