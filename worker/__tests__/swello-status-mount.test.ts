// SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
// the board for everyone, swello is disconinuiign services". The Swello status
// observer is no longer mounted or registered. This file used to pin the mount.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";
const source = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");
it("no longer mounts the Swello status observer or registers its cron", () => {
  expect(Object.keys(CRON_REGISTRY)).not.toContain("swello-status-sync");
  expect(source).not.toContain("createSwelloStatusObserver");
  expect(source).not.toContain("swelloStatusObserver");
  expect(source).not.toMatch(/name: "swello-status-sync"/);
});
