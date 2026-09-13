import { describe, expect, it } from "vitest";
import { assertOfflineBoundary, boundaryNode, boundaryScratch, removeBoundaryScratch } from "./offline-boundary";

const safe = () => ({ State: { Running: true }, Config: { Image: "node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5", User: "1000:1000", Env: ["PATH=/usr/local/bin:/usr/bin:/bin", "NODE_VERSION=22.23.2", "YARN_VERSION=1.22.22"] }, HostConfig: { NetworkMode: "none", Privileged: false, ReadonlyRootfs: true, CapDrop: ["ALL"], CapAdd: null, SecurityOpt: ["no-new-privileges"], Binds: null, Tmpfs: { "/tmp": "rw,nosuid,nodev,size=256m,mode=1777" }, Memory: 536870912, NanoCpus: 1000000000, PidsLimit: 64 }, Mounts: [], NetworkSettings: { Networks: { none: {} } } });
describe("offline process boundary", () => {
  it("accepts only the pinned, unprivileged offline shape", () => expect(() => assertOfflineBoundary(safe())).not.toThrow());
  it.each([
    { HostConfig: { ...safe().HostConfig, NetworkMode: "bridge" } },
    { HostConfig: { ...safe().HostConfig, Privileged: true } },
    { HostConfig: { ...safe().HostConfig, ReadonlyRootfs: false } },
    { HostConfig: { ...safe().HostConfig, CapAdd: ["NET_ADMIN"] } },
    { HostConfig: { ...safe().HostConfig, SecurityOpt: [] } },
    { Mounts: [{ Source: "/", Destination: "/host" }] },
    { Config: { ...safe().Config, User: "0" } },
    { Config: { ...safe().Config, Image: "node:latest" } },
    { Config: { ...safe().Config, Env: ["DATABASE_URL=synthetic-secret"] } },
    { State: { Running: false } },
  ])("refuses unsafe isolation %j", patch => expect(() => assertOfflineBoundary({ ...safe(), ...patch })).toThrow(/offline boundary/));
  it("runs a real credential-free Node child while parent remains guarded and container cannot egress", () => {
    expect((globalThis as { __qaPreflightInstalled?: boolean }).__qaPreflightInstalled).toBe(true);
    const dir = boundaryScratch();
    try {
      const result = boundaryNode(dir, "const net=require('net');const s=net.connect({host:'192.0.2.1',port:9});s.on('connect',()=>{console.error('unexpected connection');process.exit(2)});s.on('error',()=>{console.log(JSON.stringify({env:process.env,blocked:true}));});s.setTimeout(1000,()=>{s.destroy();console.log(JSON.stringify({env:process.env,blocked:true}));});", { PATH: "/usr/local/bin:/usr/bin:/bin" });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ env: { PATH: "/usr/local/bin:/usr/bin:/bin" }, blocked: true });
      expect((globalThis as { __qaPreflightInstalled?: boolean }).__qaPreflightInstalled).toBe(true);
    } finally { removeBoundaryScratch(dir); }
  });
});
